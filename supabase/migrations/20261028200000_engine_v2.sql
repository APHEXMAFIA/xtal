-- Market engine v2 (docs/ENGINE_SPEC.md). Replaces the per-minute rotation job.
--
-- While anyone is looking (an authenticated get_market or trade arrives), the market advances in
-- 30-second steps tied to the wall clock. In a step each live ticker may jump; the cash for a jump comes
-- from the other pools in proportion to their cash, so total pool cash never changes and coins are never
-- touched. After more than 5 minutes with nobody looking, the next call applies ONE bounded catch-up
-- (at most 3% per ticker) instead of replaying the gap. There is no engine cron job.
--
-- Money record: engine moves are rows in the existing ledger (types 'engine' and 'engine_catchup',
-- spec section 3 allows this), so the existing pool-vs-ledger invariant keeps covering pool cash.
-- Randomness: HMAC-SHA256 of (season, step, ticker, purpose) with a per-season secret: deterministic
-- (retries are no-ops), unpredictable to players, and fixable in tests.
--
-- Lock order everywhere: season advisory lock -> engine advisory lock -> pools (ascending ticker_id) ->
-- market_state. (The spec lists market_state before pools; here trades already lock pool -> market_state
-- through the price-tick trigger, so the engine follows that order.) The weekly reset takes the season
-- lock exclusively and then the engine lock, so trades, reads and the reset never wait in opposite orders.

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- 1. Config (one row, admin-only)
-- ---------------------------------------------------------------------------
-- tiers: [[weight, min_bps, max_bps], ...]; weights > 0, 0 <= min < max <= max_jump_bps.
create function xtal_private.engine_tiers_valid(p_tiers jsonb, p_max_jump integer)
returns boolean
language plpgsql immutable set search_path = '' as $$
declare v_t jsonb;
begin
  if jsonb_typeof(p_tiers) <> 'array' or jsonb_array_length(p_tiers) = 0 then return false; end if;
  for v_t in select * from jsonb_array_elements(p_tiers) loop
    if jsonb_typeof(v_t) <> 'array' or jsonb_array_length(v_t) <> 3
       or jsonb_typeof(v_t -> 0) <> 'number' or jsonb_typeof(v_t -> 1) <> 'number' or jsonb_typeof(v_t -> 2) <> 'number'
       or (v_t ->> 0)::numeric <= 0 or (v_t ->> 1)::numeric < 0
       or (v_t ->> 1)::numeric >= (v_t ->> 2)::numeric or (v_t ->> 2)::numeric > p_max_jump then
      return false;
    end if;
  end loop;
  return true;
end $$;

create table xtal_private.engine_config (
  id boolean primary key default true check (id),
  engine_enabled boolean not null default true,
  step_seconds integer not null default 30 check (step_seconds between 5 and 3600),
  p_jump_bps integer not null default 2500 check (p_jump_bps between 0 and 5000),
  tiers jsonb not null default '[[60,15,40],[28,40,100],[10,100,200],[2,200,350]]',
  p_bias_bps integer not null default 5500 check (p_bias_bps between 5000 and 6000),
  edge_pull numeric not null default 0.35 check (edge_pull between 0 and 1),
  ah_start_hour integer not null default 22 check (ah_start_hour between 0 and 23),
  ah_end_hour integer not null default 7 check (ah_end_hour between 0 and 23),
  ah_every_steps integer not null default 4 check (ah_every_steps >= 1),
  ah_p_jump_bps integer not null default 1250 check (ah_p_jump_bps between 0 and 5000),
  ah_tiers jsonb not null default '[[75,10,40],[25,40,120]]',
  ah_p_bias_bps integer not null default 5000 check (ah_p_bias_bps between 5000 and 6000),
  quiet_gap_steps integer not null default 10 check (quiet_gap_steps >= 1),
  quiet_sigma_bps integer not null default 70 check (quiet_sigma_bps between 0 and 500),
  quiet_cap_bps integer not null default 300 check (quiet_cap_bps between 0 and 500),
  quiet_revert numeric not null default 0.5 check (quiet_revert between 0 and 1),
  max_jump_bps integer not null default 400 check (max_jump_bps between 1 and 400),
  band_bps integer not null default 3000 check (band_bps between 0 and 4000),
  max_replay_steps integer not null default 10 check (max_replay_steps >= 1),
  updated_at timestamptz not null default now(),
  constraint engine_tiers_ok check (xtal_private.engine_tiers_valid(tiers, max_jump_bps)),
  constraint engine_ah_tiers_ok check (xtal_private.engine_tiers_valid(ah_tiers, max_jump_bps)),
  constraint engine_replay_is_gap check (max_replay_steps = quiet_gap_steps)
);
insert into xtal_private.engine_config (id) values (true);

-- ---------------------------------------------------------------------------
-- 2. Schema: pools, market_state, secrets, errors, ledger, ticks
-- ---------------------------------------------------------------------------
alter table public.pools
  add column rot_net bigint not null default 0,
  add column rot_limit bigint,
  add column ema_fast double precision,
  add column ema_slow double precision,
  add column ema_at timestamptz;

