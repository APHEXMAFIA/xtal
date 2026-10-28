-- Live market (market plan of 2026-10-27): units, rotation, price ticks, leaderboard cache,
-- season clock, trade guards. No money is ever created: rotation only moves existing pool cash
-- between two pools of the open season, coins are never touched, and every rotation writes two
-- ledger rows that sum to zero, so the existing closed-economy invariants hold unchanged.
--
-- Units from here on: cash is in hundredths of XT (scale 2; 50.00 XT = 5000).
-- Coins are in millionths of a coin (scale 6). Display price in XT per coin = price_e8 / 10^4,
-- where price_e8 = floor(cash * 10^8 / coins) as before.

-- ---------------------------------------------------------------------------
-- 1. Config: new rules and keys
-- ---------------------------------------------------------------------------
alter table public.config drop constraint config_value_ranges;
delete from public.config where key = 'POOL_SEED_COINS';  -- replaced by each ticker's start price
update public.config set value = 5000, updated_at = now() where key = 'START_BALANCE';   -- 50.00 XT
-- Next season's pool seed cash per ticker. Set weekly to active players x 50.00 XT / tickers;
-- reused when not changed. 37500 = 30 players x 5000 / 4 tickers = 375.00 XT.
update public.config set value = 37500, updated_at = now() where key = 'POOL_SEED_CASH';
insert into public.config (key, value) values
  ('ROTATION_TICK_BPS', 20),       -- 0.20% of the smaller pool's cash per tick
  ('ROTATION_BAND_BPS', 2000),     -- rotation may move a pool at most 20% of its seed cash
  ('ROTATION_ENABLED', 1),         -- kill switch
  ('TRADE_MIN_INTERVAL_MS', 2000); -- one trade per player every 2 seconds
alter table public.config add constraint config_value_ranges check (
      (key <> 'FEE_BPS' or value < 10000)
  and (key <> 'MAX_TRADE_PCT_BPS' or value between 1 and 10000)
  and (key not in ('TRADING_HALTED', 'ROTATION_ENABLED') or value in (0, 1))
  and (key <> 'ROTATION_TICK_BPS' or value between 0 and 40)   -- hard cap 0.40%
  and (key <> 'ROTATION_BAND_BPS' or value between 0 and 5000)
  and (key not in ('START_BALANCE', 'MIN_TRADE', 'POOL_SEED_CASH',
                   'JOIN_RATE_LIMIT', 'JOIN_RATE_WINDOW_SECONDS') or value > 0)
);

-- ---------------------------------------------------------------------------
-- 2. Tickers carry a start price (hundredths of XT per whole coin)
-- ---------------------------------------------------------------------------
alter table public.tickers add column start_price bigint not null default 1000
  constraint ticker_start_price check (start_price between 1 and 1000000);
alter table public.tickers alter column start_price drop default;

-- ---------------------------------------------------------------------------
-- 3. Ledger: rotation rows (pool-only cash movement; user, coins and fee untouched)
-- ---------------------------------------------------------------------------
alter table public.ledger drop constraint ledger_type_check;
alter table public.ledger add constraint ledger_type_check
  check (type in ('grant', 'seed', 'buy', 'sell', 'rotation'));
alter table public.ledger drop constraint ledger_shape;
alter table public.ledger add constraint ledger_shape check (case type
  when 'grant' then user_id is not null and ticker_id is null and cash_delta > 0
                    and coin_delta = 0 and fee = 0 and pool_cash_delta = 0 and pool_coin_delta = 0
  when 'seed'  then user_id is null and ticker_id is not null and cash_delta = 0
                    and coin_delta = 0 and fee = 0 and pool_cash_delta > 0 and pool_coin_delta > 0
  when 'buy'   then user_id is not null and ticker_id is not null and cash_delta < 0
                    and coin_delta > 0 and pool_cash_delta = -cash_delta - fee
                    and pool_coin_delta = -coin_delta
  when 'sell'  then user_id is not null and ticker_id is not null and cash_delta > 0
                    and coin_delta < 0 and pool_cash_delta = -(cash_delta + fee)
                    and pool_coin_delta = -coin_delta
  when 'rotation' then user_id is null and ticker_id is not null and cash_delta = 0
                    and coin_delta = 0 and fee = 0 and pool_cash_delta <> 0 and pool_coin_delta = 0
end);

alter table xtal_private.admin_alerts drop constraint admin_alerts_kind_check;
alter table xtal_private.admin_alerts add constraint admin_alerts_kind_check
  check (kind in ('invariant_violation', 'reset_blocked', 'reset_failed', 'job_failed'));

