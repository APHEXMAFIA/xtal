-- =============================================================================
-- XTAL — complete database schema in one file.
--
-- Consolidated, byte-for-byte concatenation of the migrations in
-- supabase/migrations/ in order (all applied to the XTAL project as of 2026-10-26).
--
-- Use for: reading/reviewing the whole backend in one place, or setting up a
-- FRESH Supabase project (e.g. paste into the SQL editor, or run with psql).
-- Do NOT run against the existing XTAL project: it is already applied there and
-- the objects would collide. Ongoing changes still go in supabase/migrations/.
-- Regenerate this file whenever a migration is added.
-- =============================================================================


-- =============================================================================
-- migration: 20261027030055_schema.sql
-- =============================================================================

-- XTAL core schema. Fake-money game; no real money, ever.
-- All financial values are bigint cash units / coin units. No floating point.

create schema if not exists xtal_private;
revoke all on schema xtal_private from public;
do $$ begin
  execute 'revoke all on schema xtal_private from anon, authenticated, service_role';
exception when undefined_object then null; end $$;

-- ---------------------------------------------------------------------------
-- config: single source of economic parameters (key -> bigint)
-- ---------------------------------------------------------------------------
create table public.config (
  key text primary key check (key ~ '^[A-Z][A-Z0-9_]*$'),
  value bigint not null check (value >= 0),
  updated_at timestamptz not null default now(),
  constraint config_value_ranges check (
        (key <> 'FEE_BPS' or value < 10000)
    and (key <> 'MAX_TRADE_PCT_BPS' or value between 1 and 10000)
    and (key <> 'TRADING_HALTED' or value in (0, 1))
    and (key not in ('START_BALANCE', 'MIN_TRADE', 'POOL_SEED_CASH', 'POOL_SEED_COINS',
                     'JOIN_RATE_LIMIT', 'JOIN_RATE_WINDOW_SECONDS') or value > 0)
  )
);

insert into public.config (key, value) values
  ('START_BALANCE', 10000),
  ('FEE_BPS', 100),
  ('MAX_TRADE_PCT_BPS', 500),
  ('MIN_TRADE', 100),
  -- Launch values OPEN; these are development defaults.
  ('POOL_SEED_CASH', 100000),
  ('POOL_SEED_COINS', 1000000),
  -- 1 = all trading rejected. Set by the invariant check or an admin.
  ('TRADING_HALTED', 0),
  -- Join rate limit per hashed client IP.
  ('JOIN_RATE_LIMIT', 10),
  ('JOIN_RATE_WINDOW_SECONDS', 900);

-- ---------------------------------------------------------------------------
-- identity
-- ---------------------------------------------------------------------------
create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete restrict,
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  display_name text not null check (char_length(display_name) between 1 and 32
                                    and display_name !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now()
);

-- Alphabet: A-Z and 2-9, excluding 0, O, 1, I.
create table public.invite_codes (
  code text primary key check (code ~ '^[A-HJ-NP-Z2-9]{8}$'),
  batch text not null check (batch ~ '^[A-Za-z0-9_-]{1,40}$'),
  used_by uuid unique references auth.users (id) on delete restrict,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  constraint invite_used_consistent check ((used_by is null) = (used_at is null))
);

-- ---------------------------------------------------------------------------
-- seasons, tickers, pools
-- ---------------------------------------------------------------------------
create table public.seasons (
  id bigint generated always as identity primary key,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null check (status in ('open', 'closed')),
  closed_at timestamptz,
  constraint season_window check (ends_at > starts_at),
  constraint season_closed_at check ((status = 'closed') = (closed_at is not null))
);
create unique index seasons_one_open on public.seasons ((true)) where status = 'open';