-- Existing seasons: carry the rotation history over (rot_net = net rotation cash per pool, which the
-- ledger's 'rotation' rows already record), and start the trend at the current price.
update public.pools p set rot_net = r.rot_net from xtal_private.pool_rotation r where r.ticker_id = p.ticker_id;
update public.pools p
   set rot_limit = div(p.seed_cash::numeric * (select band_bps from xtal_private.engine_config), 10000)::bigint,
       ema_fast = p.cash::double precision / p.coins, ema_slow = p.cash::double precision / p.coins, ema_at = now();
alter table public.pools
  alter column rot_limit set not null,
  add constraint pools_rot_band check (rot_limit >= 0 and rot_net between -rot_limit and rot_limit),
  add constraint pools_cash_cap check (cash < 1000000000000);

alter table xtal_private.market_state
  add column season_id bigint,
  add column last_step_no bigint not null default 0,
  add column last_step_at timestamptz,
  add column last_catchup jsonb;
update xtal_private.market_state
   set season_id = (select id from public.seasons where status = 'open'),
       last_step_no = floor(extract(epoch from now()) / 30)::bigint, last_step_at = now();

create table xtal_private.engine_secret (
  season_id bigint primary key references public.seasons (id),
  secret bytea not null check (octet_length(secret) = 32),
  created_at timestamptz not null default now()
);
insert into xtal_private.engine_secret (season_id, secret)
  select id, extensions.gen_random_bytes(32) from public.seasons where status = 'open';

create table xtal_private.engine_errors (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  where_ text not null,
  message text not null
);

alter table xtal_private.engine_config enable row level security;
alter table xtal_private.engine_secret enable row level security;
alter table xtal_private.engine_errors enable row level security;
revoke all on all tables in schema xtal_private from anon, authenticated, service_role;

-- Ledger: engine rows move pool cash only (user, coins and fee untouched), keyed by step.
alter table public.ledger
  add column step_no bigint,
  add column jump_idx smallint;
alter table public.ledger drop constraint ledger_type_check;
alter table public.ledger add constraint ledger_type_check
  check (type in ('grant', 'seed', 'buy', 'sell', 'rotation', 'engine', 'engine_catchup'));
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
  else user_id is null and ticker_id is not null and cash_delta = 0 and coin_delta = 0 and fee = 0
       and pool_cash_delta <> 0 and pool_coin_delta = 0 and step_no is not null and jump_idx is not null
end);
create unique index ledger_engine_move on public.ledger (season_id, step_no, jump_idx, ticker_id)
  where type in ('engine', 'engine_catchup');
create index ledger_engine_ticker on public.ledger (ticker_id) where type in ('rotation', 'engine', 'engine_catchup');

alter table xtal_private.price_ticks drop constraint price_ticks_source_check;
alter table xtal_private.price_ticks add constraint price_ticks_source_check
  check (source in ('seed', 'trade', 'rotation', 'engine', 'catchup'));

-- The old rotation is retired: its net cash now lives in pools.rot_net, its history stays in the ledger.
drop function xtal_private.rotation_tick(double precision);
drop function xtal_private.rotation_lock_key();
drop table xtal_private.pool_rotation;
delete from public.config where key in ('ROTATION_TICK_BPS', 'ROTATION_BAND_BPS', 'ROTATION_ENABLED');

-- ---------------------------------------------------------------------------
-- 3. Primitives
-- ---------------------------------------------------------------------------
create function xtal_private.engine_lock_key() returns bigint
language sql immutable set search_path = '' as $$ select 7305421003::bigint $$;
create function xtal_private.leaderboard_lock_key() returns bigint
language sql immutable set search_path = '' as $$ select 7305421004::bigint $$;

-- Uniform draw in [0, 1): first 48 bits of HMAC-SHA256(secret, "season:step:ticker:purpose").
create function xtal_private.rand_u(p_secret bytea, p_season bigint, p_step bigint, p_ticker bigint, p_purpose text)
returns double precision
language plpgsql immutable strict set search_path = '' as $$
declare h bytea := extensions.hmac(convert_to(p_season || ':' || p_step || ':' || p_ticker || ':' || p_purpose, 'UTF8'),
                                   p_secret, 'sha256');
begin
  return ((get_byte(h, 0)::bigint << 40) | (get_byte(h, 1)::bigint << 32) | (get_byte(h, 2)::bigint << 24)
        | (get_byte(h, 3)::bigint << 16) | (get_byte(h, 4)::bigint << 8) | get_byte(h, 5)::bigint)::double precision
         / 281474976710656.0;
end $$;

-- After-hours if the step's local Los Angeles hour is in [start, end) wrapping midnight (tz database: DST-safe).
create function xtal_private.engine_after_hours(p_step bigint, p_step_seconds integer, p_start integer, p_end integer)
returns boolean
language sql stable set search_path = '' as $$
  select case when p_start > p_end then h >= p_start or h < p_end else h >= p_start and h < p_end end
    from (select extract(hour from to_timestamp(p_step * p_step_seconds) at time zone 'America/Los_Angeles')::integer h) x
