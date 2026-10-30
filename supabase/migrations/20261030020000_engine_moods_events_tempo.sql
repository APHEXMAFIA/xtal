-- Market engine v3: daily moods, crash/moon events, and a variable tempo (docs/ENGINE_SPEC.md section 15).
--
-- Everything in ENGINE_SPEC section 1 still holds: the engine only moves pool cash between pools, every move is
-- zero-sum and in the ledger, steps are tied to the database clock, randomness is HMAC(secret, ...) so players
-- cannot predict it, and an engine failure never breaks reads or trades.
--
-- What changes:
--   * Steps are 15 s instead of 30 s, so a busy coin can move every 15-30 s. Normal odds are halved (15% per
--     step), so a normal coin moves exactly as often as before (about once every 100 s).
--   * Tempo: each coin is calm (a move every ~3.5 min), normal or busy (a move every ~25 s) in 10-minute stretches.
--     Three or more player trades on a coin within 5 minutes make it busy.
--   * Mood: each coin gets a mood per Los Angeles day: bull or bear (a lean of up to 5 points on direction) or
--     chop (the existing 2 h / 6 h trend follower). A bear day can bleed a coin down slowly all day.
--   * Events: 3-6 per day across the market, at most one per coin, only between 08:00 and 21:00 Los Angeles time.
--     A spike moves a coin 8-18% over 4-10 minutes; a run moves it 15-30% over 20-60 minutes. The coin is flagged
--     "trending" 4 minutes before (direction hidden). Events happen only while someone is watching: the engine still
--     only runs inside players' own calls, and a long absence still becomes one capped catch-up.
--   * The band each coin's engine drift must stay in widens from +/-30% to +/-65% of its seed cash, so a coin can
--     fall to about a third of its start price or rise by about two thirds (trades can move it further).
-- Cash for a crash goes into the other coins in proportion to their size, as it always has: a crash in one coin is
-- a small lift for the rest. No money is created or destroyed.

-- ---------------------------------------------------------------------------
-- 1. Config
-- ---------------------------------------------------------------------------
-- weights: a JSON array of n positive numbers
create function xtal_private.engine_weights_valid(p_w jsonb, p_n integer)
returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p_w) = 'array' and jsonb_array_length(p_w) = p_n
     and (select bool_and(jsonb_typeof(x) = 'number' and x::text::numeric > 0) from jsonb_array_elements(p_w) x)
$$;

-- event kinds: [[weight, min_minutes, max_minutes, min_bps, max_bps], ...]
create function xtal_private.engine_event_kinds_valid(p_k jsonb, p_max_total integer)
returns boolean
language plpgsql immutable set search_path = '' as $$
declare v jsonb;
begin
  if jsonb_typeof(p_k) <> 'array' or jsonb_array_length(p_k) = 0 then return false; end if;
  for v in select * from jsonb_array_elements(p_k) loop
    if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) <> 5
       or (select bool_or(jsonb_typeof(x) <> 'number') from jsonb_array_elements(v) x)
       or (v ->> 0)::numeric <= 0
       or (v ->> 1)::numeric < 1 or (v ->> 2)::numeric < (v ->> 1)::numeric or (v ->> 2)::numeric > 120
       or (v ->> 3)::numeric < 1 or (v ->> 4)::numeric < (v ->> 3)::numeric or (v ->> 4)::numeric > p_max_total then
      return false;
    end if;
  end loop;
  return true;
end $$;