-- ---------------------------------------------------------------------------
-- 4. Private market tables (no client access; read through functions only)
-- ---------------------------------------------------------------------------
-- Net cash rotation has moved into each pool (negative = moved out).
create table xtal_private.pool_rotation (
  ticker_id bigint primary key references public.tickers (id),
  rot_net bigint not null default 0
);

-- Single row. version increases on every pool change, in commit order (the row lock is held to
-- the end of the changing transaction), so "ticks with version > v" is always complete.
create table xtal_private.market_state (
  id boolean primary key default true check (id),
  version bigint not null,
  updated_at timestamptz not null default now()
);
insert into xtal_private.market_state (id, version) values (true, 0);

-- Exact pool state after each change. The display price is computed from cash and coins.
create table xtal_private.price_ticks (
  version bigint primary key,
  season_id bigint not null references public.seasons (id),
  ticker_id bigint not null references public.tickers (id),
  cash bigint not null,
  coins bigint not null,
  source text not null check (source in ('seed', 'trade', 'rotation')),
  created_at timestamptz not null default now()
);
create index price_ticks_ticker on xtal_private.price_ticks (ticker_id, version);
create index price_ticks_season on xtal_private.price_ticks (season_id);

-- Hourly candles kept after a season closes (raw ticks are cleared at the reset).
create table xtal_private.price_candles (
  season_id bigint not null references public.seasons (id),
  ticker_id bigint not null references public.tickers (id),
  hour timestamptz not null,
  open_e8 bigint not null, high_e8 bigint not null, low_e8 bigint not null, close_e8 bigint not null,
  ticks integer not null,
  primary key (ticker_id, hour)
);

-- Open season standings, refreshed every minute and at the reset.
create table xtal_private.leaderboard_cache (
  season_id bigint not null references public.seasons (id),
  user_id uuid not null references public.profiles (user_id),
  rank bigint not null,
  pct_return_bps bigint not null,
  refreshed_at timestamptz not null,
  primary key (season_id, user_id)
);

create table xtal_private.job_heartbeat (
  job text primary key,
  last_ok_at timestamptz,
  last_result jsonb,
  last_error text,
  last_error_at timestamptz
);

alter table xtal_private.pool_rotation enable row level security;
alter table xtal_private.market_state enable row level security;
alter table xtal_private.price_ticks enable row level security;
alter table xtal_private.price_candles enable row level security;
alter table xtal_private.leaderboard_cache enable row level security;
alter table xtal_private.job_heartbeat enable row level security;
revoke all on all tables in schema xtal_private from anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Every pool change bumps the market version and records a price tick.
--    Source: 'seed' on insert; 'rotation' when the rotation sets xtal.pool_change_source; else 'trade'.
-- ---------------------------------------------------------------------------
create function xtal_private.on_pool_change() returns trigger
language plpgsql set search_path = '' as $$
declare v_version bigint;
begin
  if tg_op = 'UPDATE' and new.cash = old.cash and new.coins = old.coins then return null; end if;
  update xtal_private.market_state set version = version + 1, updated_at = now()
   where id returning version into v_version;
  insert into xtal_private.price_ticks (version, season_id, ticker_id, cash, coins, source)
    values (v_version, new.season_id, new.ticker_id, new.cash, new.coins,
            case when tg_op = 'INSERT' then 'seed'
                 else coalesce(nullif(current_setting('xtal.pool_change_source', true), ''), 'trade') end);
  return null;
end $$;
create trigger pools_price_tick after insert or update of cash, coins on public.pools
  for each row execute function xtal_private.on_pool_change();

-- ---------------------------------------------------------------------------
-- 6. Seasons: start prices, 2-10 tickers, reuse last week's tickers when none are staged
-- ---------------------------------------------------------------------------
create or replace function xtal_private.open_season(p_starts_at timestamptz, p_ends_at timestamptz)
returns bigint
language plpgsql set search_path = '' as $$
declare
  v_season_id bigint;
  v_seed_cash bigint := xtal_private.cfg('POOL_SEED_CASH');
  v_prev bigint;
  v_count integer;