-- season_id NULL = staged for the next season (claimed by the weekly reset).
create table public.tickers (
  id bigint generated always as identity primary key,
  season_id bigint references public.seasons (id),
  symbol text not null check (symbol ~ '^[A-Z]{2,6}$'),
  name text not null check (char_length(name) between 1 and 32 and name !~ '[[:cntrl:]]'),
  approved boolean not null default false,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  constraint ticker_approved_at check (approved = (approved_at is not null))
);
create unique index tickers_symbol_per_season on public.tickers (season_id, symbol) where season_id is not null;
create unique index tickers_symbol_staged on public.tickers (symbol) where season_id is null;

-- Reserves are strictly positive: the AMM math can never drain either side.
create table public.pools (
  ticker_id bigint primary key references public.tickers (id),
  season_id bigint not null references public.seasons (id),
  cash bigint not null check (cash > 0),
  coins bigint not null check (coins > 0),
  seed_cash bigint not null check (seed_cash > 0),
  seed_coins bigint not null check (seed_coins > 0),
  updated_at timestamptz not null default now()
);
create index pools_season on public.pools (season_id);

-- ---------------------------------------------------------------------------
-- player balances
-- ---------------------------------------------------------------------------
create table public.wallets (
  user_id uuid not null references public.profiles (user_id),
  season_id bigint not null references public.seasons (id),
  cash bigint not null check (cash >= 0),
  start_cash bigint not null check (start_cash > 0),
  primary key (user_id, season_id)
);
create index wallets_season on public.wallets (season_id);

create table public.holdings (
  user_id uuid not null references public.profiles (user_id),
  ticker_id bigint not null references public.tickers (id),
  coins bigint not null check (coins >= 0),
  primary key (user_id, ticker_id)
);
create index holdings_ticker on public.holdings (ticker_id);

-- ---------------------------------------------------------------------------
-- ledger: append-only record of every cash/coin movement.
--   cash_delta / coin_delta     = change to the player's wallet / holding
--   pool_cash_delta / pool_coin_delta = change to the pool's reserves
--   fee                         = cash burned
-- ---------------------------------------------------------------------------
create table public.ledger (
  id bigint generated always as identity primary key,
  season_id bigint not null references public.seasons (id),
  user_id uuid references public.profiles (user_id),
  ticker_id bigint references public.tickers (id),
  type text not null check (type in ('grant', 'seed', 'buy', 'sell')),
  cash_delta bigint not null,
  coin_delta bigint not null,
  fee bigint not null check (fee >= 0),
  pool_cash_delta bigint not null,
  pool_coin_delta bigint not null,
  created_at timestamptz not null default now(),
  constraint ledger_shape check (case type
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
  end)
);
create unique index ledger_one_grant_per_season on public.ledger (season_id, user_id) where type = 'grant';
create unique index ledger_one_seed_per_ticker on public.ledger (ticker_id) where type = 'seed';
create index ledger_user_season on public.ledger (user_id, season_id, id desc);
create index ledger_season on public.ledger (season_id);

create function xtal_private.ledger_is_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'ledger is append-only' using errcode = 'XT001';
end $$;

create trigger ledger_no_update_delete before update or delete on public.ledger
  for each row execute function xtal_private.ledger_is_append_only();
create trigger ledger_no_truncate before truncate on public.ledger
  for each statement execute function xtal_private.ledger_is_append_only();

-- ---------------------------------------------------------------------------
-- leaderboard history (final standings snapshot at season close)
-- ---------------------------------------------------------------------------
create table public.leaderboard_history (
  season_id bigint not null references public.seasons (id),
  user_id uuid not null references public.profiles (user_id),
  pct_return_bps bigint not null,
  rank integer not null check (rank > 0),
  primary key (season_id, user_id)
);

-- ---------------------------------------------------------------------------
-- private operational tables (not exposed through the Data API)
-- ---------------------------------------------------------------------------
-- Backstop word filter for usernames and tickers. Manual review remains required.
create table xtal_private.name_filter_terms (
  term text primary key check (term ~ '^[a-z0-9]{2,40}$'),
  reserved_exact boolean not null default false
);
insert into xtal_private.name_filter_terms (term, reserved_exact) values
  ('admin', false), ('xtal', false), ('moderator', false), ('support', false),
  ('system', true), ('official', false), ('staff', false), ('root', true);

