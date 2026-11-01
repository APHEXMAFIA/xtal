-- Market engine v4: big swings (docs/ENGINE_SPEC.md section 16).
--
-- Everything in ENGINE_SPEC section 1 still holds: the engine only moves pool cash between pools, every move is
-- zero-sum and in the ledger, steps are tied to the database clock, randomness is HMAC(secret, ...) so players
-- cannot predict it, and an engine failure never breaks reads or trades. No money is created or destroyed.
--
-- What changes:
--   * The drift band is asymmetric: a coin's engine drift may take its pool cash down to 35% of its seed (unchanged)
--     but now up to 230% (band_up_bps 13000). Seed price 20 can drift to about 7 and about 46.
--   * Swings. Time is cut into blocks (swing_block_minutes, default 4 h); each block either continues the previous
--     round or starts a new one (swing_new_round_pct), so a round lasts 4-32 h, mean about 8 h, and a leg can
--     cross a day. Each round draws a target for every live coin, rescaled so the targets' cash adds up to the
--     coins' seed cash: a coin can only be high if the others are low, so the others pay for a coin's run.
--     Outside an event a coin's moves lean toward its target, harder the further away it is; the pull up is gentle
--     and the pull down is steep (swing_gain_up < swing_gain_down), so coins spend most of their time creeping up
--     and come down fast.
--   * Events can have their own direction odds, so crashes can be more common than spikes: event_kinds entries are
--     [weight, min_minutes, max_minutes, min_bps, max_bps, up_pct]. New kinds: crash 30-50% down, spike 30-50% up,
--     run 10-25% either way. The old five-number form still works (50/50).
--   * Catch-up after an absence drifts toward the targets too, by at most swing_catchup_cap_bps (20%).
-- The kill switch swings_enabled = false gives the v3 engine back (daily moods) with the wider band.

-- ---------------------------------------------------------------------------
-- 1. Config
-- ---------------------------------------------------------------------------
create or replace function xtal_private.engine_event_kinds_valid(p_k jsonb, p_max_total integer)
returns boolean
language plpgsql immutable set search_path = '' as $$
declare v jsonb;
begin
  if jsonb_typeof(p_k) <> 'array' or jsonb_array_length(p_k) = 0 then return false; end if;
  for v in select * from jsonb_array_elements(p_k) loop
    if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) not in (5, 6)
       or (select bool_or(jsonb_typeof(x) <> 'number') from jsonb_array_elements(v) x)
       or (v ->> 0)::numeric <= 0
       or (v ->> 1)::numeric < 1 or (v ->> 2)::numeric < (v ->> 1)::numeric or (v ->> 2)::numeric > 120
       or (v ->> 3)::numeric < 1 or (v ->> 4)::numeric < (v ->> 3)::numeric or (v ->> 4)::numeric > p_max_total
       or (jsonb_array_length(v) = 6 and ((v ->> 5)::numeric < 0 or (v ->> 5)::numeric > 100)) then
      return false;
    end if;
  end loop;
  return true;
end $$;

alter table xtal_private.engine_config
  add column band_up_bps integer not null default 13000 check (band_up_bps between 0 and 30000),
  add column swings_enabled boolean not null default true,
  add column swing_block_minutes integer not null default 240 check (swing_block_minutes between 15 and 1440),
  add column swing_new_round_pct integer not null default 50 check (swing_new_round_pct between 1 and 100),
  add column swing_max_blocks integer not null default 8 check (swing_max_blocks between 1 and 48),
  add column swing_sigma numeric not null default 0.55 check (swing_sigma between 0 and 2),
  add column swing_gain_up numeric not null default 1.5 check (swing_gain_up between 0 and 10),
  add column swing_gain_down numeric not null default 3.5 check (swing_gain_down between 0 and 10),
  add column swing_boost numeric not null default 1.0 check (swing_boost between 0 and 5),
  add column swing_catchup_cap_bps integer not null default 2000 check (swing_catchup_cap_bps between 0 and 5000),
  add column swing_catchup_hours numeric not null default 4 check (swing_catchup_hours > 0);

-- crash 40 / spike 12 / run 48: with 3-4 events a day that is about 1.5 crashes a day and a spike every 2-3 days.
update xtal_private.engine_config
   set event_max_total_bps = 5000,
       event_kinds = '[[40,8,25,3000,5000,0],[12,8,20,3000,5000,100],[48,20,90,1000,2500,45]]'::jsonb,
       updated_at = now()
 where true;