begin
  select count(*) into v_count from public.tickers where season_id is null and approved;
  if v_count = 0 then
    -- Nothing staged: reuse the previous season's live tickers (same symbols, names, start prices).
    select id into v_prev from public.seasons where status = 'closed' order by id desc limit 1;
    if v_prev is not null then
      insert into public.tickers (symbol, name, start_price, approved, approved_at)
        select t.symbol, t.name, t.start_price, true, now()
          from public.tickers t where t.season_id = v_prev and t.approved;
      select count(*) into v_count from public.tickers where season_id is null and approved;
    end if;
  end if;
  if v_count < 2 or v_count > 10 then
    raise exception 'NEXT_TICKERS_NOT_READY: % approved staged tickers (need 2-10)', v_count using errcode = 'XT409';
  end if;

  insert into public.seasons (starts_at, ends_at, status) values (p_starts_at, p_ends_at, 'open')
    returning id into v_season_id;

  update public.tickers set season_id = v_season_id where season_id is null and approved;

  -- coins (millionths) = seed cash (hundredths XT) x 10^6 / start price (hundredths XT per coin)
  insert into public.pools (ticker_id, season_id, cash, coins, seed_cash, seed_coins)
    select t.id, v_season_id, v_seed_cash, c.coins, v_seed_cash, c.coins
      from public.tickers t
      cross join lateral (select div(v_seed_cash::numeric * 1000000, t.start_price)::bigint as coins) c
     where t.season_id = v_season_id;
  insert into public.ledger (season_id, ticker_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta)
    select v_season_id, p.ticker_id, 'seed', 0, 0, 0, p.seed_cash, p.seed_coins
      from public.pools p where p.season_id = v_season_id;
  insert into xtal_private.pool_rotation (ticker_id)
    select p.ticker_id from public.pools p where p.season_id = v_season_id;

  perform xtal_private.grant_wallet(p.user_id, v_season_id) from public.profiles p;
  return v_season_id;
end $$;

-- Open season standings into the cache (one snapshot; rows of other seasons are dropped).
create function xtal_private.refresh_leaderboard()
returns jsonb
language plpgsql set search_path = '' as $$
declare v_season_id bigint; v_rows integer;
begin
  select id into v_season_id from public.seasons where status = 'open';
  delete from xtal_private.leaderboard_cache;
  if v_season_id is null then return jsonb_build_object('action', 'none', 'reason', 'NO_OPEN_SEASON'); end if;
  insert into xtal_private.leaderboard_cache (season_id, user_id, rank, pct_return_bps, refreshed_at)
    select v_season_id, s.user_id, s.rank, s.pct_return_bps, now()
      from xtal_private.season_standings(v_season_id) s;
  get diagnostics v_rows = row_count;
  return jsonb_build_object('action', 'refreshed', 'season_id', v_season_id::text, 'rows', v_rows);
end $$;

-- Same reset as before, plus: hourly candles for the closing season, raw ticks cleared,
-- leaderboard cache rebuilt for the new season.
create or replace function xtal_private.weekly_reset(p_now timestamptz default now())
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

  insert into xtal_private.price_candles (season_id, ticker_id, hour, open_e8, high_e8, low_e8, close_e8, ticks)
    select v_old.id, t.ticker_id, t.hour,
           (array_agg(t.p order by t.version))[1], max(t.p), min(t.p),
           (array_agg(t.p order by t.version desc))[1], count(*)
      from (select pt.ticker_id, pt.version, date_trunc('hour', pt.created_at) as hour,
                   div(pt.cash::numeric * 100000000, pt.coins)::bigint as p
              from xtal_private.price_ticks pt where pt.season_id = v_old.id) t
     group by t.ticker_id, t.hour;
  delete from xtal_private.price_ticks where season_id = v_old.id;

  update public.seasons set status = 'closed', closed_at = p_now where id = v_old.id;

  v_ends := xtal_private.next_season_end(v_old.ends_at, p_now);
  v_new_id := xtal_private.open_season(p_now, v_ends);
  perform xtal_private.refresh_leaderboard();

  return jsonb_build_object('action', 'reset', 'closed_season_id', v_old.id::text,
                            'new_season_id', v_new_id::text, 'ends_at', v_ends);
end $$;

-- Hourly: advance the season if due (Sunday 6 PM Los Angeles once the first season is set that
-- way), then check invariants right after a reset. A blocked reset alerts; trading stays closed.
create function xtal_private.season_clock()
returns jsonb
language plpgsql set search_path = '' as $$
declare v_result jsonb; v_msg text;
begin
  begin
    v_result := xtal_private.weekly_reset(now());
  exception when sqlstate 'XT409' then
    get stacked diagnostics v_msg = message_text;
    insert into xtal_private.admin_alerts (kind, detail) values ('reset_blocked', jsonb_build_object('message', v_msg));
    return jsonb_build_object('action', 'blocked', 'reason', 'NEXT_TICKERS_NOT_READY');
  end;
  if v_result->>'action' = 'reset' then
    v_result := v_result || jsonb_build_object('invariants', xtal_private.run_invariant_check());
  end if;
  return v_result;