$$;

-- Bounded error log: at most one row per 60 seconds, last 500 kept. Never raises.
create function xtal_private.engine_log_error(p_where text, p_message text)
returns void
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from xtal_private.engine_errors where at > now() - interval '60 seconds') then
    insert into xtal_private.engine_errors (where_, message) values (p_where, left(p_message, 1000));
    delete from xtal_private.engine_errors where id <= (select max(id) - 500 from xtal_private.engine_errors);
  end if;
exception when others then null;
end $$;

-- Trend state: time-weighted EMAs of price (half-lives 2 h and 6 h). Not money.
create function xtal_private.engine_touch_ema(p_ticker_id bigint)
returns void
language plpgsql set search_path = '' as $$
begin
  update public.pools p
     set ema_fast = case when p.ema_fast is null then x.price
                         else p.ema_fast + (1 - power(2, -x.dt / 7200.0)) * (x.price - p.ema_fast) end,
         ema_slow = case when p.ema_slow is null then x.price
                         else p.ema_slow + (1 - power(2, -x.dt / 21600.0)) * (x.price - p.ema_slow) end,
         ema_at = now()
    from (select p2.cash::double precision / p2.coins as price,
                 greatest(0, extract(epoch from now() - coalesce(p2.ema_at, now())))::double precision as dt
            from public.pools p2 where p2.ticker_id = p_ticker_id) x
   where p.ticker_id = p_ticker_id;
end $$;

-- Applies one zero-sum set of pool cash deltas: pools, rot_net, EMAs, ledger rows, price ticks.
create function xtal_private.engine_apply(p_season bigint, p_step bigint, p_jump_idx smallint, p_kind text,
                                          p_tickers bigint[], p_deltas bigint[])
returns void
language plpgsql set search_path = '' as $$
declare i integer;
begin
  if (select sum(d) from unnest(p_deltas) d) <> 0 then raise exception 'ENGINE_NOT_ZERO_SUM'; end if;
  perform set_config('xtal.pool_change_source', case p_kind when 'engine' then 'engine' else 'catchup' end, true);
  for i in 1 .. array_length(p_tickers, 1) loop
    continue when p_deltas[i] = 0;
    update public.pools set cash = cash + p_deltas[i], rot_net = rot_net + p_deltas[i], updated_at = now()
     where ticker_id = p_tickers[i];
    perform xtal_private.engine_touch_ema(p_tickers[i]);
    insert into public.ledger (season_id, ticker_id, type, cash_delta, coin_delta, fee,
                               pool_cash_delta, pool_coin_delta, step_no, jump_idx)
      values (p_season, p_tickers[i], p_kind, 0, 0, 0, p_deltas[i], 0, p_step, p_jump_idx);
  end loop;
  perform set_config('xtal.pool_change_source', '', true);
end $$;

-- ---------------------------------------------------------------------------
-- 4. One step (spec 6.2). Caller holds the engine lock and has locked the live pools.
-- ---------------------------------------------------------------------------
create function xtal_private.engine_step(p_season bigint, p_step bigint, p_after_hours boolean,
                                         p_secret bytea, p_live bigint[])
returns integer
language plpgsql set search_path = '' as $$
declare
  c xtal_private.engine_config%rowtype;
  k bigint; x bigint; i integer; n integer := array_length(p_live, 1);
  v_tiers jsonb; v_total numeric; v_u double precision; v_t jsonb;
  g integer; lo integer; hi integer;
  pk public.pools%rowtype; v_trend integer; v_pup double precision; v_edge double precision; v_up boolean;
  d bigint; s numeric; left_ bigint; q bigint; sgn integer;
  v_tickers bigint[]; v_deltas bigint[]; ok boolean;
  v_jump smallint := 0; v_before numeric; v_after numeric;