-- Admin alert queue. Delivery destination is pending; scripts and cron logs read this.
create table xtal_private.admin_alerts (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('invariant_violation', 'reset_blocked', 'reset_failed')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  acknowledged_at timestamptz
);

-- Join attempts keyed by an HMAC of the client IP computed on the server; raw IPs are never stored.
create table xtal_private.join_attempts (
  id bigint generated always as identity primary key,
  ip_hash text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
  attempted_at timestamptz not null default now()
);
create index join_attempts_ip_time on xtal_private.join_attempts (ip_hash, attempted_at);


-- =============================================================================
-- migration: 20261027030158_economy.sql
-- =============================================================================

-- Economy: pure AMM math, trade evaluation, quote, execution, valuation, read projections.
-- Every intermediate product is computed in exact numeric and divided with div()
-- (integer quotient); numeric '/' rounds and is never used on money paths.

-- Reset/join/trade coordination key. Trades and joins take it shared;
-- the weekly reset and the invariant check take it exclusive.
create function xtal_private.season_lock_key() returns bigint
language sql immutable set search_path = '' as $$ select 7305421001::bigint $$;

create function xtal_private.cfg(p_key text) returns bigint
language sql stable set search_path = '' as $$
  select value from public.config where key = p_key
$$;

-- floor(a / b) for b > 0, correct for negative a.
create function xtal_private.floor_div(a numeric, b numeric) returns numeric
language sql immutable strict set search_path = '' as $$
  select case when mod(a, b) <> 0 and (a < 0) <> (b < 0) then div(a, b) - 1 else div(a, b) end
$$;

-- ceil(a / b) for a >= 0, b > 0.
create function xtal_private.ceil_div(a numeric, b numeric) returns numeric
language sql immutable strict set search_path = '' as $$
  select div(a + b - 1, b)
$$;

-- Buy with c cash spent.
create function xtal_private.calc_buy(
  p_pool_cash bigint, p_pool_coins bigint, p_cash bigint, p_fee_bps bigint,
  out fee bigint, out net bigint, out coins_out bigint)
language plpgsql immutable strict set search_path = '' as $$
begin
  fee := xtal_private.ceil_div(p_cash::numeric * p_fee_bps, 10000);
  net := p_cash - fee;
  coins_out := div(p_pool_coins::numeric * net, p_pool_cash::numeric + net);
end $$;

-- Sell s coins.
create function xtal_private.calc_sell(
  p_pool_cash bigint, p_pool_coins bigint, p_coins bigint, p_fee_bps bigint,
  out gross bigint, out fee bigint, out cash_out bigint)
language plpgsql immutable strict set search_path = '' as $$
begin
  gross := div(p_pool_cash::numeric * p_coins, p_pool_coins::numeric + p_coins);
  fee := xtal_private.ceil_div(gross::numeric * p_fee_bps, 10000);
  cash_out := gross - fee;
end $$;

-- Single source of truth for trade validation, shared by quote and execute.
-- PROVISIONAL (pending decision): limits use the pre-fee cash basis —
--   buy:  gross cash spent c          vs MIN_TRADE and cap
--   sell: gross cash leaving the pool vs MIN_TRADE and cap
--   cap = floor(pool_cash * MAX_TRADE_PCT_BPS / 10000), pool cash before the trade.
create function xtal_private.evaluate_trade(
  p_side text, p_amount bigint,
  p_pool_cash bigint, p_pool_coins bigint,
  p_wallet_cash bigint, p_held_coins bigint,
  out code text, out gross bigint, out fee bigint, out net bigint, out coins bigint,
  out max_cash bigint)
language plpgsql stable set search_path = '' as $$
declare
  v_fee_bps bigint := xtal_private.cfg('FEE_BPS');
  v_min bigint := xtal_private.cfg('MIN_TRADE');