end $$;

-- The next Sunday 18:00 in Los Angeles strictly after p_now (for starting the first season).
create function xtal_private.next_sunday_6pm(p_now timestamptz default now())
returns timestamptz
language plpgsql stable set search_path = '' as $$
declare v_local timestamp := date_trunc('day', p_now at time zone 'America/Los_Angeles') + interval '18 hours';
begin
  v_local := v_local + make_interval(days => (7 - extract(dow from v_local)::int) % 7);
  if (v_local at time zone 'America/Los_Angeles') <= p_now then v_local := v_local + interval '7 days'; end if;
  return v_local at time zone 'America/Los_Angeles';
end $$;

-- ---------------------------------------------------------------------------
-- 7. Rotation: one tick moves d = floor(min(cash_A, cash_B) x tick_bps / 10000) from A to B.
-- Lock order: rotation lock (try) -> season advisory lock shared (try) -> season row share ->
-- halt row share -> both tickers share (id order) -> both pools update (id order) -> market_state.
-- Trades lock one pool and take market_state last, so there is no deadlock cycle.
-- ---------------------------------------------------------------------------
create function xtal_private.rotation_lock_key() returns bigint
language sql immutable set search_path = '' as $$ select 7305421002::bigint $$;

create function xtal_private.rotation_tick(p_random_seed double precision default null)
returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_season public.seasons%rowtype;
  v_tick bigint := xtal_private.cfg('ROTATION_TICK_BPS');
  v_band bigint := xtal_private.cfg('ROTATION_BAND_BPS');
  v_ids bigint[];
  v_a public.pools%rowtype;
  v_b public.pools%rowtype;
  v_ra bigint; v_rb bigint;
  v_from bigint; v_to bigint;
  v_d bigint;
  v_before bigint; v_after bigint;
begin
  if xtal_private.cfg('ROTATION_ENABLED') = 0 then
    return jsonb_build_object('action', 'skip', 'reason', 'DISABLED');
  end if;
  if not pg_try_advisory_xact_lock(xtal_private.rotation_lock_key()) then
    return jsonb_build_object('action', 'skip', 'reason', 'OVERLAP');
  end if;
  if not pg_try_advisory_xact_lock_shared(xtal_private.season_lock_key()) then
    return jsonb_build_object('action', 'skip', 'reason', 'RESET_RUNNING');
  end if;
  select * into v_season from public.seasons where status = 'open' for share;
  if not found or now() < v_season.starts_at or now() >= v_season.ends_at then
    return jsonb_build_object('action', 'skip', 'reason', 'SEASON_CLOSED');
  end if;
  if (select value from public.config where key = 'TRADING_HALTED' for share) <> 0 then
    return jsonb_build_object('action', 'skip', 'reason', 'HALTED');
  end if;

  -- Randomness is drawn now, from the database generator. A seed is for reproducible tests only.
  if p_random_seed is not null then perform setseed(p_random_seed); end if;
  select array_agg(x.id) into v_ids from (
    select t.id from public.tickers t join public.pools p on p.ticker_id = t.id
     where t.season_id = v_season.id and t.approved order by t.id) x;
  if coalesce(array_length(v_ids, 1), 0) < 2 then
    return jsonb_build_object('action', 'skip', 'reason', 'TOO_FEW_TICKERS');
  end if;
  select array_agg(x.id) into v_ids from (
    select u.id from unnest(v_ids) as u(id) order by random() limit 2) x;
  v_from := v_ids[1]; v_to := v_ids[2];

  perform 1 from public.tickers where id in (v_from, v_to) and approved order by id for share;
  if not found or (select count(*) from public.tickers where id in (v_from, v_to) and approved) <> 2 then
    return jsonb_build_object('action', 'skip', 'reason', 'TICKER_UNAVAILABLE');
  end if;
  perform 1 from public.pools where ticker_id in (v_from, v_to) order by ticker_id for update;
  select * into v_a from public.pools where ticker_id = v_from;
  select * into v_b from public.pools where ticker_id = v_to;

  v_d := div(least(v_a.cash, v_b.cash)::numeric * v_tick, 10000)::bigint;
  if v_d <= 0 then return jsonb_build_object('action', 'skip', 'reason', 'ZERO_TICK'); end if;

  insert into xtal_private.pool_rotation (ticker_id) values (v_from), (v_to) on conflict do nothing;
  select rot_net into v_ra from xtal_private.pool_rotation where ticker_id = v_from;
  select rot_net into v_rb from xtal_private.pool_rotation where ticker_id = v_to;

  -- Band: rotation never moves a pool more than band% of its seed cash, in either direction.
  if not (v_ra - v_d >= -div(v_a.seed_cash::numeric * v_band, 10000)
          and v_rb + v_d <= div(v_b.seed_cash::numeric * v_band, 10000)) then
    if v_rb - v_d >= -div(v_b.seed_cash::numeric * v_band, 10000)
       and v_ra + v_d <= div(v_a.seed_cash::numeric * v_band, 10000) then
      v_from := v_b.ticker_id; v_to := v_a.ticker_id;  -- reverse direction
    else
      return jsonb_build_object('action', 'skip', 'reason', 'BAND');
    end if;
  end if;

  v_before := v_a.cash + v_b.cash;
  perform set_config('xtal.pool_change_source', 'rotation', true);
  update public.pools set cash = cash - v_d, updated_at = now() where ticker_id = v_from;
  update public.pools set cash = cash + v_d, updated_at = now() where ticker_id = v_to;
  perform set_config('xtal.pool_change_source', '', true);
  update xtal_private.pool_rotation set rot_net = rot_net - v_d where ticker_id = v_from;
  update xtal_private.pool_rotation set rot_net = rot_net + v_d where ticker_id = v_to;
  insert into public.ledger (season_id, ticker_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta)
    values (v_season.id, v_from, 'rotation', 0, 0, 0, -v_d, 0),
           (v_season.id, v_to, 'rotation', 0, 0, 0, v_d, 0);

  select sum(cash) into v_after from public.pools where ticker_id in (v_from, v_to);
  if v_after <> v_before then
    raise exception 'ROTATION_CONSERVATION: % before, % after', v_before, v_after;
  end if;
  return jsonb_build_object('action', 'rotated', 'season_id', v_season.id::text,
                            'from', v_from::text, 'to', v_to::text, 'amount', v_d::text);