begin
  select * into c from xtal_private.engine_config;
  if n is null or n < 2 then return 0; end if;
  v_tiers := case when p_after_hours then c.ah_tiers else c.tiers end;
  select sum(cash) into v_before from public.pools where ticker_id = any (p_live);

  foreach k in array p_live loop
    -- 1. fire?
    if xtal_private.rand_u(p_secret, p_season, p_step, k, 'fire') * 10000
       >= (case when p_after_hours then c.ah_p_jump_bps else c.p_jump_bps end) then continue; end if;
    -- 2. size: tier by weight, then uniform in [lo, hi)
    select sum((t ->> 0)::numeric) into v_total from jsonb_array_elements(v_tiers) t;
    v_u := xtal_private.rand_u(p_secret, p_season, p_step, k, 'tier') * v_total;
    v_t := v_tiers -> -1;
    for v_t in select t from jsonb_array_elements(v_tiers) t loop
      exit when v_u < (v_t ->> 0)::numeric;
      v_u := v_u - (v_t ->> 0)::numeric;
    end loop;
    lo := (v_t ->> 1)::integer; hi := (v_t ->> 2)::integer;
    g := least(lo + floor(xtal_private.rand_u(p_secret, p_season, p_step, k, 'size') * (hi - lo))::integer, c.max_jump_bps);
    -- 3. direction: follow the 2 h vs 6 h trend with p_bias, pulled toward the band centre near the edges
    select * into pk from public.pools where ticker_id = k;
    v_trend := case when pk.ema_fast > pk.ema_slow then 1 else -1 end;
    v_pup := (case when p_after_hours then c.ah_p_bias_bps else c.p_bias_bps end) / 10000.0;
    if v_trend < 0 then v_pup := 1 - v_pup; end if;
    v_edge := case when pk.rot_limit > 0 then greatest(-1, least(1, pk.rot_net::double precision / pk.rot_limit)) else 0 end;
    v_pup := greatest(0.05, least(0.95, v_pup - c.edge_pull * power(v_edge, 3)));
    v_up := xtal_private.rand_u(p_secret, p_season, p_step, k, 'dir') < v_pup;
    -- 4. amount
    d := (pk.cash * g) / 10000;
    continue when d <= 0;
    -- 5. funding: donors pay in proportion to their cash, the last donor takes the remainder
    select sum(cash) into s from public.pools where ticker_id = any (p_live) and ticker_id <> k;
    sgn := case when v_up then 1 else -1 end;
    v_tickers := array[k]; v_deltas := array[sgn * d]; left_ := d;
    i := 0;
    foreach x in array p_live loop
      continue when x = k;
      i := i + 1;
      if i = n - 1 then q := left_;
      else q := floor(d::numeric * (select cash from public.pools where ticker_id = x) / s)::bigint;
      end if;
      left_ := left_ - q;
      v_tickers := v_tickers || x; v_deltas := v_deltas || (-sgn * q);
    end loop;
    -- 6. band and cash checks on every pool touched; a failing jump is skipped
    select bool_and(p.rot_net + dd.delta between -p.rot_limit and p.rot_limit
                    and p.cash + dd.delta > 0 and p.cash + dd.delta < 1000000000000)
      into ok
      from unnest(v_tickers, v_deltas) dd(ticker_id, delta) join public.pools p on p.ticker_id = dd.ticker_id;
    continue when not ok;
    -- 7. apply
    perform xtal_private.engine_apply(p_season, p_step, v_jump, 'engine', v_tickers, v_deltas);
    v_jump := v_jump + 1;
  end loop;

  select sum(cash) into v_after from public.pools where ticker_id = any (p_live);
  if v_after <> v_before or coalesce((select sum(pool_cash_delta) from public.ledger
       where season_id = p_season and step_no = p_step and type = 'engine'), 0) <> 0 then
    raise exception 'ENGINE_CONSERVATION: step %', p_step;
  end if;
  return v_jump;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Catch-up after a quiet period (spec 6.3), applied once
-- ---------------------------------------------------------------------------
create function xtal_private.engine_catchup(p_season bigint, p_step bigint, p_gap bigint, p_secret bytea, p_live bigint[])
returns integer
language plpgsql set search_path = '' as $$
declare
  c xtal_private.engine_config%rowtype;
  n integer := array_length(p_live, 1); i integer; k bigint;
  v_hours double precision; v_sd double precision; v_cap double precision;
  v_cash double precision[] := '{}'; v_rot double precision[] := '{}'; v_lim double precision[] := '{}';
  v_d double precision[] := '{}'; v_z double precision; v_edge double precision; v_g double precision;
  v_sumd double precision := 0; v_sumc double precision := 0; v_f double precision := 1; v_nb double precision;
  v_di bigint[] := '{}'; v_res bigint; v_big integer; p public.pools%rowtype; ok boolean;
  v_moves jsonb := '[]'::jsonb;