alter table xtal_private.engine_config drop constraint engine_config_band_bps_check;
alter table xtal_private.engine_config
  add constraint engine_config_band_bps_check check (band_bps between 0 and 8000),
  add column moods_enabled boolean not null default true,
  add column mood_weights jsonb not null default '[30,30,40]',            -- bull, bear, chop
  add column mood_bias_bps integer not null default 500 check (mood_bias_bps between 0 and 1500),
  add column events_enabled boolean not null default true,
  add column events_min integer not null default 3 check (events_min between 0 and 12),
  add column events_max integer not null default 6 check (events_max between 0 and 12),
  add column event_kinds jsonb not null default '[[50,4,10,800,1800],[50,20,60,1500,3000]]',
  add column event_max_total_bps integer not null default 3000 check (event_max_total_bps between 0 and 5000),
  add column event_warn_minutes integer not null default 4 check (event_warn_minutes between 0 and 30),
  add column event_start_hour integer not null default 8 check (event_start_hour between 0 and 23),
  add column event_end_hour integer not null default 21 check (event_end_hour between 1 and 24),
  add column tempo_enabled boolean not null default true,
  add column tempo_segment_minutes integer not null default 10 check (tempo_segment_minutes between 1 and 120),
  add column tempo_weights jsonb not null default '[25,50,25]',           -- calm, normal, busy
  add column calm_p_jump_bps integer not null default 700 check (calm_p_jump_bps between 0 and 10000),
  add column busy_p_jump_bps integer not null default 6000 check (busy_p_jump_bps between 0 and 10000),
  add column busy_trades_5m integer not null default 3 check (busy_trades_5m >= 1),
  add constraint engine_mood_weights_ok check (xtal_private.engine_weights_valid(mood_weights, 3)),
  add constraint engine_tempo_weights_ok check (xtal_private.engine_weights_valid(tempo_weights, 3)),
  add constraint engine_event_kinds_ok check (xtal_private.engine_event_kinds_valid(event_kinds, event_max_total_bps)),
  add constraint engine_events_window check (events_min <= events_max and event_start_hour < event_end_hour);

-- 15-second steps with the per-step odds halved (same moves per hour in a normal stretch); after hours keeps one
-- eligible step every 2 minutes; the quiet gap stays 5 minutes; the band widens.
update xtal_private.engine_config
   set step_seconds = 15, p_jump_bps = 1500, ah_every_steps = 8,
       quiet_gap_steps = 20, max_replay_steps = 20, band_bps = 6500, updated_at = now()
 where true;

-- Column defaults follow, so a re-created row (tests, a rebuilt database) gets the same clock and band.
alter table xtal_private.engine_config
  alter column step_seconds set default 15, alter column p_jump_bps set default 1500,
  alter column ah_every_steps set default 8, alter column quiet_gap_steps set default 20,
  alter column max_replay_steps set default 20, alter column band_bps set default 6500;

-- Open-season pools get the wider band now (only ever widens, so every pool stays inside it).
update public.pools p set rot_limit = div(p.seed_cash::numeric * 6500, 10000)::bigint
 where p.rot_limit < div(p.seed_cash::numeric * 6500, 10000)::bigint;

-- Step numbers are now 15-second units. Re-base the baseline so the switch is not seen as a long gap
-- (old 30 s step numbers are about half the size of new ones, so ledger step keys can never collide).
update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 15)::bigint where true;

-- ---------------------------------------------------------------------------
-- 2. Primitives
-- ---------------------------------------------------------------------------
-- Los Angeles calendar day of a step (days since 2000-01-01), DST-safe through the tz database.
create function xtal_private.engine_la_day(p_step bigint, p_step_seconds integer)
returns integer
language sql stable set search_path = '' as $$
  select (to_timestamp(p_step * p_step_seconds) at time zone 'America/Los_Angeles')::date - date '2000-01-01'
$$;

-- 0-based index chosen by weight for a uniform draw u in [0, 1).
create function xtal_private.engine_pick(p_weights jsonb, p_u double precision)
returns integer
language plpgsql immutable set search_path = '' as $$
declare v_total numeric; v_acc numeric := 0; i integer;
begin
  select sum(x::text::numeric) into v_total from jsonb_array_elements(p_weights) x;
  for i in 0 .. jsonb_array_length(p_weights) - 1 loop
    v_acc := v_acc + (p_weights ->> i)::numeric;
    if p_u * v_total < v_acc then return i; end if;
  end loop;
  return jsonb_array_length(p_weights) - 1;
end $$;