end $$;

-- ---------------------------------------------------------------------------
-- 8. Trades: optional min_out (stale-quote protection) and a per-player rate limit.
--    Signature change: execute_trade(ticker, side, amount, min_out default null).
-- ---------------------------------------------------------------------------
drop function public.execute_trade(bigint, text, bigint);
create function public.execute_trade(p_ticker_id bigint, p_side text, p_amount bigint,
                                     p_min_out bigint default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_season public.seasons%rowtype;
  v_ticker public.tickers%rowtype;
  v_pool public.pools%rowtype;
  v_wallet public.wallets%rowtype;
  v_held bigint;
  v_eval record;
  v_ledger_id bigint;
  v_now timestamptz := now();
  v_interval_ms bigint;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if p_side is null or p_side not in ('buy', 'sell') then perform xtal_private.raise_code('INVALID_SIDE'); end if;
  if p_amount is null or p_amount <= 0 then perform xtal_private.raise_code('INVALID_AMOUNT'); end if;
  if p_min_out is not null and p_min_out < 0 then perform xtal_private.raise_code('INVALID_AMOUNT'); end if;
  if p_ticker_id is null then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;

  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());

  select * into v_season from public.seasons where status = 'open' for share;
  if not found or v_now < v_season.starts_at or v_now >= v_season.ends_at then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;

  if (select value from public.config where key = 'TRADING_HALTED' for share) <> 0 then
    perform xtal_private.raise_code('TRADING_HALTED');
  end if;

  select * into v_ticker from public.tickers
   where id = p_ticker_id and season_id = v_season.id for share;
  if not found or not v_ticker.approved then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;

  select * into v_pool from public.pools where ticker_id = p_ticker_id for update;
  if not found then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;

  select * into v_wallet from public.wallets
   where user_id = v_uid and season_id = v_season.id for update;
  if not found then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;

  -- Rate limit, checked under the wallet lock so a player's concurrent trades serialize here.
  v_interval_ms := xtal_private.cfg('TRADE_MIN_INTERVAL_MS');
  if v_interval_ms > 0 and exists (
       select 1 from public.ledger l
        where l.user_id = v_uid and l.season_id = v_season.id and l.type in ('buy', 'sell')
          and l.created_at > v_now - make_interval(secs => v_interval_ms / 1000.0)) then
    perform xtal_private.raise_code('RATE_LIMITED');
  end if;

  select h.coins into v_held from public.holdings h
   where h.user_id = v_uid and h.ticker_id = p_ticker_id for update;
  v_held := coalesce(v_held, 0);

  select * into v_eval from xtal_private.evaluate_trade(
    p_side, p_amount, v_pool.cash, v_pool.coins, v_wallet.cash, v_held);
  if v_eval.code <> 'OK' then perform xtal_private.raise_code(v_eval.code); end if;
  -- min_out: coins received (buy) or net cash received (sell) must not fall below the quote.
  if p_min_out is not null and (case when p_side = 'buy' then v_eval.coins else v_eval.net end) < p_min_out then
    perform xtal_private.raise_code('SLIPPAGE');
  end if;

  if p_side = 'buy' then
    update public.pools set cash = cash + v_eval.net, coins = coins - v_eval.coins, updated_at = v_now
     where ticker_id = p_ticker_id returning * into v_pool;
    update public.wallets set cash = cash - p_amount
     where user_id = v_uid and season_id = v_season.id returning * into v_wallet;
    insert into public.holdings (user_id, ticker_id, coins) values (v_uid, p_ticker_id, v_eval.coins)
      on conflict (user_id, ticker_id) do update set coins = public.holdings.coins + excluded.coins
      returning coins into v_held;
    insert into public.ledger (season_id, user_id, ticker_id, type, cash_delta, coin_delta, fee,
                               pool_cash_delta, pool_coin_delta, created_at)
      values (v_season.id, v_uid, p_ticker_id, 'buy', -p_amount, v_eval.coins, v_eval.fee,
              v_eval.net, -v_eval.coins, v_now)
      returning id into v_ledger_id;
  else
    update public.pools set cash = cash - v_eval.gross, coins = coins + p_amount, updated_at = v_now
     where ticker_id = p_ticker_id returning * into v_pool;
    update public.wallets set cash = cash + v_eval.net
     where user_id = v_uid and season_id = v_season.id returning * into v_wallet;
    update public.holdings set coins = coins - p_amount
     where user_id = v_uid and ticker_id = p_ticker_id returning coins into v_held;
    insert into public.ledger (season_id, user_id, ticker_id, type, cash_delta, coin_delta, fee,
                               pool_cash_delta, pool_coin_delta, created_at)
      values (v_season.id, v_uid, p_ticker_id, 'sell', v_eval.net, -p_amount, v_eval.fee,
              -v_eval.gross, p_amount, v_now)
      returning id into v_ledger_id;
  end if;

  return jsonb_build_object(
    'receipt_id', v_ledger_id::text,
    'season_id', v_season.id::text,
    'ticker_id', p_ticker_id::text,
    'side', p_side,
    'gross_cash', v_eval.gross::text,
    'fee', v_eval.fee::text,
    'net_cash', v_eval.net::text,
    'coins', v_eval.coins::text,
    'wallet_cash', v_wallet.cash::text,
    'holding_coins', v_held::text,
    'pool_cash', v_pool.cash::text,
    'pool_coins', v_pool.coins::text,
    'executed_at', v_now);
