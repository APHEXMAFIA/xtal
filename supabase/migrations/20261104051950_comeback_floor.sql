-- Comeback floor: a player whose whole position (cash plus the after-fee sale value of every holding, the same
-- valuation as the return ranking) is worth less than COMEBACK_FLOOR_CASH can top it back up to that amount once
-- per Los Angeles calendar day. The top-up is new money, so it is recorded the way the season grant is: a ledger
-- row (type 'comeback') and an equal increase of wallets.start_cash. Season return stays (net worth - everything
-- you were given) / everything you were given. A first claim lifts a broke player's return to between about -83% and
-- -80% (with the 50 XT start), so it can reorder players who are all below the floor, but a claimant never passes
-- anyone who stayed at the floor or above, and each further claim lowers the claimant's return.
-- COMEBACK_FLOOR_CASH = 0 turns claims off. Once a claim exists, the ledger rows are permanent (append-only), so
-- turning it off is the only rollback; check_invariants below keeps reconciling the rows either way.
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

-- Preflight: the definitions this migration replaces or relies on are exactly the ones it was written against.
do $$
declare
  v_pins jsonb := '{
    "xtal_private.check_invariants()": "b6b3e770b7df78100f82f40f700ed68f",
    "xtal_private.season_standings(bigint)": "9bf41e0438066c2112645b4200d440b0",
    "xtal_private.liquidation_value(bigint,bigint,bigint)": "cd888b5591e88858649260519dcf593f",
    "xtal_private.social_actor()": "31631ab9e82847d5142ce39cecd2b43e",
    "market_access_allowed()": "3c75ec9d03a680151738b5ed15211a07",
    "xtal_private.require_not_suspended(uuid)": "e8eca59d6d7fb118fc674e00c8288e5c"}';
  k text; v_got text;
begin
  for k in select jsonb_object_keys(v_pins) loop
    select md5(prosrc) into v_got from pg_proc where oid = to_regprocedure(k);
    if v_got is distinct from v_pins->>k then raise exception 'comeback_floor preflight: % changed (md5 %)', k, v_got; end if;
  end loop;
  if md5(pg_get_constraintdef((select oid from pg_constraint where conrelid = 'public.ledger'::regclass and conname = 'ledger_shape')))
     <> '2b6462f8a464d4ae6487d05c44d75b54'
     or md5(pg_get_constraintdef((select oid from pg_constraint where conrelid = 'public.ledger'::regclass and conname = 'ledger_type_check')))
     <> 'ca48440509c11d8d27d3b3f30adb80f9' then
    raise exception 'comeback_floor preflight: ledger constraints changed';
  end if;
  if to_regclass('xtal_private.comeback_claims') is not null or to_regprocedure('public.claim_comeback()') is not null then
    raise exception 'comeback_floor preflight: already installed';
  end if;
end $$;

-- 1. Ledger: a cash-only row for the player, like a grant.
alter table public.ledger drop constraint ledger_type_check;
alter table public.ledger add constraint ledger_type_check
  check (type in ('grant', 'seed', 'buy', 'sell', 'rotation', 'engine', 'engine_catchup', 'comeback'));
alter table public.ledger drop constraint ledger_shape;
alter table public.ledger add constraint ledger_shape check (
  case type
    when 'grant' then user_id is not null and ticker_id is null and cash_delta > 0 and coin_delta = 0 and fee = 0
                      and pool_cash_delta = 0 and pool_coin_delta = 0
    when 'seed' then user_id is null and ticker_id is not null and cash_delta = 0 and coin_delta = 0 and fee = 0
                     and pool_cash_delta > 0 and pool_coin_delta > 0
    when 'buy' then user_id is not null and ticker_id is not null and cash_delta < 0 and coin_delta > 0
                    and pool_cash_delta = -cash_delta - fee and pool_coin_delta = -coin_delta
    when 'sell' then user_id is not null and ticker_id is not null and cash_delta > 0 and coin_delta < 0
                     and pool_cash_delta = -(cash_delta + fee) and pool_coin_delta = -coin_delta
    when 'rotation' then user_id is null and ticker_id is not null and cash_delta = 0 and coin_delta = 0 and fee = 0
                         and pool_cash_delta <> 0 and pool_coin_delta = 0
    when 'comeback' then user_id is not null and ticker_id is null and cash_delta > 0 and coin_delta = 0 and fee = 0
                         and pool_cash_delta = 0 and pool_coin_delta = 0 and step_no is null and jump_idx is null
    else user_id is null and ticker_id is not null and cash_delta = 0 and coin_delta = 0 and fee = 0
         and pool_cash_delta <> 0 and pool_coin_delta = 0 and step_no is not null and jump_idx is not null
  end);

