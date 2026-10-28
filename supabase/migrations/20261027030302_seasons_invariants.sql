-- Weekly reset, first-season bootstrap, invariant check, admin operations.

-- Opens a season, claims every staged approved ticker, seeds pools, grants all profiles.
-- Caller must hold the exclusive season lock and have closed any open season.
create function xtal_private.open_season(p_starts_at timestamptz, p_ends_at timestamptz)
returns bigint
language plpgsql set search_path = '' as $$
declare
  v_season_id bigint;
  v_seed_cash bigint := xtal_private.cfg('POOL_SEED_CASH');
  v_seed_coins bigint := xtal_private.cfg('POOL_SEED_COINS');
  v_count integer;
begin
  select count(*) into v_count from public.tickers where season_id is null and approved;
  if v_count < 5 or v_count > 10 then
    raise exception 'NEXT_TICKERS_NOT_READY: % approved staged tickers (need 5-10)', v_count using errcode = 'XT409';
  end if;

  insert into public.seasons (starts_at, ends_at, status) values (p_starts_at, p_ends_at, 'open')
    returning id into v_season_id;

  update public.tickers set season_id = v_season_id where season_id is null and approved;

  insert into public.pools (ticker_id, season_id, cash, coins, seed_cash, seed_coins)
    select t.id, v_season_id, v_seed_cash, v_seed_coins, v_seed_cash, v_seed_coins
      from public.tickers t where t.season_id = v_season_id;
  insert into public.ledger (season_id, ticker_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta)
    select v_season_id, t.id, 'seed', 0, 0, 0, v_seed_cash, v_seed_coins
      from public.tickers t where t.season_id = v_season_id;

  perform xtal_private.grant_wallet(p.user_id, v_season_id) from public.profiles p;
  return v_season_id;
end $$;

-- Next boundary: same local wall-clock time 7 days later in America/Los_Angeles (DST-aware),
-- advanced until it is in the future.
create function xtal_private.next_season_end(p_prev_end timestamptz, p_now timestamptz)
returns timestamptz
language plpgsql immutable set search_path = '' as $$
declare v_local timestamp := p_prev_end at time zone 'America/Los_Angeles';
begin
  loop
    v_local := v_local + interval '7 days';
    exit when (v_local at time zone 'America/Los_Angeles') > p_now;
  end loop;
  return v_local at time zone 'America/Los_Angeles';
end $$;

-- Idempotent: acts only when the open season's ends_at has passed.
-- Single transaction: close -> snapshot -> new season -> pools -> wallets/grants.
create function xtal_private.weekly_reset(p_now timestamptz default now())
returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_old public.seasons%rowtype;
  v_new_id bigint;
  v_ends timestamptz;
begin
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());

  select * into v_old from public.seasons where status = 'open' for update;
  if not found then
    return jsonb_build_object('action', 'none', 'reason', 'NO_OPEN_SEASON');
  end if;
  if p_now < v_old.ends_at then
    return jsonb_build_object('action', 'none', 'reason', 'NOT_DUE',
                              'season_id', v_old.id::text, 'ends_at', v_old.ends_at);
  end if;

  insert into public.leaderboard_history (season_id, user_id, pct_return_bps, rank)
    select v_old.id, s.user_id, s.pct_return_bps, s.rank from xtal_private.season_standings(v_old.id) s;

  update public.seasons set status = 'closed', closed_at = p_now where id = v_old.id;

  v_ends := xtal_private.next_season_end(v_old.ends_at, p_now);
  v_new_id := xtal_private.open_season(p_now, v_ends);

  return jsonb_build_object('action', 'reset', 'closed_season_id', v_old.id::text,
                            'new_season_id', v_new_id::text, 'ends_at', v_ends);
end $$;

-- Cron entry point (service role only). Records an alert when the reset cannot run.
create function public.server_weekly_reset()
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_result jsonb; v_msg text;
begin
  begin
    v_result := xtal_private.weekly_reset(now());
  exception when sqlstate 'XT409' then
    get stacked diagnostics v_msg = message_text;
    insert into xtal_private.admin_alerts (kind, detail) values ('reset_blocked', jsonb_build_object('message', v_msg));
    return jsonb_build_object('action', 'blocked', 'reason', 'NEXT_TICKERS_NOT_READY');
  end;
  return v_result;
end $$;