begin
  select * into c from xtal_private.engine_config;
  if n is null or n < 2 then return 0; end if;
  v_hours := least(p_gap * c.step_seconds / 3600.0, 168);
  v_sd := c.quiet_sigma_bps / 10000.0 * sqrt(v_hours);
  v_cap := c.quiet_cap_bps / 10000.0;
  for i in 1 .. n loop
    k := p_live[i];
    select * into p from public.pools where ticker_id = k;
    v_cash := v_cash || p.cash::double precision; v_rot := v_rot || p.rot_net::double precision;
    v_lim := v_lim || p.rot_limit::double precision;
    v_z := sqrt(-2 * ln(greatest(xtal_private.rand_u(p_secret, p_season, p_step, k, 'z1'), 1e-12)))
           * cos(2 * pi() * xtal_private.rand_u(p_secret, p_season, p_step, k, 'z2'));
    v_edge := case when p.rot_limit > 0 then greatest(-1, least(1, p.rot_net::double precision / p.rot_limit)) else 0 end;
    v_g := greatest(-v_cap, least(v_cap, v_sd * v_z - c.quiet_revert * v_cap * v_edge));
    v_d := v_d || (v_g * p.cash);
    v_sumd := v_sumd + v_g * p.cash; v_sumc := v_sumc + p.cash;
  end loop;
  -- zero-sum, then one common scale factor so every move stays within the cap and the band
  for i in 1 .. n loop
    v_d[i] := v_d[i] - v_cash[i] * v_sumd / v_sumc;
    if abs(v_d[i]) > v_cap * v_cash[i] then v_f := least(v_f, v_cap * v_cash[i] / abs(v_d[i])); end if;
    v_nb := v_rot[i] + v_d[i];
    if v_nb > v_lim[i] then v_f := least(v_f, greatest(0, (v_lim[i] - v_rot[i]) / v_d[i])); end if;
    if v_nb < -v_lim[i] then v_f := least(v_f, greatest(0, (-v_lim[i] - v_rot[i]) / v_d[i])); end if;
  end loop;
  for i in 1 .. n loop v_di := v_di || trunc(v_d[i] * v_f)::bigint; end loop;
  -- Exact zero sum: the integer residual (a few hundredths of XT) goes to the largest pool that can take it
  -- without passing its cap, its band, zero or the cash ceiling. If none can, the catch-up is skipped.
  select sum(x) into v_res from unnest(v_di) x;
  if v_res <> 0 then
    select dd.i into v_big
      from unnest(p_live, v_di) with ordinality dd(ticker_id, delta, i)
      join public.pools pp on pp.ticker_id = dd.ticker_id
     where abs(dd.delta - v_res) <= floor(pp.cash * v_cap)
       and pp.rot_net + dd.delta - v_res between -pp.rot_limit and pp.rot_limit
       and pp.cash + dd.delta - v_res > 0 and pp.cash + dd.delta - v_res < 1000000000000
     order by pp.cash desc, pp.ticker_id limit 1;
    if not found then return 0; end if;
    v_di[v_big] := v_di[v_big] - v_res;
  end if;
  select bool_and(pp.rot_net + dd.delta between -pp.rot_limit and pp.rot_limit and pp.cash + dd.delta > 0
                  and pp.cash + dd.delta < 1000000000000 and abs(dd.delta) <= floor(pp.cash * v_cap))
    into ok from unnest(p_live, v_di) dd(ticker_id, delta) join public.pools pp on pp.ticker_id = dd.ticker_id;
  if not ok or (select bool_and(x = 0) from unnest(v_di) x) then return 0; end if;
  for i in 1 .. n loop
    v_moves := v_moves || jsonb_build_object('ticker_id', p_live[i]::text,
                                             'bps', round(v_di[i] * 10000.0 / v_cash[i])::integer);
  end loop;
  perform xtal_private.engine_apply(p_season, p_step, 0::smallint, 'engine_catchup', p_live, v_di);
  update xtal_private.market_state set last_catchup = jsonb_build_object(
    'step_no', p_step::text, 'gap_minutes', round(p_gap * c.step_seconds / 60.0)::integer,
    'version', version::text, 'at', now(), 'moves', v_moves);
  return 1;
end $$;

-- ---------------------------------------------------------------------------
-- 6. advance_market (spec 6.1). Returns the number of steps/catch-ups that moved cash.
-- ---------------------------------------------------------------------------
create function xtal_private.advance_market(p_wait boolean)
returns integer
language plpgsql set search_path = '' as $$
declare
  c xtal_private.engine_config%rowtype;
  v_cur bigint; v_last bigint; v_season public.seasons%rowtype; v_secret bytea; v_live bigint[];
  v_gap bigint; s bigint; v_moved integer := 0; v_ah boolean;
begin
  select * into c from xtal_private.engine_config;
  v_cur := floor(extract(epoch from now()) / c.step_seconds)::bigint;
  -- fast path, no lock (also covers a clock that went backwards)
  select last_step_no into v_last from xtal_private.market_state;
  if v_cur <= v_last then return 0; end if;

  if p_wait then
    perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());
    perform pg_advisory_xact_lock(xtal_private.engine_lock_key());
  else
    if not pg_try_advisory_xact_lock_shared(xtal_private.season_lock_key()) then return 0; end if;
    if not pg_try_advisory_xact_lock(xtal_private.engine_lock_key()) then return 0; end if;
  end if;
  -- Pools before market_state: a trade locks its pool and then market_state (price-tick trigger), so the
  -- engine takes them in the same order and the two can never wait on each other.
  select * into v_season from public.seasons where status = 'open';
  select array_agg(p.ticker_id order by p.ticker_id) into v_live
    from public.pools p join public.tickers t on t.id = p.ticker_id
   where p.season_id = v_season.id and t.approved;
  perform 1 from public.pools where ticker_id = any (v_live) order by ticker_id for update;
  select last_step_no into v_last from xtal_private.market_state for update;
  if v_cur <= v_last then return 0; end if;

  if not c.engine_enabled or v_season.id is null or now() < v_season.starts_at or now() >= v_season.ends_at
     or xtal_private.cfg('TRADING_HALTED') <> 0 then
    -- move the baseline so re-enabling never replays a backlog
    update xtal_private.market_state set last_step_no = v_cur, last_step_at = now();
    return 0;
  end if;

  select secret into v_secret from xtal_private.engine_secret where season_id = v_season.id;
  if v_secret is null then raise exception 'ENGINE_NO_SECRET: season %', v_season.id; end if;

  v_gap := v_cur - v_last;
  if v_gap > c.quiet_gap_steps then
    v_moved := xtal_private.engine_catchup(v_season.id, v_cur, v_gap, v_secret, v_live);
  else
    for s in v_last + 1 .. v_cur loop
      v_ah := xtal_private.engine_after_hours(s, c.step_seconds, c.ah_start_hour, c.ah_end_hour);
      continue when v_ah and s % c.ah_every_steps <> 0;
      if xtal_private.engine_step(v_season.id, s, v_ah, v_secret, v_live) > 0 then v_moved := v_moved + 1; end if;
    end loop;
  end if;
  update xtal_private.market_state set last_step_no = v_cur, last_step_at = now(), season_id = v_season.id;
  return v_moved;