-- 2. Settings and the claim record (one per player per season per Los Angeles day).
insert into public.config (key, value) values ('COMEBACK_FLOOR_CASH', 1000);

create table xtal_private.comeback_claims (
  season_id bigint not null references public.seasons(id),
  user_id uuid not null,
  la_day date not null,
  amount bigint not null check (amount > 0),
  net_worth_before bigint not null check (net_worth_before >= 0),
  ledger_id bigint not null unique references public.ledger(id),
  created_at timestamptz not null default now(),
  primary key (season_id, user_id, la_day)
);
alter table xtal_private.comeback_claims enable row level security;
revoke all on xtal_private.comeback_claims from public, anon, authenticated, service_role;

-- 3. Invariants: comeback money enters like a grant, start_cash = grant + comebacks, and every comeback row has
-- exactly one matching claim record.
create or replace function xtal_private.check_invariants() returns jsonb
language sql stable set search_path = '' as $$
  with
  season_totals as (
    select s.id as season_id,
      coalesce((select sum(w.cash) from public.wallets w where w.season_id = s.id), 0) as wallet_cash,
      coalesce((select sum(p.cash) from public.pools p where p.season_id = s.id), 0) as pool_cash,
      coalesce((select sum(l.fee) from public.ledger l where l.season_id = s.id), 0) as burned,
      coalesce((select sum(l.cash_delta) from public.ledger l where l.season_id = s.id and l.type in ('grant', 'comeback')), 0) as grants,
      coalesce((select sum(l.pool_cash_delta) from public.ledger l where l.season_id = s.id and l.type = 'seed'), 0) as seeds
    from public.seasons s
  ),
  v_conservation as (
    select jsonb_build_object('check', 'closed_economy', 'season_id', season_id::text,
             'lhs', (wallet_cash + pool_cash + burned)::text, 'rhs', (grants + seeds)::text) as v
      from season_totals where wallet_cash + pool_cash + burned <> grants + seeds
  ),
  v_wallets as (
    select jsonb_build_object('check', 'wallet_vs_ledger', 'season_id', coalesce(w.season_id, l.season_id)::text,
             'user_id', coalesce(w.user_id, l.user_id)::text,
             'wallet', w.cash::text, 'ledger', l.cash::text) as v
      from public.wallets w
      full join (select season_id, user_id, sum(cash_delta) as cash from public.ledger
                  where user_id is not null group by 1, 2) l
        on l.season_id = w.season_id and l.user_id = w.user_id
     where w.cash is distinct from l.cash
  ),
  v_start as (
    select jsonb_build_object('check', 'start_cash_vs_grant', 'season_id', w.season_id::text, 'user_id', w.user_id::text) as v
      from public.wallets w
      left join public.ledger g on g.type = 'grant' and g.season_id = w.season_id and g.user_id = w.user_id
     where g.cash_delta + coalesce((select sum(cb.cash_delta) from public.ledger cb
                                     where cb.type = 'comeback' and cb.season_id = w.season_id and cb.user_id = w.user_id), 0)
           is distinct from w.start_cash
  ),
  v_comeback_claims as (
    select jsonb_build_object('check', 'comeback_vs_claims', 'ledger_id', coalesce(l.id, c.ledger_id)::text) as v
      from (select * from public.ledger where type = 'comeback') l
      full join xtal_private.comeback_claims c on c.ledger_id = l.id
     where l.id is null or c.ledger_id is null or c.amount <> l.cash_delta
        or c.user_id <> l.user_id or c.season_id <> l.season_id
  ),
  v_pools as (
    select jsonb_build_object('check', 'pool_vs_ledger', 'ticker_id', coalesce(p.ticker_id, l.ticker_id)::text,
             'pool_cash', p.cash::text, 'ledger_cash', l.cash::text,
             'pool_coins', p.coins::text, 'ledger_coins', l.coins::text) as v
      from public.pools p
      full join (select ticker_id, sum(pool_cash_delta) as cash, sum(pool_coin_delta) as coins
                   from public.ledger where ticker_id is not null group by 1) l on l.ticker_id = p.ticker_id
     where p.cash is distinct from l.cash or p.coins is distinct from l.coins
  ),
  v_seeds as (
    select jsonb_build_object('check', 'seed_vs_ledger', 'ticker_id', p.ticker_id::text) as v
      from public.pools p
      left join public.ledger l on l.type = 'seed' and l.ticker_id = p.ticker_id
     where l.pool_cash_delta is distinct from p.seed_cash or l.pool_coin_delta is distinct from p.seed_coins
  ),
  v_holdings as (
    select jsonb_build_object('check', 'holding_vs_ledger', 'ticker_id', coalesce(h.ticker_id, l.ticker_id)::text,
             'user_id', coalesce(h.user_id, l.user_id)::text, 'holding', h.coins::text, 'ledger', l.coins::text) as v
      from public.holdings h
      full join (select user_id, ticker_id, sum(coin_delta) as coins from public.ledger
                  where user_id is not null and ticker_id is not null group by 1, 2) l
        on l.user_id = h.user_id and l.ticker_id = h.ticker_id
     where coalesce(h.coins, 0) <> coalesce(l.coins, 0)
  ),
  v_coins as (
    select jsonb_build_object('check', 'coin_conservation', 'ticker_id', p.ticker_id::text,
             'pool_plus_holdings', (p.coins + coalesce(sum(h.coins), 0))::text, 'seed', p.seed_coins::text) as v
      from public.pools p left join public.holdings h on h.ticker_id = p.ticker_id
     group by p.ticker_id, p.coins, p.seed_coins
    having p.coins + coalesce(sum(h.coins), 0) <> p.seed_coins
  ),
  v_negative as (
    select jsonb_build_object('check', 'nonnegative', 'table', 'wallets') as v
      from public.wallets where cash < 0 having count(*) > 0
    union all
    select jsonb_build_object('check', 'nonnegative', 'table', 'pools')
      from public.pools where cash <= 0 or coins <= 0 having count(*) > 0
    union all
    select jsonb_build_object('check', 'nonnegative', 'table', 'holdings')
      from public.holdings where coins < 0 having count(*) > 0
  ),
  v_single_open as (
    select jsonb_build_object('check', 'open_seasons', 'count', count(*)) as v
      from public.seasons where status = 'open' having count(*) > 1
  ),
  -- (c) every engine step and catch-up is zero-sum
  v_engine_steps as (
    select jsonb_build_object('check', 'engine_step_zero_sum', 'season_id', season_id::text,
             'step_no', step_no::text, 'sum', sum(pool_cash_delta)::text) as v
      from public.ledger where type in ('engine', 'engine_catchup')
     group by season_id, step_no, type having sum(pool_cash_delta) <> 0
  ),
  -- (d) each pool's rot_net equals its engine history (old rotation rows included) and stays in the band
  v_rot_net as (
    select jsonb_build_object('check', 'rot_net_vs_ledger', 'ticker_id', p.ticker_id::text,
             'rot_net', p.rot_net::text, 'ledger', coalesce(l.cash, 0)::text, 'rot_limit', p.rot_limit::text) as v
      from public.pools p
      left join (select ticker_id, sum(pool_cash_delta) as cash from public.ledger
                  where type in ('rotation', 'engine', 'engine_catchup') group by 1) l on l.ticker_id = p.ticker_id
     where p.rot_net <> coalesce(l.cash, 0) or p.rot_net < -p.rot_limit or p.rot_net > p.rot_up_limit
  )
  select coalesce(jsonb_agg(v), '[]'::jsonb) from (
    select v from v_conservation union all select v from v_wallets union all select v from v_start
    union all select v from v_comeback_claims
    union all select v from v_pools union all select v from v_seeds union all select v from v_holdings
    union all select v from v_coins union all select v from v_negative union all select v from v_single_open
    union all select v from v_engine_steps union all select v from v_rot_net
  ) all_v