-- Direction lean for a coin on a day: +s (bull), -s (bear), or null (chop: follow the trend as before).
-- Strength is 25-100% of mood_bias_bps, so some days are a gentle lean and some a steady bleed.
create function xtal_private.engine_mood(p_secret bytea, p_season bigint, p_day integer, p_ticker bigint)
returns double precision
language plpgsql stable set search_path = '' as $$
declare c xtal_private.engine_config%rowtype; m integer;
begin
  select * into c from xtal_private.engine_config;
  if not c.moods_enabled then return null; end if;
  m := xtal_private.engine_pick(c.mood_weights, xtal_private.rand_u(p_secret, p_season, p_day, p_ticker, 'mood'));
  if m = 2 then return null; end if;
  return (case when m = 0 then 1 else -1 end) * c.mood_bias_bps / 10000.0
         * (0.25 + 0.75 * xtal_private.rand_u(p_secret, p_season, p_day, p_ticker, 'mood_strength'));
end $$;

-- The day's events: deterministic from the season secret, at most one per coin, inside the daytime window.
create function xtal_private.engine_day_events(p_secret bytea, p_season bigint, p_day integer, p_live bigint[])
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
    up := xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_dir') < 0.5;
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

-- Odds (bps) that a coin outside an event moves in this step: calm, normal or busy, by 10-minute stretch;
-- busy whenever players traded it busy_trades_5m times in the 5 minutes up to this step.
create function xtal_private.engine_fire_bps(p_secret bytea, p_season bigint, p_step bigint, p_ticker bigint)
returns integer
language plpgsql stable set search_path = '' as $$
declare c xtal_private.engine_config%rowtype; v_at timestamptz; t integer;
begin
  select * into c from xtal_private.engine_config;
  if not c.tempo_enabled then return c.p_jump_bps; end if;
  v_at := to_timestamp((p_step + 1) * c.step_seconds);
  if (select count(*) from public.ledger l
       where l.season_id = p_season and l.type in ('buy', 'sell') and l.ticker_id = p_ticker
         and l.created_at > v_at - interval '5 minutes' and l.created_at <= v_at) >= c.busy_trades_5m then
    return c.busy_p_jump_bps;
  end if;
  t := xtal_private.engine_pick(c.tempo_weights,
         xtal_private.rand_u(p_secret, p_season, (p_step * c.step_seconds) / (c.tempo_segment_minutes * 60), p_ticker, 'tempo'));
  return case t when 0 then c.calm_p_jump_bps when 1 then c.p_jump_bps else c.busy_p_jump_bps end;
end $$;

-- ---------------------------------------------------------------------------
-- 3. One step. Same contract as v2 (caller holds the engine lock and has locked the live pools).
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
      -- 3. direction: the day's mood if it has one, else follow the 2 h vs 6 h trend; pulled in near the band edges
      v_mood := case when p_after_hours then null else xtal_private.engine_mood(p_secret, p_season, v_day, k) end;
      if v_mood is not null then
        v_pup := 0.5 + v_mood;
      else
        v_trend := case when pk.ema_fast > pk.ema_slow then 1 else -1 end;
        v_pup := (case when p_after_hours then c.ah_p_bias_bps else c.p_bias_bps end) / 10000.0;
        if v_trend < 0 then v_pup := 1 - v_pup; end if;
      end if;
      v_edge := case when pk.rot_limit > 0 then greatest(-1, least(1, pk.rot_net::double precision / pk.rot_limit)) else 0 end;
      v_pup := greatest(0.05, least(0.95, v_pup - c.edge_pull * power(v_edge, 3)));
      v_up := xtal_private.rand_u(p_secret, p_season, p_step, k, 'dir') < v_pup;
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
-- 4. What players see: coins flagged "trending" (warning, direction hidden) or "moving" (event under way)
-- ---------------------------------------------------------------------------
create function xtal_private.engine_event_flags(p_step bigint)
returns jsonb
language plpgsql stable set search_path = '' as $$
declare c xtal_private.engine_config%rowtype; v_season public.seasons%rowtype; v_secret bytea; v_live bigint[];
begin
  select * into c from xtal_private.engine_config;
  select * into v_season from public.seasons where status = 'open';
  if not c.engine_enabled or not c.events_enabled or v_season.id is null
     or xtal_private.cfg('TRADING_HALTED') <> 0 then return '[]'::jsonb; end if;
  select secret into v_secret from xtal_private.engine_secret where season_id = v_season.id;
  if v_secret is null then return '[]'::jsonb; end if;
  select array_agg(p.ticker_id order by p.ticker_id) into v_live
    from public.pools p join public.tickers t on t.id = p.ticker_id where p.season_id = v_season.id and t.approved;
  if coalesce(array_length(v_live, 1), 0) < 2 then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'ticker_id', e.ticker_id::text,
             'phase', case when p_step < e.start_step then 'warning' else 'active' end,
             'until', to_timestamp((case when p_step < e.start_step then e.start_step else e.end_step end) * c.step_seconds))
           order by e.ticker_id)
      from xtal_private.engine_day_events(v_secret, v_season.id, xtal_private.engine_la_day(p_step, c.step_seconds), v_live) e
     where p_step >= e.warn_step and p_step < e.end_step), '[]'::jsonb);
