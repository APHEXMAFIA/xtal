-- Engine maintenance, 3 Nov 2026 (docs/ENGINE_SPEC.md section 17):
-- 1. Retire the one-time LOSI event's wrappers. The event ran once (status 'expired'); its wrappers around
--    engine_step / engine_catchup and its patch of advance_market stay in every engine call for nothing and lock the
--    event row on every step. advance_market goes back to its exact pre-event definition, engine_catchup too except
--    that its noise is fixed per quiet period (see 1a).
--    The functions that could start or step an event go (admin_start_losi_timed_event, losi_event_advance,
--    losi_event_price, losi_event_live): without the wrappers a new event would show players a notice and block LOSI
--    glides while moving nothing. The event table, its notices, losi_event_notice, losi_event_staff_glide and the
--    cancel function stay as inert history: the owner panel and admin_engine_glide / _stop still reference them.
-- 2. Donor fix in engine_step. max_jump_bps capped only the moving coin: its donors paid d/S and could move more
--    (about 5% per jump with skewed pools). A donor at its band edge also made every move that touched it fail,
--    freezing the other coins in that direction. Now only donors that can pay a full max_jump_bps share inside
--    their band take part, the amount is capped so no donor moves more than max_jump_bps, each donor pays the floor
--    of its share, and the mover receives exactly what the donors pay. Random draws are unchanged.
-- 3. advance_market waits at most 1 s for a lock. A lock-timeout error is caught by the callers' exception
--    handlers (the trade or read goes ahead at the current prices); a statement-timeout cancel would not be.
-- 4. Column defaults for tiers and poll_quiet_ms match production, so test and simulator databases (which rebuild
--    engine_config from defaults) run the production jump sizes. No effect on the live row.
select set_config('lock_timeout', '3s', true);

do $$
declare
  v_pins jsonb := '{
    "xtal_private.engine_step(bigint,bigint,boolean,bytea,bigint[])": "59eef7f47ddf329444fcaa34e8a743d7",
    "xtal_private.engine_step_before_losi_event(bigint,bigint,boolean,bytea,bigint[])": "935d4d76ed86fab55dc3ea9eefee2012",
    "xtal_private.engine_catchup(bigint,bigint,bigint,bytea,bigint[])": "66c885fd4230fa99a49f7cb5cf7a5e3d",
    "xtal_private.engine_catchup_before_losi_event(bigint,bigint,bigint,bytea,bigint[])": "fab39171e5ecc4b44746dde68a0c8761",
    "xtal_private.advance_market(boolean)": "dd9ca38da50bcaa971e6d7351df85707",
    "xtal_private.engine_apply(bigint,bigint,smallint,text,bigint[],bigint[])": "3b88d0a8e115a4511d54f37386f156d6"}';
  k text; v_got text;
begin
  for k in select jsonb_object_keys(v_pins) loop
    select md5(prosrc) into v_got from pg_proc where oid = to_regprocedure(k);
    if v_got is distinct from v_pins->>k then raise exception 'engine_retire preflight: % changed (md5 %)', k, v_got; end if;
  end loop;
  if exists (select 1 from xtal_private.losi_timed_event where status = 'running') then
    raise exception 'engine_retire preflight: the LOSI event is running';
  end if;
end $$;

-- No engine step runs while the definitions are swapped.
select pg_advisory_xact_lock(xtal_private.engine_lock_key());

-- 5. Optional flow-neutral swings (off by default; nothing changes until an operator turns it on). Swing targets add up
-- to the seed cash, but position was measured as pool cash / seed cash, which includes cash players paid in: a net
-- buy read as "above target" and the engine moved most of it (77-100% within 4 hours in the 3 Nov audit) out to the
-- other coins, so the market leaned against whatever players crowded into. With swing_flow_neutral = true, position is
-- (seed_cash + rot_net) / seed_cash, the engine's own drift (the basis the band and edge pull already use), so player
-- flow stays where players put it. A coin with an active glide keeps the cash basis so the glide lands on its price.
alter table xtal_private.engine_config add column swing_flow_neutral boolean not null default false;

-- 1a. engine_catchup: the pre-event algorithm (engine v4, 20261101130000_engine_swings.sql) with one change: its two
-- noise draws and its swing round are keyed on the step the quiet period began (p_step - p_gap), not the current step. Keyed on the
-- current step, every new 15 s step redrew the catch-up, and a rejected trade rolls back the catch-up it triggered, so
-- a scripted player could preview pending moves for free and wait for a draw that suited them before committing it
-- (reproduced in the 3 Nov audit). Now the noise is fixed for the whole quiet period; waiting only grows the drift
-- toward the targets, smoothly. Everything else is byte for byte.
do $$
declare
  v_src text := (select prosrc from pg_proc
                  where oid = 'xtal_private.engine_catchup_before_losi_event(bigint,bigint,bigint,bytea,bigint[])'::regprocedure);
  n1 text := $n$xtal_private.rand_u(p_secret, p_season, p_step, k, 'z1')$n$;
  n2 text := $n$xtal_private.rand_u(p_secret, p_season, p_step, k, 'z2')$n$;
  n3 text := $n$ln(v_tm[array_position(v_tt, k)] / (p.cash::double precision / p.seed_cash))$n$;
  n4 text := $n$xtal_private.engine_swing_round(p_secret, p_season, p_step)$n$;