$$;

-- 4. Net worth exactly as season_standings computes it.
create function xtal_private.player_net_worth(p_user uuid, p_season bigint) returns bigint
language sql stable set search_path = '' as $$
  select w.cash + coalesce((
           select sum(xtal_private.liquidation_value(p.cash, p.coins, h.coins))
             from public.holdings h
             join public.pools p on p.ticker_id = h.ticker_id
            where h.user_id = w.user_id and p.season_id = w.season_id and h.coins > 0), 0)::bigint
    from public.wallets w
   where w.user_id = p_user and w.season_id = p_season
$$;

-- Status for the signed-in player. Reads only; never advances the market or locks anything.
create function public.get_comeback() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := xtal_private.social_actor();
  v_floor bigint := coalesce((select value from public.config where key = 'COMEBACK_FLOOR_CASH'), 0);
  v_season public.seasons%rowtype;
  v_worth bigint;
  v_day date := (now() at time zone 'America/Los_Angeles')::date;
  v_claimed boolean;
  v_next timestamptz := ((v_day + 1)::timestamp at time zone 'America/Los_Angeles');
begin
  select * into v_season from public.seasons where status = 'open';
  if not found or now() < v_season.starts_at or now() >= v_season.ends_at or not public.market_access_allowed() then
    return jsonb_build_object('enabled', false, 'floor', v_floor::text);
  end if;
  v_worth := xtal_private.player_net_worth(v_uid, v_season.id);
  if v_worth is null then return jsonb_build_object('enabled', false, 'floor', v_floor::text); end if;
  v_claimed := exists (select 1 from xtal_private.comeback_claims
                        where season_id = v_season.id and user_id = v_uid and la_day = v_day);
  return jsonb_build_object(
    'enabled', v_floor > 0,
    'floor', v_floor::text,
    'netWorth', v_worth::text,
    'claimedToday', v_claimed,
    'eligible', v_floor > 0 and not v_claimed and v_worth < v_floor,
    'amount', greatest(v_floor - v_worth, 0)::text,
    'nextAt', v_next);