end $$;

-- ---------------------------------------------------------------------------
-- 9. Admin: tickers need a start price (hundredths of XT per coin, 0.01-10,000.00 XT)
-- ---------------------------------------------------------------------------
drop function xtal_private.admin_add_ticker(text, text);
create function xtal_private.admin_add_ticker(p_symbol text, p_name text, p_start_price bigint)
returns bigint
language plpgsql set search_path = '' as $$
declare v_id bigint;
begin
  if not xtal_private.name_passes_filter(p_symbol) or not xtal_private.name_passes_filter(p_name) then
    raise exception 'ticker rejected by word filter (backstop); choose another';
  end if;
  insert into public.tickers (symbol, name, start_price) values (upper(p_symbol), p_name, p_start_price)
    returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 10. Reads for players (logged-in players only; nothing about rotation is exposed)
-- ---------------------------------------------------------------------------
-- Season status shared by the market reads (same rules as get_snapshot).
create function xtal_private.market_season()
returns table (id bigint, status text)
language sql stable set search_path = '' as $$
  select s.id,
         case when s.id is null then 'none'
              when s.status = 'closed' or now() >= s.ends_at then 'closed'
              when now() < s.starts_at then 'pending'
              when xtal_private.cfg('TRADING_HALTED') <> 0 then 'halted'
              else 'open' end
    from (select 1) one
    left join lateral (select * from public.seasons
                        order by (status = 'open') desc, id desc limit 1) s on true