alter table xtal_private.engine_config
  alter column event_max_total_bps set default 5000,
  alter column event_kinds set default '[[40,8,25,3000,5000,0],[12,8,20,3000,5000,100],[48,20,90,1000,2500,45]]';

-- ---------------------------------------------------------------------------
-- 2. Asymmetric band on the pools. rot_limit stays the DOWN limit (the old meaning); rot_up_limit is the up limit.
-- ---------------------------------------------------------------------------
alter table public.pools add column rot_up_limit bigint;
update public.pools p
   set rot_up_limit = div(p.seed_cash::numeric * (select band_up_bps from xtal_private.engine_config), 10000)::bigint;
alter table public.pools alter column rot_up_limit set not null;
alter table public.pools drop constraint pools_rot_band;
alter table public.pools
  add constraint pools_rot_band check (rot_limit >= 0 and rot_up_limit >= 0 and rot_net between -rot_limit and rot_up_limit);

-- New seasons get both limits (patched in place; the anchors must match exactly once).
do $$ declare d text; a1 text := $o$rot_net, rot_limit, ema_fast$o$;
  a2 text := $o$0, div(v_seed_cash::numeric * v_band, 10000)::bigint,$o$;
begin
  select pg_get_functiondef('xtal_private.open_season(timestamptz,timestamptz)'::regprocedure) into d;
  if position(a1 in d) = 0 or position(a1 in substr(d, position(a1 in d) + 1)) > 0
     or position(a2 in d) = 0 or position(a2 in substr(d, position(a2 in d) + 1)) > 0 then
    raise exception 'unexpected open_season body';
  end if;
  d := replace(d, a1, $n$rot_net, rot_limit, rot_up_limit, ema_fast$n$);
  d := replace(d, a2, $n$0, div(v_seed_cash::numeric * v_band, 10000)::bigint,
           div(v_seed_cash::numeric * (select band_up_bps from xtal_private.engine_config), 10000)::bigint,$n$);
  execute d;
end $$;

-- The invariant check knows the asymmetric band.
do $$ declare d text; a text := $o$or abs(p.rot_net) > p.rot_limit$o$;
begin
  select pg_get_functiondef('xtal_private.check_invariants()'::regprocedure) into d;
  if position(a in d) = 0 or position(a in substr(d, position(a in d) + 1)) > 0 then
    raise exception 'unexpected check_invariants body';
  end if;
  execute replace(d, a, $n$or p.rot_net < -p.rot_limit or p.rot_net > p.rot_up_limit$n$);
end $$;

-- ---------------------------------------------------------------------------
-- 3. Events with their own direction odds
-- ---------------------------------------------------------------------------
create or replace function xtal_private.engine_day_events(p_secret bytea, p_season bigint, p_day integer, p_live bigint[])
returns table (ticker_id bigint, kind integer, warn_step bigint, start_step bigint, end_step bigint,
               total_bps integer, up boolean)
language plpgsql stable set search_path = '' as $$
declare
  c xtal_private.engine_config%rowtype;
  v_pool bigint[] := p_live; v_n integer; v_count integer; j integer; v_idx integer;
  v_weights jsonb; v_k jsonb; v_dur integer; v_lo integer; v_hi integer; v_min integer;
  v_start timestamptz;
