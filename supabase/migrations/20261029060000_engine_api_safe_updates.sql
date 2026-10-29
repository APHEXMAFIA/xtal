-- PostgREST refuses an UPDATE or DELETE without a WHERE clause, even inside a function, and the engine's
-- bookkeeping updates the one-row market_state / engine_config tables. Over the API (the way players and the
-- app's server routes call these functions) every engine step, catch-up, weekly reset and money-check fallback
-- failed with "UPDATE requires a WHERE clause"; the engine's own try/except hid it, so trades kept working but
-- prices never moved. Direct database connections (tests, the admin CLI, pg_cron) don't have that guard, which
-- is why it wasn't seen before. Same fix as refresh_leaderboard (delete ... where true). Logic is unchanged.
-- Covered by backend/tests/engine-rest.test.ts, which calls everything through the real Data API.

create or replace function xtal_private.advance_market(p_wait boolean)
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
    update xtal_private.market_state set last_step_no = v_cur, last_step_at = now() where true;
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
  update xtal_private.market_state set last_step_no = v_cur, last_step_at = now(), season_id = v_season.id where true;
  return v_moved;
end $$;

create or replace function xtal_private.engine_catchup(p_season bigint, p_step bigint, p_gap bigint, p_secret bytea, p_live bigint[])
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
    'version', version::text, 'at', now(), 'moves', v_moves) where true;
  return 1;
end $$;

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
         last_step_at = now(), last_catchup = null where true;

  perform xtal_private.grant_wallet(p.user_id, v_season_id) from public.profiles p;
  return v_season_id;
end $$;

create or replace function xtal_private.run_invariant_check()
returns jsonb
language plpgsql set search_path = '' as $$
declare v_violations jsonb;
begin
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  v_violations := xtal_private.check_invariants();
  if jsonb_array_length(v_violations) > 0 then
    update public.config set value = 1, updated_at = now() where key = 'TRADING_HALTED';
    update xtal_private.engine_config set engine_enabled = false, updated_at = now() where true;
    insert into xtal_private.admin_alerts (kind, detail)
      values ('invariant_violation', jsonb_build_object('violations', v_violations));
  end if;
  return jsonb_build_object('ok', jsonb_array_length(v_violations) = 0,
                            'violation_count', jsonb_array_length(v_violations),
                            'trading_halted', xtal_private.cfg('TRADING_HALTED') <> 0,
                            'engine_enabled', (select engine_enabled from xtal_private.engine_config));
end $$;

create or replace function xtal_private.admin_engine_set(p_enabled boolean)
returns jsonb
language plpgsql set search_path = '' as $$
begin
  update xtal_private.engine_config set engine_enabled = p_enabled, updated_at = now() where true;
  return (select to_jsonb(c) from xtal_private.engine_config c);
end $$;

revoke execute on all functions in schema xtal_private from public, anon, authenticated, service_role;