begin
  max_cash := div(p_pool_cash::numeric * xtal_private.cfg('MAX_TRADE_PCT_BPS'), 10000);
  if p_side is null or p_side not in ('buy', 'sell') then code := 'INVALID_SIDE'; return; end if;
  if p_amount is null or p_amount <= 0 then code := 'INVALID_AMOUNT'; return; end if;

  if p_side = 'buy' then
    gross := p_amount;
    select b.fee, b.net, b.coins_out into fee, net, coins
      from xtal_private.calc_buy(p_pool_cash, p_pool_coins, p_amount, v_fee_bps) b;
    if gross < v_min then code := 'BELOW_MINIMUM';
    elsif gross > max_cash then code := 'ABOVE_MAXIMUM';
    elsif coins <= 0 then code := 'ZERO_OUTPUT';
    elsif p_wallet_cash is not null and p_wallet_cash < p_amount then code := 'INSUFFICIENT_CASH';
    else code := 'OK';
    end if;
  else
    coins := p_amount;
    select s.gross, s.fee, s.cash_out into gross, fee, net
      from xtal_private.calc_sell(p_pool_cash, p_pool_coins, p_amount, v_fee_bps) s;
    if p_held_coins is not null and p_held_coins < p_amount then code := 'INSUFFICIENT_HOLDINGS';
    elsif gross < v_min then code := 'BELOW_MINIMUM';
    elsif gross > max_cash then code := 'ABOVE_MAXIMUM';
    elsif net <= 0 then code := 'ZERO_OUTPUT';
    else code := 'OK';
    end if;
  end if;
end $$;

-- Hypothetical full-position liquidation value after fees (ignores MIN_TRADE and cap).
create function xtal_private.liquidation_value(p_pool_cash bigint, p_pool_coins bigint, p_coins bigint)
returns bigint language sql stable set search_path = '' as $$
  select case when p_coins <= 0 then 0::bigint
              else (xtal_private.calc_sell(p_pool_cash, p_pool_coins, p_coins, xtal_private.cfg('FEE_BPS'))).cash_out end
$$;

-- Standings for a season, computed in one statement (one snapshot).
-- pct_return_bps = floor((net_worth - start_cash) * 10000 / start_cash)  (rounds toward -infinity)
-- rank = competition rank (ties share a rank: 1,1,3); display order breaks ties by username.
create function xtal_private.season_standings(p_season_id bigint)
returns table (user_id uuid, username text, cash bigint, start_cash bigint,
               net_worth bigint, pct_return_bps bigint, rank bigint)
language sql stable set search_path = '' as $$
  with nw as (
    select w.user_id, w.cash, w.start_cash,
           w.cash + coalesce((
             select sum(xtal_private.liquidation_value(p.cash, p.coins, h.coins))
               from public.holdings h
               join public.pools p on p.ticker_id = h.ticker_id
              where h.user_id = w.user_id and p.season_id = w.season_id and h.coins > 0), 0)::bigint as net_worth
      from public.wallets w
     where w.season_id = p_season_id
  ), pct as (
    select nw.*, xtal_private.floor_div((nw.net_worth - nw.start_cash)::numeric * 10000, nw.start_cash)::bigint as pct_return_bps
      from nw
  )
  select pct.user_id, pr.username, pct.cash, pct.start_cash, pct.net_worth, pct.pct_return_bps,
         rank() over (order by pct.pct_return_bps desc)
    from pct join public.profiles pr on pr.user_id = pct.user_id
   order by 7, pr.username
$$;

create function xtal_private.raise_code(p_code text) returns void
language plpgsql set search_path = '' as $$
begin
  raise exception '%', p_code using errcode = 'XT400';
end $$;

