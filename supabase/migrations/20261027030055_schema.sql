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