begin
  if md5(v_src) <> 'fab39171e5ecc4b44746dde68a0c8761'
     or (length(v_src) - length(replace(v_src, n1, ''))) <> length(n1)
     or (length(v_src) - length(replace(v_src, n2, ''))) <> length(n2) then
    raise exception 'engine_retire: unexpected engine_catchup source';
  end if;
  v_src := replace(replace(v_src, n1, replace(n1, 'p_step,', 'p_step - p_gap,')), n2, replace(n2, 'p_step,', 'p_step - p_gap,'));
  -- the swing round (which sets the targets) is also taken where the quiet period began: otherwise waiting across a
  -- 4-hour round boundary would let a player pick between two sets of targets (up to 40 points, 3 Nov audit)
  if (length(v_src) - length(replace(v_src, n4, ''))) <> length(n4) then raise exception 'engine_retire: catch-up round not found'; end if;
  v_src := replace(v_src, n4, replace(n4, 'p_step)', 'p_step - p_gap)'));
  -- the same optional flow-neutral position as engine_step (5)
  if (length(v_src) - length(replace(v_src, n3, ''))) <> length(n3) then raise exception 'engine_retire: catch-up position not found'; end if;
  v_src := replace(v_src, n3, $r$ln(v_tm[array_position(v_tt, k)] / ((case when c.swing_flow_neutral and xtal_private.engine_override_mult(p_season, k) is null then (p.seed_cash + p.rot_net)::double precision else p.cash::double precision end) / p.seed_cash))$r$);
  execute format($f$create or replace function xtal_private.engine_catchup(p_season bigint, p_step bigint, p_gap bigint,
    p_secret bytea, p_live bigint[]) returns integer language plpgsql set search_path = '' as %L$f$, v_src);
end $$;

-- 1b. advance_market: the pre-event definition (20261029060000_engine_api_safe_updates.sql), unchanged.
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
-- 3. Bounded lock waits inside the engine.
alter function xtal_private.advance_market(boolean) set lock_timeout = '1s';

-- 2. engine_step: engine v4 (20261101130000_engine_swings.sql) with the donor fix in step 5.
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
  v_tickers bigint[]; v_deltas bigint[]; ok boolean; v_donors bigint[];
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
        v_gap := ln(v_tm[array_position(v_tt, k)]
                    / ((case when c.swing_flow_neutral and xtal_private.engine_override_mult(p_season, k) is null
                             then (pk.seed_cash + pk.rot_net)::double precision else pk.cash::double precision end) / pk.seed_cash));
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
    -- 5. funding: only donors that can pay a full max_jump_bps share and stay inside their band take part; the
    -- amount is capped so no donor moves more than max_jump_bps; each donor pays the floor of its share in
    -- proportion to its cash, and the mover receives exactly what the donors pay (zero-sum by construction).
    sgn := case when v_up then 1 else -1 end;
    select coalesce(array_agg(p.ticker_id order by p.ticker_id), '{}'), coalesce(sum(p.cash), 0) into v_donors, s
      from public.pools p
     where p.ticker_id = any (p_live) and p.ticker_id <> k
       and case when sgn > 0 then p.rot_net - (p.cash * c.max_jump_bps) / 10000 >= -p.rot_limit
                else p.rot_net + (p.cash * c.max_jump_bps) / 10000 <= p.rot_up_limit end;
    continue when s = 0;
    d := least(d, floor(s * c.max_jump_bps / 10000)::bigint);
    v_tickers := array[k]; v_deltas := array[0::bigint]; left_ := 0;
    foreach x in array v_donors loop
      q := floor(d::numeric * (select cash from public.pools where ticker_id = x) / s)::bigint;
      left_ := left_ + q;
      v_tickers := v_tickers || x; v_deltas := v_deltas || (-sgn * q);
    end loop;
    continue when left_ <= 0;
    v_deltas[1] := sgn * left_;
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

drop function xtal_private.engine_step_before_losi_event(bigint, bigint, boolean, bytea, bigint[]);
drop function xtal_private.engine_catchup_before_losi_event(bigint, bigint, bigint, bytea, bigint[]);
drop function xtal_private.admin_start_losi_timed_event();
drop function xtal_private.losi_event_advance(bigint, bigint, bigint[], text);
drop function xtal_private.losi_event_price(numeric, numeric);
drop function xtal_private.losi_event_live(bigint, bigint);

-- 4. Defaults = production values.
alter table xtal_private.engine_config alter column tiers set default '[[40,20,60],[32,60,150],[20,150,250],[8,250,400]]'::jsonb;
alter table xtal_private.engine_config alter column poll_quiet_ms set default 15000;
-- Production's row was set by hand to 15000 (docs/PRODUCTION_PARITY.md); a database reset from the repo now matches.
update xtal_private.engine_config set poll_quiet_ms = 15000 where poll_quiet_ms <> 15000;

do $$
declare f text;
begin
  foreach f in array array['xtal_private.engine_step(bigint, bigint, boolean, bytea, bigint[])',
                           'xtal_private.engine_catchup(bigint, bigint, bigint, bytea, bigint[])',
                           'xtal_private.advance_market(boolean)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  if md5((select prosrc from pg_proc where oid = 'xtal_private.advance_market(boolean)'::regprocedure))
     <> '634aa64ccba4d28091189fe255d8f8e3' then
    raise exception 'engine_retire: advance_market is not the pre-event definition';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('public', 'xtal_private')
                and p.proname in ('engine_step', 'engine_catchup', 'advance_market')
                and p.prosrc ~ '(losi_event_|_before_losi_event)') then
    raise exception 'engine_retire: an engine entry point still references the LOSI event';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('public', 'xtal_private')
                and p.prosrc ~ '(losi_event_advance|losi_event_price|losi_event_live|admin_start_losi_timed_event)') then
    raise exception 'engine_retire: a remaining function calls a dropped LOSI helper';
  end if;
  if xtal_private.check_invariants() <> '[]'::jsonb then
    raise exception 'engine_retire: invariants not clean: %', xtal_private.check_invariants();
  end if;
end $$;

notify pgrst, 'reload schema';