-- ---------------------------------------------------------------------------
-- execute_trade: the only path that moves player money.
-- Lock order (everywhere): season advisory lock (shared) -> season row -> config halt row
--                          -> ticker row -> pool row -> wallet row -> holding row.
-- ---------------------------------------------------------------------------
create function public.execute_trade(p_ticker_id bigint, p_side text, p_amount bigint)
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
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if p_side is null or p_side not in ('buy', 'sell') then perform xtal_private.raise_code('INVALID_SIDE'); end if;
  if p_amount is null or p_amount <= 0 then perform xtal_private.raise_code('INVALID_AMOUNT'); end if;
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

  select h.coins into v_held from public.holdings h
   where h.user_id = v_uid and h.ticker_id = p_ticker_id for update;
  v_held := coalesce(v_held, 0);

  select * into v_eval from xtal_private.evaluate_trade(
    p_side, p_amount, v_pool.cash, v_pool.coins, v_wallet.cash, v_held);
  if v_eval.code <> 'OK' then perform xtal_private.raise_code(v_eval.code); end if;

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
-- quote_trade: same evaluation, no locks, no writes. Never raises on business rules.
-- ---------------------------------------------------------------------------
create function public.quote_trade(p_ticker_id bigint, p_side text, p_amount bigint)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_season public.seasons%rowtype;
  v_pool public.pools%rowtype;
  v_wallet_cash bigint;
  v_held bigint;
  v_eval record;
  v_code text;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;

  select * into v_season from public.seasons where status = 'open';
  if not found or now() < v_season.starts_at or now() >= v_season.ends_at then
    return jsonb_build_object('ok', false, 'code', 'SEASON_CLOSED');
  end if;
  if xtal_private.cfg('TRADING_HALTED') <> 0 then
    return jsonb_build_object('ok', false, 'code', 'TRADING_HALTED', 'season_id', v_season.id::text);
  end if;

  select p.* into v_pool from public.pools p join public.tickers t on t.id = p.ticker_id
   where p.ticker_id = p_ticker_id and t.season_id = v_season.id and t.approved;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'TICKER_UNAVAILABLE', 'season_id', v_season.id::text);
  end if;

  select w.cash into v_wallet_cash from public.wallets w where w.user_id = v_uid and w.season_id = v_season.id;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_A_PLAYER'); end if;
  select coalesce((select h.coins from public.holdings h where h.user_id = v_uid and h.ticker_id = p_ticker_id), 0)
    into v_held;

  select * into v_eval from xtal_private.evaluate_trade(
    p_side, p_amount, v_pool.cash, v_pool.coins, v_wallet_cash, v_held);
  v_code := v_eval.code;

  return jsonb_build_object(
    'ok', v_code = 'OK',
    'code', v_code,
    'season_id', v_season.id::text,
    'ticker_id', p_ticker_id::text,
    'side', p_side,
    'amount', p_amount::text,
    'gross_cash', v_eval.gross::text,
    'fee', v_eval.fee::text,
    'net_cash', v_eval.net::text,
    'coins', v_eval.coins::text,
    'min_cash', xtal_private.cfg('MIN_TRADE')::text,
    'max_cash', v_eval.max_cash::text,
    'pool_cash', v_pool.cash::text,
    'pool_coins', v_pool.coins::text,
    'quoted_at', now());
end $$;

-- ---------------------------------------------------------------------------
-- Read projections for players. Only usernames and percent returns of others.
-- ---------------------------------------------------------------------------
create function public.get_leaderboard(p_season_id bigint default null)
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
  else
    return query
      select s.rank, s.username, s.pct_return_bps::text, s.user_id = v_uid
        from xtal_private.season_standings(v_season.id) s;
  end if;
end $$;

create function public.get_snapshot()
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