end $$;

-- What the client sees: active / after_hours while steps are happening, quiet after 5 minutes of nothing.
create function xtal_private.engine_regime()
returns text
language sql stable set search_path = '' as $$
  select case when ms.last_step_at is null or ms.last_step_at < now() - interval '5 minutes' then 'quiet'
              when xtal_private.engine_after_hours(ms.last_step_no, c.step_seconds, c.ah_start_hour, c.ah_end_hour)
                then 'after_hours'
              else 'active' end
    from xtal_private.market_state ms, xtal_private.engine_config c
$$;

-- ---------------------------------------------------------------------------
-- 7. get_market (spec 6.4): advances first, in a protected block; reads always work
-- ---------------------------------------------------------------------------
create or replace function public.get_market(p_since bigint default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_version bigint;
  v_season record;
  v_ticks jsonb;
  v_count integer;
  v_catchup jsonb;
begin
  perform xtal_private.require_player();
  begin
    perform xtal_private.advance_market(false);
  exception when others then
    perform xtal_private.engine_log_error('get_market', sqlerrm);
  end;
  select version, last_catchup into v_version, v_catchup from xtal_private.market_state;
  select * into v_season from xtal_private.market_season();
  if p_since is not null and p_since >= v_version then
    return jsonb_build_object('version', v_version::text, 'changed', false, 'server_time', now(),
      'regime', xtal_private.engine_regime(),
      'season', case when v_season.id is null then null else
        jsonb_build_object('id', v_season.id::text, 'status', v_season.status) end);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('version', x.version::text, 'ticker_id', x.ticker_id::text,
                                               'cash', x.cash::text, 'coins', x.coins::text,
                                               'at', x.created_at,
                                               'catchup', x.source = 'catchup') order by x.version), '[]'::jsonb),
         count(*)
    into v_ticks, v_count
    from (select pt.* from xtal_private.price_ticks pt
           where p_since is not null and pt.version > p_since and pt.season_id = v_season.id
           order by pt.version limit 501) x;
  return jsonb_build_object(
    'version', v_version::text, 'changed', true, 'server_time', now(),
    'regime', xtal_private.engine_regime(),
    'season', case when v_season.id is null then null else
      jsonb_build_object('id', v_season.id::text, 'status', v_season.status) end,
    'pools', coalesce((
      select jsonb_agg(jsonb_build_object('ticker_id', p.ticker_id::text, 'cash', p.cash::text,
                                          'coins', p.coins::text) order by p.ticker_id)
        from public.pools p join public.tickers t on t.id = p.ticker_id
       where p.season_id = v_season.id and t.approved), '[]'::jsonb),
    'ticks', case when v_count > 500 then '[]'::jsonb else v_ticks end,
    'ticks_truncated', v_count > 500,
    'catchup', case when v_catchup is not null and p_since is not null
                     and (v_catchup ->> 'version')::bigint > p_since then v_catchup end);
end $$;