end $$;

-- The claim. Lock order matches a trade without its pool step: profile, season (shared), engine and pools
-- (inside advance_market), then the wallet. A player's own concurrent claims and trades serialize on the wallet.
create function public.claim_comeback() returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '2s' as $$
declare
  v_uid uuid := xtal_private.social_actor();
  v_now timestamptz := now();
  v_day date := (now() at time zone 'America/Los_Angeles')::date;
  v_floor bigint;
  v_season public.seasons%rowtype;
  v_wallet public.wallets%rowtype;
  v_worth bigint;
  v_amount bigint;
  v_ledger_id bigint;
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  perform 1 from public.profiles where user_id = v_uid for share;
  perform xtal_private.require_not_suspended(v_uid);
  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());

  -- Value the position at an up-to-date market, exactly as a trade would see it.
  begin
    perform xtal_private.advance_market(true);
  exception when others then
    perform xtal_private.engine_log_error('claim_comeback', sqlerrm);
  end;

  select * into v_season from public.seasons where status = 'open' for share;
  if not found or v_now < v_season.starts_at or v_now >= v_season.ends_at then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;
  if (select value from public.config where key = 'TRADING_HALTED' for share) <> 0 then
    perform xtal_private.raise_code('TRADING_HALTED');
  end if;
  v_floor := coalesce((select value from public.config where key = 'COMEBACK_FLOOR_CASH' for share), 0);
  if v_floor <= 0 then perform xtal_private.raise_code('COMEBACK_OFF'); end if;

  select * into v_wallet from public.wallets where user_id = v_uid and season_id = v_season.id for update;
  if not found then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;

  if exists (select 1 from xtal_private.comeback_claims
              where season_id = v_season.id and user_id = v_uid and la_day = v_day) then
    perform xtal_private.raise_code('ALREADY_CLAIMED');
  end if;

  v_worth := xtal_private.player_net_worth(v_uid, v_season.id);
  if v_worth >= v_floor then perform xtal_private.raise_code('NOT_ELIGIBLE'); end if;
  v_amount := v_floor - v_worth;

  update public.wallets set cash = cash + v_amount, start_cash = start_cash + v_amount
   where user_id = v_uid and season_id = v_season.id returning * into v_wallet;
  insert into public.ledger (season_id, user_id, ticker_id, type, cash_delta, coin_delta, fee,
                             pool_cash_delta, pool_coin_delta, created_at)
    values (v_season.id, v_uid, null, 'comeback', v_amount, 0, 0, 0, 0, v_now)
    returning id into v_ledger_id;
  insert into xtal_private.comeback_claims (season_id, user_id, la_day, amount, net_worth_before, ledger_id, created_at)
    values (v_season.id, v_uid, v_day, v_amount, v_worth, v_ledger_id, v_now);

  return jsonb_build_object(
    'amount', v_amount::text,
    'walletCash', v_wallet.cash::text,
    'startCash', v_wallet.start_cash::text,
    'netWorth', (v_worth + v_amount)::text,
    'nextAt', ((v_day + 1)::timestamp at time zone 'America/Los_Angeles'));
end $$;

do $$
declare f text;
begin
  foreach f in array array['xtal_private.player_net_worth(uuid, bigint)', 'public.get_comeback()', 'public.claim_comeback()'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  grant execute on function public.get_comeback(), public.claim_comeback() to authenticated;
  if xtal_private.check_invariants() <> '[]'::jsonb then
    raise exception 'comeback_floor: invariants not clean after install: %', xtal_private.check_invariants();
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