-- Own trade receipts, newest first. Used to reconcile a trade whose response was lost.
create function public.get_my_trades(p_season_id bigint default null, p_limit integer default 50)
returns table (receipt_id text, ticker_id text, side text, gross_cash text, fee text,
               net_cash text, coins text, executed_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_season_id bigint := p_season_id;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if v_season_id is null then
    select id into v_season_id from public.seasons order by (status = 'open') desc, id desc limit 1;
  end if;
  return query
    select l.id::text, l.ticker_id::text, l.type,
           (case when l.type = 'buy' then -l.cash_delta else -l.pool_cash_delta end)::text,
           l.fee::text,
           (case when l.type = 'buy' then l.pool_cash_delta else l.cash_delta end)::text,
           abs(l.coin_delta)::text, l.created_at
      from public.ledger l
     where l.user_id = v_uid and l.season_id = v_season_id and l.type in ('buy', 'sell')
     order by l.id desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200);
end $$;

create function public.get_seasons()
returns table (id text, starts_at timestamptz, ends_at timestamptz, status text)
language sql stable security definer set search_path = '' as $$
  select s.id::text, s.starts_at, s.ends_at, s.status from public.seasons s
   where auth.uid() is not null order by s.id desc
$$;


-- =============================================================================
-- migration: 20261027030220_join.sql
-- =============================================================================

-- Invitation-only accounts.
--
-- Atomicity: Supabase Auth inserts into auth.users inside a database transaction; an
-- AFTER INSERT trigger on auth.users runs in that same transaction, and if it raises,
-- the user row is not created ("Database error saving new user"). This trigger
-- consumes the invite, creates the profile, the current-season wallet and the grant,
-- so user creation and invite redemption commit or roll back together.
--
-- The server join route calls auth.admin.createUser with
--   email = <username>@xtal.local, email_confirm = true,
--   user_metadata = { username, invite_code }.
-- Public sign-up is disabled in Auth settings; the trigger also rejects any insert
-- lacking a valid unused code, so direct sign-up cannot bypass invitations.

-- Normalize for the backstop filter: lowercase, common digit substitutions, strip non-letters.
create function xtal_private.normalize_name(p text) returns text
language sql immutable strict set search_path = '' as $$
  select regexp_replace(translate(lower(p), '013457@$', 'oieastas'), '[^a-z0-9]', '', 'g')
$$;

-- Backstop only: a pass does not mean a name is acceptable. Manual review still applies.
create function xtal_private.name_passes_filter(p text) returns boolean
language sql stable strict set search_path = '' as $$
  select not exists (
    select 1 from xtal_private.name_filter_terms f
     where (f.reserved_exact and xtal_private.normalize_name(p) = f.term)
        or (not f.reserved_exact and position(f.term in xtal_private.normalize_name(p)) > 0))
$$;

create function xtal_private.username_valid(p text) returns boolean
language sql stable set search_path = '' as $$
  select p is not null and p ~ '^[a-z0-9_]{3,20}$' and xtal_private.name_passes_filter(p)
$$;

-- Creates the season wallet and START_BALANCE grant if missing (idempotent per season).
create function xtal_private.grant_wallet(p_user_id uuid, p_season_id bigint) returns boolean
language plpgsql set search_path = '' as $$
declare v_start bigint := xtal_private.cfg('START_BALANCE'); v_rows integer;
begin
  insert into public.wallets (user_id, season_id, cash, start_cash)
    values (p_user_id, p_season_id, v_start, v_start)
    on conflict (user_id, season_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return false; end if;
  insert into public.ledger (season_id, user_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta)
    values (p_season_id, p_user_id, 'grant', v_start, 0, 0, 0, 0);
  return true;
end $$;

create function xtal_private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_username text := new.raw_user_meta_data ->> 'username';
  v_code text := upper(coalesce(new.raw_user_meta_data ->> 'invite_code', ''));
  v_season public.seasons%rowtype;
begin
  -- Same lock as trades: waits for an in-progress weekly reset to finish so the new
  -- player is granted exactly once, in whichever season is open after it.
  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());

  if not xtal_private.username_valid(v_username)
     or new.email is distinct from v_username || '@xtal.local'
     or v_code !~ '^[A-HJ-NP-Z2-9]{8}$' then
    raise exception 'JOIN_REJECTED' using errcode = 'XT403';
  end if;

  update public.invite_codes set used_by = new.id, used_at = now()
   where code = v_code and used_by is null;
  if not found then raise exception 'JOIN_REJECTED' using errcode = 'XT403'; end if;

  -- Unique violation on username also aborts the whole user creation.
  insert into public.profiles (user_id, username, display_name) values (new.id, v_username, v_username);

  select * into v_season from public.seasons where status = 'open' for share;
  if found then perform xtal_private.grant_wallet(new.id, v_season.id); end if;
  return new;