$$;

create function xtal_private.require_player() returns uuid
language plpgsql stable set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if not exists (select 1 from public.profiles where user_id = v_uid) then
    perform xtal_private.raise_code('NOT_A_PLAYER');
  end if;
  return v_uid;
end $$;

-- Cheap poll. Unchanged since p_since: version and season status only. Otherwise the open
-- season's pools (cash, coins) and up to 500 ticks after p_since (truncated = refetch charts).
create function public.get_market(p_since bigint default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_version bigint;
  v_season record;
  v_ticks jsonb;
  v_count integer;
begin
  perform xtal_private.require_player();
  select version into v_version from xtal_private.market_state;
  select * into v_season from xtal_private.market_season();
  if p_since is not null and p_since >= v_version then
    return jsonb_build_object('version', v_version::text, 'changed', false,
      'season', case when v_season.id is null then null else
        jsonb_build_object('id', v_season.id::text, 'status', v_season.status) end);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('version', x.version::text, 'ticker_id', x.ticker_id::text,
                                               'cash', x.cash::text, 'coins', x.coins::text,
                                               'at', x.created_at) order by x.version), '[]'::jsonb),
         count(*)
    into v_ticks, v_count
    from (select pt.* from xtal_private.price_ticks pt
           where p_since is not null and pt.version > p_since and pt.season_id = v_season.id
           order by pt.version limit 501) x;
  return jsonb_build_object(
    'version', v_version::text, 'changed', true,
    'season', case when v_season.id is null then null else
      jsonb_build_object('id', v_season.id::text, 'status', v_season.status) end,
    'pools', coalesce((
      select jsonb_agg(jsonb_build_object('ticker_id', p.ticker_id::text, 'cash', p.cash::text,
                                          'coins', p.coins::text) order by p.ticker_id)
        from public.pools p join public.tickers t on t.id = p.ticker_id
       where p.season_id = v_season.id and t.approved), '[]'::jsonb),
    'ticks', case when v_count > 500 then '[]'::jsonb else v_ticks end,
    'ticks_truncated', v_count > 500);
end $$;

-- Chart backfill for one ticker of the open season, oldest first, after p_after.
create function public.get_ticks(p_ticker_id bigint, p_after bigint default 0, p_limit integer default 1000)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform xtal_private.require_player();
  return coalesce((
    select jsonb_agg(jsonb_build_object('version', x.version::text, 'cash', x.cash::text,
                                        'coins', x.coins::text, 'at', x.created_at) order by x.version)
      from (select pt.* from xtal_private.price_ticks pt
              join public.seasons s on s.id = pt.season_id and s.status = 'open'
             where pt.ticker_id = p_ticker_id and pt.version > coalesce(p_after, 0)
             order by pt.version limit least(greatest(coalesce(p_limit, 1000), 1), 2000)) x), '[]'::jsonb);
end $$;

-- Hourly candles of a closed season's ticker.
create function public.get_candles(p_season_id bigint, p_ticker_id bigint)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform xtal_private.require_player();
  return coalesce((
    select jsonb_agg(jsonb_build_object('hour', c.hour, 'open_e8', c.open_e8::text, 'high_e8', c.high_e8::text,
                                        'low_e8', c.low_e8::text, 'close_e8', c.close_e8::text) order by c.hour)
      from xtal_private.price_candles c
     where c.season_id = p_season_id and c.ticker_id = p_ticker_id), '[]'::jsonb);
end $$;