-- ---------------------------------------------------------------------------
-- 8. Trades (spec 6.5): advance first (waiting), then trade; EMAs follow trades too
-- ---------------------------------------------------------------------------
create or replace function public.execute_trade(p_ticker_id bigint, p_side text, p_amount bigint,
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

  -- Bring the market up to date before trading, so nobody trades against a stale price. If the engine
  -- fails, the trade still runs at the current pool state (the moves simply did not happen).
  begin
    perform xtal_private.advance_market(true);
  exception when others then
    perform xtal_private.engine_log_error('execute_trade', sqlerrm);
  end;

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
  perform xtal_private.engine_touch_ema(p_ticker_id);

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
-- 9. Leaderboard: lazy refresh (spec 6.6) replaces the per-minute cron
-- ---------------------------------------------------------------------------
-- Called from API requests now, where PostgREST's safe-update guard rejects a DELETE without WHERE.
create or replace function xtal_private.refresh_leaderboard()
returns jsonb
language plpgsql set search_path = '' as $$
declare v_season_id bigint; v_rows integer;
begin
  select id into v_season_id from public.seasons where status = 'open';
  delete from xtal_private.leaderboard_cache where true;
  if v_season_id is null then return jsonb_build_object('action', 'none', 'reason', 'NO_OPEN_SEASON'); end if;
  insert into xtal_private.leaderboard_cache (season_id, user_id, rank, pct_return_bps, refreshed_at)
    select v_season_id, s.user_id, s.rank, s.pct_return_bps, now()
      from xtal_private.season_standings(v_season_id) s;
  get diagnostics v_rows = row_count;
  return jsonb_build_object('action', 'refreshed', 'season_id', v_season_id::text, 'rows', v_rows);
end $$;

create or replace function public.get_leaderboard(p_season_id bigint default null)
returns table (rank bigint, username text, pct_return_bps text, is_you boolean)
language plpgsql volatile security definer set search_path = '' as $$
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
    return;
  end if;

  if coalesce((select max(lc.refreshed_at) from xtal_private.leaderboard_cache lc where lc.season_id = v_season.id),
              '-infinity'::timestamptz) < now() - interval '60 seconds'
     and pg_try_advisory_xact_lock(xtal_private.leaderboard_lock_key()) then
    perform xtal_private.refresh_leaderboard();
  end if;
  return query
    select lc.rank, pr.username, lc.pct_return_bps::text, lc.user_id = v_uid
      from xtal_private.leaderboard_cache lc join public.profiles pr on pr.user_id = lc.user_id
     where lc.season_id = v_season.id
     order by lc.rank, pr.username;
end $$;

-- ---------------------------------------------------------------------------
-- 10. Seasons: new pools start inside the band with a fresh trend, a new secret, a fresh step baseline
-- ---------------------------------------------------------------------------
create or replace function xtal_private.open_season(p_starts_at timestamptz, p_ends_at timestamptz)
returns bigint
language plpgsql set search_path = '' as $$
declare
  v_season_id bigint;
  v_seed_cash bigint := xtal_private.cfg('POOL_SEED_CASH');
  v_band integer := (select band_bps from xtal_private.engine_config);
  v_step integer := (select step_seconds from xtal_private.engine_config);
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
  insert into public.pools (ticker_id, season_id, cash, coins, seed_cash, seed_coins,
                            rot_net, rot_limit, ema_fast, ema_slow, ema_at)
    select t.id, v_season_id, v_seed_cash, c.coins, v_seed_cash, c.coins,
           0, div(v_seed_cash::numeric * v_band, 10000)::bigint,
           v_seed_cash::double precision / c.coins, v_seed_cash::double precision / c.coins, now()
      from public.tickers t
      cross join lateral (select div(v_seed_cash::numeric * 1000000, t.start_price)::bigint as coins) c
     where t.season_id = v_season_id;
  insert into public.ledger (season_id, ticker_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta)
    select v_season_id, p.ticker_id, 'seed', 0, 0, 0, p.seed_cash, p.seed_coins
      from public.pools p where p.season_id = v_season_id;

  insert into xtal_private.engine_secret (season_id, secret) values (v_season_id, extensions.gen_random_bytes(32));
  update xtal_private.market_state
     set season_id = v_season_id, last_step_no = floor(extract(epoch from now()) / v_step)::bigint,
         last_step_at = now(), last_catchup = null;

  perform xtal_private.grant_wallet(p.user_id, v_season_id) from public.profiles p;
  return v_season_id;
end $$;

create or replace function xtal_private.weekly_reset(p_now timestamptz default now())
returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_old public.seasons%rowtype;
  v_new_id bigint;
  v_ends timestamptz;
begin
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  perform pg_advisory_xact_lock(xtal_private.engine_lock_key());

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

-- ---------------------------------------------------------------------------
-- 11. Invariants (c) and (d), reconcile turns the engine off on any failure
-- ---------------------------------------------------------------------------
create or replace function xtal_private.check_invariants()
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
     where p.rot_net <> coalesce(l.cash, 0) or abs(p.rot_net) > p.rot_limit
  )
  select coalesce(jsonb_agg(v), '[]'::jsonb) from (
    select v from v_conservation union all select v from v_wallets union all select v from v_start
    union all select v from v_pools union all select v from v_seeds union all select v from v_holdings
    union all select v from v_coins union all select v from v_negative union all select v from v_single_open
    union all select v from v_engine_steps union all select v from v_rot_net
  ) all_v
$$;

create or replace function xtal_private.run_invariant_check()
returns jsonb
language plpgsql set search_path = '' as $$
declare v_violations jsonb;
begin
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  v_violations := xtal_private.check_invariants();
  if jsonb_array_length(v_violations) > 0 then
    update public.config set value = 1, updated_at = now() where key = 'TRADING_HALTED';
    update xtal_private.engine_config set engine_enabled = false, updated_at = now();
    insert into xtal_private.admin_alerts (kind, detail)
      values ('invariant_violation', jsonb_build_object('violations', v_violations));
  end if;
  return jsonb_build_object('ok', jsonb_array_length(v_violations) = 0,
                            'violation_count', jsonb_array_length(v_violations),
                            'trading_halted', xtal_private.cfg('TRADING_HALTED') <> 0,
                            'engine_enabled', (select engine_enabled from xtal_private.engine_config));