end $$;

create trigger xtal_on_auth_user_created after insert on auth.users
  for each row execute function xtal_private.on_auth_user_created();

-- Server-only pre-check and rate limiting. Called by the join route with an HMAC of the
-- client IP before any Auth call. Returns true if the attempt may proceed.
-- Records the attempt either way. Does NOT reveal whether the code is valid.
create function public.server_join_attempt(p_ip_hash text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_count bigint;
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then return false; end if;
  -- Serialize per IP so concurrent requests cannot all pass the count check.
  perform pg_advisory_xact_lock(hashtextextended('join:' || p_ip_hash, 0));
  delete from xtal_private.join_attempts
   where attempted_at < now() - interval '1 day';
  select count(*) into v_count from xtal_private.join_attempts
   where ip_hash = p_ip_hash
     and attempted_at > now() - make_interval(secs => xtal_private.cfg('JOIN_RATE_WINDOW_SECONDS'));
  insert into xtal_private.join_attempts (ip_hash) values (p_ip_hash);
  return v_count < xtal_private.cfg('JOIN_RATE_LIMIT');
end $$;


-- =============================================================================
-- migration: 20261027030302_seasons_invariants.sql
-- =============================================================================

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


-- =============================================================================
-- migration: 20261027030319_rls_grants.sql
-- =============================================================================

-- Row level security on every table, and least-privilege grants.
-- Players never write tables directly; all changes go through functions.

alter table public.config enable row level security;
alter table public.profiles enable row level security;
alter table public.invite_codes enable row level security;
alter table public.seasons enable row level security;
alter table public.tickers enable row level security;
alter table public.pools enable row level security;
alter table public.wallets enable row level security;
alter table public.holdings enable row level security;
alter table public.ledger enable row level security;
alter table public.leaderboard_history enable row level security;
alter table xtal_private.name_filter_terms enable row level security;
alter table xtal_private.admin_alerts enable row level security;
alter table xtal_private.join_attempts enable row level security;

-- Supabase grants broad default table privileges to API roles; remove them all first.
revoke all on all tables in schema public from anon, authenticated, service_role;
revoke all on all sequences in schema public from anon, authenticated, service_role;
revoke all on all tables in schema xtal_private from anon, authenticated, service_role;

-- Read-only access for signed-in players, narrowed by policies below.
grant select on public.config, public.seasons, public.tickers, public.pools,
                public.profiles, public.wallets, public.holdings, public.ledger,
                public.leaderboard_history
  to authenticated;

create policy config_read on public.config for select to authenticated using (true);
create policy seasons_read on public.seasons for select to authenticated using (true);
create policy tickers_read on public.tickers for select to authenticated
  using (approved and season_id is not null);
create policy pools_read on public.pools for select to authenticated
  using (exists (select 1 from public.tickers t where t.id = ticker_id and t.approved));
create policy profiles_read_own on public.profiles for select to authenticated
  using (user_id = (select auth.uid()));
create policy wallets_read_own on public.wallets for select to authenticated
  using (user_id = (select auth.uid()));
create policy holdings_read_own on public.holdings for select to authenticated
  using (user_id = (select auth.uid()));
create policy ledger_read_own on public.ledger for select to authenticated
  using (user_id = (select auth.uid()));
create policy leaderboard_history_read_own on public.leaderboard_history for select to authenticated
  using (user_id = (select auth.uid()));
-- invite_codes and xtal_private tables: no policies => no API access.

-- Ledger immutability also at the privilege level, for every role that can reach it.
revoke update, delete, truncate on public.ledger from public;

-- Functions: revoke the default PUBLIC/API execute grants, then grant precisely.
revoke execute on all functions in schema public from public, anon, authenticated, service_role;
revoke execute on all functions in schema xtal_private from public, anon, authenticated, service_role;

grant execute on function public.execute_trade(bigint, text, bigint) to authenticated;
grant execute on function public.quote_trade(bigint, text, bigint) to authenticated;
grant execute on function public.get_snapshot() to authenticated;
grant execute on function public.get_leaderboard(bigint) to authenticated;
grant execute on function public.get_my_trades(bigint, integer) to authenticated;
grant execute on function public.get_seasons() to authenticated;

grant execute on function public.server_join_attempt(text) to service_role;
grant execute on function public.server_weekly_reset() to service_role;
grant execute on function public.server_invariant_check() to service_role;

-- Future objects created by migrations must not silently become API-executable.
alter default privileges in schema public revoke execute on functions from public, anon, authenticated, service_role;
alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;


-- =============================================================================
-- migration: 20261027035930_snapshot_season_change.sql
-- =============================================================================

-- Snapshot tickers gain change since season start (read-only, derived from existing pool data;
-- no new stored state). change_bps = floor((pool_cash/pool_coins) / (seed_cash/seed_coins) - 1) in bps.
-- CREATE OR REPLACE keeps the existing grants (authenticated only).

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

-- =============================================================================
-- migration: 20261027051932_profile.sql
-- =============================================================================

-- Own profile for the signed-in player: username, current-season standing, own past results.
-- Read-only. Reuses season_standings (live) and leaderboard_history (final standings written by
-- the weekly reset); no new formula and no new stored state. Never returns other players' rows,
-- money, holdings or the internal auth email. A missing profile is an error, never created here.

create function public.get_profile()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_season public.seasons%rowtype;
  v_rank bigint;
  v_pct bigint;
  v_players bigint;
  v_status text;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  select * into v_profile from public.profiles where user_id = v_uid;
  if not found then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;

  -- Current season = the open season row, with the same derived status as get_snapshot.
  select * into v_season from public.seasons where status = 'open';
  if found then
    v_status := case
      when now() >= v_season.ends_at then 'closed'
      when now() < v_season.starts_at then 'pending'
      when xtal_private.cfg('TRADING_HALTED') <> 0 then 'halted'
      else 'open' end;
    select count(*) into v_players from xtal_private.season_standings(v_season.id);
    select s.rank, s.pct_return_bps into v_rank, v_pct
      from xtal_private.season_standings(v_season.id) s where s.user_id = v_uid;
  end if;

  return jsonb_build_object(
    'username', v_profile.username,
    'current', jsonb_build_object(
      'season', case when v_season.id is null then null else jsonb_build_object(
        'id', v_season.id::text, 'starts_at', v_season.starts_at, 'ends_at', v_season.ends_at,
        'status', v_status) end,
      'ranked', v_rank is not null,
      'rank', v_rank::text,
      'pct_return_bps', v_pct::text,
      'players', coalesce(v_players, 0)::text),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object(
               'season_id', s.id::text, 'starts_at', s.starts_at, 'ends_at', s.ends_at,
               'rank', lh.rank::text, 'pct_return_bps', lh.pct_return_bps::text,
               'players', (select count(*) from public.leaderboard_history o
                            where o.season_id = s.id)::text)
             order by s.id desc)
        from public.leaderboard_history lh
        join public.seasons s on s.id = lh.season_id
       where lh.user_id = v_uid and s.status = 'closed'), '[]'::jsonb));
end $$;

revoke execute on function public.get_profile() from public, anon, authenticated, service_role;
grant execute on function public.get_profile() to authenticated;