begin
  select * into c from xtal_private.engine_config;
  v_n := coalesce(array_length(p_live, 1), 0);
  if not c.events_enabled or v_n = 0 then return; end if;
  select jsonb_agg(e.k -> 0 order by e.o) into v_weights from jsonb_array_elements(c.event_kinds) with ordinality e(k, o);
  v_count := c.events_min + floor(xtal_private.rand_u(p_secret, p_season, p_day, 0, 'ev_count')
                                  * (c.events_max - c.events_min + 1))::integer;
  v_count := least(v_count, v_n);
  for j in 1 .. v_count loop
    v_idx := 1 + floor(xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_ticker') * array_length(v_pool, 1))::integer;
    ticker_id := v_pool[v_idx];
    v_pool := v_pool[1:v_idx - 1] || v_pool[v_idx + 1:];
    kind := xtal_private.engine_pick(v_weights, xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_kind'));
    v_k := c.event_kinds -> kind;
    v_dur := (v_k ->> 1)::integer + floor(xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_dur')
                                          * ((v_k ->> 2)::integer - (v_k ->> 1)::integer + 1))::integer;
    total_bps := (v_k ->> 3)::integer + floor(xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_size')
                                              * ((v_k ->> 4)::integer - (v_k ->> 3)::integer + 1))::integer;
    up := xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_dir') < coalesce((v_k ->> 5)::numeric, 50) / 100.0;
    v_lo := c.event_start_hour * 60;
    v_hi := greatest(v_lo, c.event_end_hour * 60 - v_dur);
    v_min := v_lo + floor(xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_start') * (v_hi - v_lo + 1))::integer;
    v_start := ((date '2000-01-01' + p_day) + make_interval(mins => v_min)) at time zone 'America/Los_Angeles';
    start_step := ceil(extract(epoch from v_start) / c.step_seconds)::bigint;
    end_step := start_step + (v_dur * 60) / c.step_seconds;
    warn_step := start_step - (c.event_warn_minutes * 60) / c.step_seconds;
    return next;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Swings: rounds and targets (deterministic from the season secret)
-- ---------------------------------------------------------------------------
-- The round a step belongs to, as the index of the block that started it. A block starts a new round with
-- probability swing_new_round_pct; otherwise it continues the previous one. At most swing_max_blocks blocks are
-- looked back; after that the round is cut there (a rare, harmless re-draw of the targets).
create function xtal_private.engine_swing_round(p_secret bytea, p_season bigint, p_step bigint)
returns bigint
language plpgsql stable set search_path = '' as $$
declare c xtal_private.engine_config%rowtype; v_blk bigint; j integer;
begin
  select * into c from xtal_private.engine_config;
  v_blk := floor(p_step::numeric * c.step_seconds / (c.swing_block_minutes * 60))::bigint;
  for j in 0 .. c.swing_max_blocks - 1 loop
    if xtal_private.rand_u(p_secret, p_season, v_blk - j, 0, 'swing_new') * 100 < c.swing_new_round_pct then
      return v_blk - j;
    end if;
  end loop;
  return v_blk - c.swing_max_blocks + 1;
end $$;

-- Each live coin's target as a multiple of its seed cash. Left-skewed draws are rescaled so the seed-weighted
-- targets add up to the seed cash (the coins that are high are paid for by the ones that are low), then kept
-- inside the drift band with a small margin.
create function xtal_private.engine_swing_targets(p_secret bytea, p_season bigint, p_round bigint, p_live bigint[])
returns table (ticker_id bigint, mult double precision)
language plpgsql stable set search_path = '' as $$
declare
  c xtal_private.engine_config%rowtype; n integer := coalesce(array_length(p_live, 1), 0); i integer;
  v_x double precision[] := '{}'; v_seed double precision[] := '{}'; v_z double precision;
  v_sum_seed double precision := 0; v_sum_e double precision := 0; lo double precision; hi double precision;
begin
  select * into c from xtal_private.engine_config;
  if n = 0 then return; end if;
  lo := 1 - c.band_bps / 10000.0 + 0.05;
  hi := 1 + c.band_up_bps / 10000.0 - 0.05;
  for i in 1 .. n loop
    -- Left-skewed draw: mean 0, but the median sits above the mean, so most coins' targets are a little above
    -- the market average (they creep up) and now and then one coin gets a deep target (it crashes).
    v_z := -ln(greatest(1 - xtal_private.rand_u(p_secret, p_season, p_round, p_live[i], 'swing_z1'), 1e-12));
    v_x := v_x || (-c.swing_sigma * (v_z - 1))::double precision;
    v_seed := v_seed || (select seed_cash::double precision from public.pools where public.pools.ticker_id = p_live[i]);
    v_sum_seed := v_sum_seed + v_seed[i];
    v_sum_e := v_sum_e + v_seed[i] * exp(v_x[i]);
  end loop;
  for i in 1 .. n loop
    ticker_id := p_live[i];
    mult := greatest(lo, least(hi, exp(v_x[i]) * v_sum_seed / v_sum_e));
    return next;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 5. One step. Same contract as v3 (caller holds the engine lock and has locked the live pools).
-- ---------------------------------------------------------------------------
create or replace function xtal_private.engine_step(p_season bigint, p_step bigint, p_after_hours boolean,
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
  v_day integer; v_mood double precision; v_e integer; v_per double precision; v_tg double precision;
  v_ev_t bigint[]; v_ev_up boolean[]; v_ev_bps integer[]; v_ev_len bigint[];
  v_swing boolean; v_round bigint; v_tt bigint[]; v_tm double precision[]; v_gap double precision;
begin
  select * into c from xtal_private.engine_config;
  if n is null or n < 2 then return 0; end if;
  v_tiers := case when p_after_hours then c.ah_tiers else c.tiers end;
  select sum(cash) into v_before from public.pools where ticker_id = any (p_live);
  v_day := xtal_private.engine_la_day(p_step, c.step_seconds);
  if not p_after_hours then
    select array_agg(e.ticker_id), array_agg(e.up), array_agg(e.total_bps), array_agg(e.end_step - e.start_step)
      into v_ev_t, v_ev_up, v_ev_bps, v_ev_len
      from xtal_private.engine_day_events(p_secret, p_season, v_day, p_live) e
     where p_step >= e.start_step and p_step < e.end_step;
  end if;
  v_swing := c.swings_enabled;
  if v_swing then
    v_round := xtal_private.engine_swing_round(p_secret, p_season, p_step);
    select array_agg(t.ticker_id), array_agg(t.mult) into v_tt, v_tm
      from xtal_private.engine_swing_targets(p_secret, p_season, v_round, p_live) t;
  end if;

  foreach k in array p_live loop
    select * into pk from public.pools where ticker_id = k;
    v_e := case when p_after_hours then null else array_position(v_ev_t, k) end;
    if v_e is not null then
      -- Event: fires on 80% of steps, 90% of moves go the event's way, sizes 0.5x-1.5x, scaled so the moves
      -- compound to about total_bps over the event (expected net per step = 0.8 * 0.8 * size).
      continue when xtal_private.rand_u(p_secret, p_season, p_step, k, 'fire') >= 0.8;
      v_tg := v_ev_bps[v_e] / 10000.0;
      v_per := case when v_ev_up[v_e] then power(1 + v_tg, 1.0 / v_ev_len[v_e]) - 1
                    else 1 - power(1 - v_tg, 1.0 / v_ev_len[v_e]) end;
      g := least(c.max_jump_bps, greatest(1, round(v_per / 0.64 * (0.5 + xtal_private.rand_u(p_secret, p_season, p_step, k, 'size')) * 10000)::integer));
      v_up := case when xtal_private.rand_u(p_secret, p_season, p_step, k, 'dir') < 0.9 then v_ev_up[v_e] else not v_ev_up[v_e] end;
    else
      -- 1. fire? (after hours: fixed odds; daytime: the coin's tempo)
      if xtal_private.rand_u(p_secret, p_season, p_step, k, 'fire') * 10000
         >= (case when p_after_hours then c.ah_p_jump_bps
                  else xtal_private.engine_fire_bps(p_secret, p_season, p_step, k) end) then continue; end if;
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
      -- 3. direction: toward the round's target (swings), else the day's mood, else the 2 h vs 6 h trend
      v_gap := null;
      if v_swing then
        v_gap := ln(v_tm[array_position(v_tt, k)] / (pk.cash::double precision / pk.seed_cash));
        v_pup := 0.5 + 0.45 * tanh((case when v_gap > 0 then c.swing_gain_up else c.swing_gain_down end) * v_gap);
      else
        v_mood := case when p_after_hours then null else xtal_private.engine_mood(p_secret, p_season, v_day, k) end;
        if v_mood is not null then
          v_pup := 0.5 + v_mood;
        else
          v_trend := case when pk.ema_fast > pk.ema_slow then 1 else -1 end;
          v_pup := (case when p_after_hours then c.ah_p_bias_bps else c.p_bias_bps end) / 10000.0;
          if v_trend < 0 then v_pup := 1 - v_pup; end if;
        end if;
      end if;
      v_edge := case when pk.rot_net >= 0
                     then case when pk.rot_up_limit > 0 then least(1, pk.rot_net::double precision / pk.rot_up_limit) else 0 end
                     else case when pk.rot_limit > 0 then greatest(-1, pk.rot_net::double precision / pk.rot_limit) else 0 end end;
      v_pup := greatest(0.05, least(0.95, v_pup - c.edge_pull * power(v_edge, 3)));
      v_up := xtal_private.rand_u(p_secret, p_season, p_step, k, 'dir') < v_pup;
      -- the further a coin is from its target, the bigger its daytime moves toward it (after hours stays gentle)
      if v_gap is not null and not p_after_hours and v_up = (v_gap > 0) then
        g := least(c.max_jump_bps, round(g * (1 + c.swing_boost * least(abs(v_gap), 1.0)))::integer);
      end if;
    end if;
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
    -- 6. band and cash checks on every pool touched; a failing move is skipped
    select bool_and(p.rot_net + dd.delta between -p.rot_limit and p.rot_up_limit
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
-- 6. Catch-up after an absence: same shape as before, with the asymmetric band and (swings) a drift toward targets
-- ---------------------------------------------------------------------------
create or replace function xtal_private.engine_catchup(p_season bigint, p_step bigint, p_gap bigint, p_secret bytea, p_live bigint[])
returns integer
language plpgsql set search_path = '' as $$
declare
  c xtal_private.engine_config%rowtype;
  n integer := array_length(p_live, 1); i integer; k bigint;
  v_hours double precision; v_sd double precision; v_cap double precision;
  v_cash double precision[] := '{}'; v_rot double precision[] := '{}'; v_ld double precision[] := '{}'; v_lu double precision[] := '{}';
  v_d double precision[] := '{}'; v_z double precision; v_edge double precision; v_g double precision;
  v_sumd double precision := 0; v_sumc double precision := 0; v_f double precision := 1; v_nb double precision;
  v_di bigint[] := '{}'; v_res bigint; v_big integer; p public.pools%rowtype; ok boolean;
  v_moves jsonb := '[]'::jsonb;
  v_tt bigint[]; v_tm double precision[]; v_pull double precision;
begin
  select * into c from xtal_private.engine_config;
  if n is null or n < 2 then return 0; end if;
  v_hours := least(p_gap * c.step_seconds / 3600.0, 168);
  v_sd := c.quiet_sigma_bps / 10000.0 * sqrt(v_hours);
  v_cap := case when c.swings_enabled then c.swing_catchup_cap_bps else c.quiet_cap_bps end / 10000.0;
  if c.swings_enabled then
    select array_agg(t.ticker_id), array_agg(t.mult) into v_tt, v_tm
      from xtal_private.engine_swing_targets(p_secret, p_season,
             xtal_private.engine_swing_round(p_secret, p_season, p_step), p_live) t;
  end if;
  for i in 1 .. n loop
    k := p_live[i];
    select * into p from public.pools where ticker_id = k;
    v_cash := v_cash || p.cash::double precision; v_rot := v_rot || p.rot_net::double precision;
    v_ld := v_ld || p.rot_limit::double precision; v_lu := v_lu || p.rot_up_limit::double precision;
    v_z := sqrt(-2 * ln(greatest(xtal_private.rand_u(p_secret, p_season, p_step, k, 'z1'), 1e-12)))
           * cos(2 * pi() * xtal_private.rand_u(p_secret, p_season, p_step, k, 'z2'));
    v_edge := case when p.rot_net >= 0
                   then case when p.rot_up_limit > 0 then least(1, p.rot_net::double precision / p.rot_up_limit) else 0 end
                   else case when p.rot_limit > 0 then greatest(-1, p.rot_net::double precision / p.rot_limit) else 0 end end;
    v_pull := 0;
    if c.swings_enabled then
      v_pull := (1 - exp(-v_hours / c.swing_catchup_hours))
                * ln(v_tm[array_position(v_tt, k)] / (p.cash::double precision / p.seed_cash));
    end if;
    v_g := greatest(-v_cap, least(v_cap, v_sd * v_z - c.quiet_revert * v_cap * v_edge + v_pull));
    v_d := v_d || (v_g * p.cash);
    v_sumd := v_sumd + v_g * p.cash; v_sumc := v_sumc + p.cash;
  end loop;
  -- zero-sum, then one common scale factor so every move stays within the cap and the band
  for i in 1 .. n loop
    v_d[i] := v_d[i] - v_cash[i] * v_sumd / v_sumc;
    if abs(v_d[i]) > v_cap * v_cash[i] then v_f := least(v_f, v_cap * v_cash[i] / abs(v_d[i])); end if;
    v_nb := v_rot[i] + v_d[i];
    if v_nb > v_lu[i] then v_f := least(v_f, greatest(0, (v_lu[i] - v_rot[i]) / v_d[i])); end if;
    if v_nb < -v_ld[i] then v_f := least(v_f, greatest(0, (-v_ld[i] - v_rot[i]) / v_d[i])); end if;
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
       and pp.rot_net + dd.delta - v_res between -pp.rot_limit and pp.rot_up_limit
       and pp.cash + dd.delta - v_res > 0 and pp.cash + dd.delta - v_res < 1000000000000
     order by pp.cash desc, pp.ticker_id limit 1;
    if not found then return 0; end if;
    v_di[v_big] := v_di[v_big] - v_res;
  end if;
  select bool_and(pp.rot_net + dd.delta between -pp.rot_limit and pp.rot_up_limit and pp.cash + dd.delta > 0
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

revoke all on function xtal_private.engine_swing_round(bytea, bigint, bigint) from public, anon, authenticated, service_role;
revoke all on function xtal_private.engine_swing_targets(bytea, bigint, bigint, bigint[]) from public, anon, authenticated, service_role;
notify pgrst, 'reload schema';