end $$;

-- ---------------------------------------------------------------------------
-- 12. Jobs: no rotation and no leaderboard cron any more (season clock, invariants, cleanup remain)
-- ---------------------------------------------------------------------------
create or replace function xtal_private.run_job(p_job text)
returns jsonb
language plpgsql set search_path = '' as $$
declare v_result jsonb; v_msg text; v_last_error_at timestamptz;
begin
  begin
    v_result := case p_job
      when 'season_clock' then xtal_private.season_clock()
      when 'invariants' then xtal_private.run_invariant_check()
      when 'cleanup' then xtal_private.cleanup_job_history()
    end;
    if v_result is null then raise exception 'unknown job %', p_job; end if;
  exception when others then
    get stacked diagnostics v_msg = message_text;
    select last_error_at into v_last_error_at from xtal_private.job_heartbeat where job = p_job;
    insert into xtal_private.job_heartbeat (job, last_error, last_error_at) values (p_job, v_msg, now())
      on conflict (job) do update set last_error = excluded.last_error, last_error_at = excluded.last_error_at;
    if v_last_error_at is null or v_last_error_at < now() - interval '1 hour' then
      insert into xtal_private.admin_alerts (kind, detail)
        values ('job_failed', jsonb_build_object('job', p_job, 'message', v_msg));
    end if;
    if p_job = 'season_clock' then
      update public.config set value = 1, updated_at = now() where key = 'TRADING_HALTED';
    end if;
    return jsonb_build_object('ok', false, 'job', p_job, 'error', v_msg);
  end;
  insert into xtal_private.job_heartbeat (job, last_ok_at, last_result) values (p_job, now(), v_result)
    on conflict (job) do update set last_ok_at = excluded.last_ok_at, last_result = excluded.last_result;
  return v_result;
end $$;

create or replace function xtal_private.admin_schedule_jobs(p_on boolean)
returns jsonb
language plpgsql set search_path = '' as $$
begin
  perform cron.unschedule(j.jobname) from cron.job j where j.jobname like 'xtal-%';
  if p_on then
    perform cron.schedule('xtal-season-clock', '1 * * * *',
      $c$set statement_timeout = '120s'; select xtal_private.run_job('season_clock')$c$);
    perform cron.schedule('xtal-invariants', '31 * * * *',
      $c$set statement_timeout = '120s'; select xtal_private.run_job('invariants')$c$);
    perform cron.schedule('xtal-cleanup', '15 4 * * *',
      $c$set statement_timeout = '120s'; select xtal_private.run_job('cleanup')$c$);
  end if;
  return jsonb_build_object('scheduled', (select coalesce(jsonb_agg(j.jobname order by j.jobname), '[]'::jsonb)
                                            from cron.job j where j.jobname like 'xtal-%'));
end $$;

create or replace function xtal_private.admin_status()
returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'trading_halted', xtal_private.cfg('TRADING_HALTED') <> 0,
    'engine_enabled', (select engine_enabled from xtal_private.engine_config),
    'engine_regime', xtal_private.engine_regime(),
    'engine_last_step_at', (select last_step_at from xtal_private.market_state),
    'engine_errors_last_hour', (select count(*) from xtal_private.engine_errors where at > now() - interval '1 hour'),
    'market_version', (select version::text from xtal_private.market_state),
    'scheduled', (select coalesce(jsonb_agg(j.jobname order by j.jobname), '[]'::jsonb)
                    from cron.job j where j.jobname like 'xtal-%'),
    'jobs', (select jsonb_agg(jsonb_build_object(
               'job', e.job, 'last_ok_at', h.last_ok_at, 'last_error', h.last_error,
               'last_error_at', h.last_error_at,
               'late', h.last_ok_at is null or h.last_ok_at < now() - e.allowed) order by e.job)
               from (values ('season_clock', interval '2 hours'), ('invariants', interval '2 hours'),
                            ('cleanup', interval '26 hours')) e(job, allowed)
               left join xtal_private.job_heartbeat h on h.job = e.job),
    'invariant_violations', xtal_private.check_invariants())
$$;

-- Admin: engine settings (validated by the table's CHECK constraints).
create function xtal_private.admin_engine_set(p_enabled boolean)
returns jsonb
language plpgsql set search_path = '' as $$
begin
  update xtal_private.engine_config set engine_enabled = p_enabled, updated_at = now();
  return (select to_jsonb(c) from xtal_private.engine_config c);
end $$;

-- ---------------------------------------------------------------------------
-- 13. Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.get_market(bigint) from public, anon, authenticated, service_role;
grant execute on function public.get_market(bigint) to authenticated;
revoke execute on function public.execute_trade(bigint, text, bigint, bigint) from public, anon, authenticated, service_role;
grant execute on function public.execute_trade(bigint, text, bigint, bigint) to authenticated;
revoke execute on function public.get_leaderboard(bigint) from public, anon, authenticated, service_role;
grant execute on function public.get_leaderboard(bigint) to authenticated;
revoke execute on all functions in schema xtal_private from public, anon, authenticated, service_role;