-- Admin-only bootstrap of the very first season (no open season may exist).
create function xtal_private.admin_start_first_season(p_ends_at timestamptz)
returns bigint
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  if exists (select 1 from public.seasons where status = 'open') then
    raise exception 'a season is already open';
  end if;
  if p_ends_at <= now() then raise exception 'ends_at must be in the future'; end if;
  return xtal_private.open_season(now(), p_ends_at);
end $$;

-- ---------------------------------------------------------------------------
-- Invariants. Returns a JSON array of violations (empty = healthy).
-- ---------------------------------------------------------------------------
create function xtal_private.check_invariants()
returns jsonb
language sql stable set search_path = '' as $$
  with
  season_totals as (
    select s.id as season_id,
      coalesce((select sum(w.cash) from public.wallets w where w.season_id = s.id), 0) as wallet_cash,
      coalesce((select sum(p.cash) from public.pools p where p.season_id = s.id), 0) as pool_cash,
      coalesce((select sum(l.fee) from public.ledger l where l.season_id = s.id), 0) as burned,
      coalesce((select sum(l.cash_delta) from public.ledger l where l.season_id = s.id and l.type = 'grant'), 0) as grants,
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
     where g.cash_delta is distinct from w.start_cash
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
  )
  select coalesce(jsonb_agg(v), '[]'::jsonb) from (
    select v from v_conservation union all select v from v_wallets union all select v from v_start
    union all select v from v_pools union all select v from v_seeds union all select v from v_holdings
    union all select v from v_coins union all select v from v_negative union all select v from v_single_open
  ) all_v
$$;

-- Runs under the exclusive season lock so no trade is mid-flight (consistent view).
-- On any violation: halt trading and record an admin alert.
create function xtal_private.run_invariant_check()
returns jsonb
language plpgsql set search_path = '' as $$
declare v_violations jsonb;
begin
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  v_violations := xtal_private.check_invariants();
  if jsonb_array_length(v_violations) > 0 then
    update public.config set value = 1, updated_at = now() where key = 'TRADING_HALTED';
    insert into xtal_private.admin_alerts (kind, detail)
      values ('invariant_violation', jsonb_build_object('violations', v_violations));
  end if;
  return jsonb_build_object('ok', jsonb_array_length(v_violations) = 0,
                            'violation_count', jsonb_array_length(v_violations),
                            'trading_halted', xtal_private.cfg('TRADING_HALTED') <> 0);
end $$;

-- Cron entry point (service role only). Returns counts only; details stay in admin_alerts.
create function public.server_invariant_check()
returns jsonb
language sql security definer set search_path = '' as $$
  select xtal_private.run_invariant_check()
$$;

-- Admin: halt or resume trading. Resuming requires a clean invariant check.
create function xtal_private.admin_set_trading_halted(p_halted boolean)
returns jsonb
language plpgsql set search_path = '' as $$
declare v_violations jsonb;
begin
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  if not p_halted then
    v_violations := xtal_private.check_invariants();
    if jsonb_array_length(v_violations) > 0 then
      return jsonb_build_object('ok', false, 'violations', v_violations);
    end if;
  end if;
  update public.config set value = case when p_halted then 1 else 0 end, updated_at = now()
   where key = 'TRADING_HALTED';
  return jsonb_build_object('ok', true, 'trading_halted', p_halted);
end $$;

-- Admin: stage a ticker for the next season (unapproved until manual review).
create function xtal_private.admin_add_ticker(p_symbol text, p_name text)
returns bigint
language plpgsql set search_path = '' as $$
declare v_id bigint;
begin
  if not xtal_private.name_passes_filter(p_symbol) or not xtal_private.name_passes_filter(p_name) then
    raise exception 'ticker rejected by word filter (backstop); choose another';
  end if;
  insert into public.tickers (symbol, name) values (upper(p_symbol), p_name) returning id into v_id;
  return v_id;
end $$;

-- Admin: approve or unapprove after manual review. Unapproving a live ticker stops its trading.
create function xtal_private.admin_set_ticker_approved(p_ticker_id bigint, p_approved boolean)
returns void
language plpgsql set search_path = '' as $$
begin
  update public.tickers
     set approved = p_approved, approved_at = case when p_approved then coalesce(approved_at, now()) end
   where id = p_ticker_id;
  if not found then raise exception 'ticker % not found', p_ticker_id; end if;
end $$;