-- Leaderboard: the open season reads the minute cache (falls back to live before the first refresh).
create or replace function public.get_leaderboard(p_season_id bigint default null)
returns table (rank bigint, username text, pct_return_bps text, is_you boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_season public.seasons%rowtype;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if p_season_id is null then
    select * into v_season from public.seasons where status = 'open';
  else
    select * into v_season from public.seasons where id = p_season_id;
  end if;
  if not found then return; end if;

  if v_season.status = 'closed' then
    return query
      select lh.rank::bigint, pr.username, lh.pct_return_bps::text, lh.user_id = v_uid
        from public.leaderboard_history lh join public.profiles pr on pr.user_id = lh.user_id
       where lh.season_id = v_season.id
       order by lh.rank, pr.username;
  elsif exists (select 1 from xtal_private.leaderboard_cache lc where lc.season_id = v_season.id) then
    return query
      select lc.rank, pr.username, lc.pct_return_bps::text, lc.user_id = v_uid
        from xtal_private.leaderboard_cache lc join public.profiles pr on pr.user_id = lc.user_id
       where lc.season_id = v_season.id
       order by lc.rank, pr.username;
  else
    return query
      select s.rank, s.username, s.pct_return_bps::text, s.user_id = v_uid
        from xtal_private.season_standings(v_season.id) s;
  end if;
end $$;


-- Snapshot gains the market version (poll /market with since = version). Grants are kept.
create or replace function public.get_snapshot()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_season public.seasons%rowtype;
  v_me record;
  v_status text;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  select * into v_profile from public.profiles where user_id = v_uid;
  if not found then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;

  select * into v_season from public.seasons where status = 'open';
  if not found then
    select * into v_season from public.seasons order by id desc limit 1;
  end if;

  v_status := case
    when v_season.id is null then 'none'
    when v_season.status = 'closed' or now() >= v_season.ends_at then 'closed'
    when now() < v_season.starts_at then 'pending'
    when xtal_private.cfg('TRADING_HALTED') <> 0 then 'halted'
    else 'open' end;

  select s.* into v_me from xtal_private.season_standings(v_season.id) s where s.user_id = v_uid;

  return jsonb_build_object(
    'server_time', now(),
    'version', (select ms.version::text from xtal_private.market_state ms),
    'season', case when v_season.id is null then null else jsonb_build_object(
      'id', v_season.id::text, 'starts_at', v_season.starts_at, 'ends_at', v_season.ends_at,
      'status', v_status) end,
    'rules', jsonb_build_object(
      'fee_bps', xtal_private.cfg('FEE_BPS')::text,
      'min_trade_cash', xtal_private.cfg('MIN_TRADE')::text,
      'max_trade_pct_bps', xtal_private.cfg('MAX_TRADE_PCT_BPS')::text),
    'player', jsonb_build_object(
      'username', v_profile.username,
      'display_name', v_profile.display_name,
      'in_season', v_me.user_id is not null,
      'cash', v_me.cash::text,
      'start_cash', v_me.start_cash::text,
      'net_worth', v_me.net_worth::text,
      'pct_return_bps', v_me.pct_return_bps::text,
      'rank', v_me.rank::text,
      'last_receipt_id', (select max(l.id)::text from public.ledger l
                           where l.user_id = v_uid and l.season_id = v_season.id
                             and l.type in ('buy', 'sell'))),
    'tickers', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id::text, 'symbol', t.symbol, 'name', t.name,
               'pool_cash', p.cash::text, 'pool_coins', p.coins::text,
               'price_e8', div(p.cash::numeric * 100000000, p.coins)::text,
               'seed_cash', p.seed_cash::text, 'seed_coins', p.seed_coins::text,
               -- floor((price / seed_price - 1) * 10000), exact integer arithmetic
               'change_bps', xtal_private.floor_div(
                   (p.cash::numeric * p.seed_coins - p.coins::numeric * p.seed_cash) * 10000,
                   p.coins::numeric * p.seed_cash)::text,
               'max_trade_cash', div(p.cash::numeric * xtal_private.cfg('MAX_TRADE_PCT_BPS'), 10000)::text)
             order by t.symbol)
        from public.tickers t join public.pools p on p.ticker_id = t.id
       where t.season_id = v_season.id and t.approved), '[]'::jsonb),
    'holdings', coalesce((
      select jsonb_agg(jsonb_build_object(
               'ticker_id', h.ticker_id::text, 'coins', h.coins::text,
               'liquidation_value', xtal_private.liquidation_value(p.cash, p.coins, h.coins)::text)
             order by t.symbol)
        from public.holdings h
        join public.pools p on p.ticker_id = h.ticker_id
        join public.tickers t on t.id = h.ticker_id
       where h.user_id = v_uid and p.season_id = v_season.id and h.coins > 0), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 11. Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.execute_trade(bigint, text, bigint, bigint) from public, anon, authenticated, service_role;
revoke execute on function public.get_market(bigint) from public, anon, authenticated, service_role;
revoke execute on function public.get_ticks(bigint, bigint, integer) from public, anon, authenticated, service_role;
revoke execute on function public.get_candles(bigint, bigint) from public, anon, authenticated, service_role;
grant execute on function public.execute_trade(bigint, text, bigint, bigint) to authenticated;
grant execute on function public.get_market(bigint) to authenticated;
grant execute on function public.get_ticks(bigint, bigint, integer) to authenticated;
grant execute on function public.get_candles(bigint, bigint) to authenticated;
revoke execute on all functions in schema xtal_private from public, anon, authenticated, service_role;