end $$;

-- get_market: unchanged except the new 'events' list in both the changed and unchanged answers (additive).
create or replace function public.get_market(p_since bigint default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := xtal_private.require_player();
  v_version bigint;
  v_season record;
  v_ticks jsonb;
  v_count integer;
  v_catchup jsonb;
  v_poll integer;
  v_events jsonb := '[]'::jsonb;
begin
  begin
    perform xtal_private.advance_market(false);
  exception when others then
    perform xtal_private.engine_log_error('get_market', sqlerrm);
  end;
  begin
    v_events := xtal_private.engine_event_flags(
      floor(extract(epoch from now()) / (select step_seconds from xtal_private.engine_config))::bigint);
  exception when others then
    v_events := '[]'::jsonb;
  end;
  select version, last_catchup into v_version, v_catchup from xtal_private.market_state;
  select * into v_season from xtal_private.market_season();
  v_poll := coalesce(xtal_private.suggested_poll_ms(v_season.id), 15000);
  if p_since is not null and p_since >= v_version then
    return jsonb_build_object('version', v_version::text, 'changed', false, 'server_time', now(),
      'regime', xtal_private.engine_regime(), 'poll_ms', v_poll, 'events', v_events,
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
    'regime', xtal_private.engine_regime(), 'poll_ms', v_poll, 'events', v_events,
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
                     and (v_catchup ->> 'version')::bigint > p_since then v_catchup end,
    'me', (select jsonb_build_object(
             'cash', w.cash::text,
             'holdings', coalesce((select jsonb_agg(jsonb_build_object('ticker_id', h.ticker_id::text, 'coins', h.coins::text)
                                                    order by h.ticker_id)
                                     from public.holdings h join public.pools p on p.ticker_id = h.ticker_id
                                    where h.user_id = v_uid and p.season_id = v_season.id and h.coins > 0), '[]'::jsonb),
             'last_receipt_id', (select max(l.id)::text from public.ledger l
                                  where l.user_id = v_uid and l.season_id = v_season.id and l.type in ('buy', 'sell')))
             from public.wallets w where w.user_id = v_uid and w.season_id = v_season.id));
end $$;

revoke all on function xtal_private.engine_weights_valid(jsonb, integer), xtal_private.engine_event_kinds_valid(jsonb, integer),
  xtal_private.engine_la_day(bigint, integer), xtal_private.engine_pick(jsonb, double precision),
  xtal_private.engine_mood(bytea, bigint, integer, bigint),
  xtal_private.engine_day_events(bytea, bigint, integer, bigint[]),
  xtal_private.engine_fire_bps(bytea, bigint, bigint, bigint), xtal_private.engine_event_flags(bigint)
  from public, anon, authenticated, service_role;
