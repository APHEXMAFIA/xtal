-- Engine retune, 3 Nov 2026 (docs/ENGINE_SPEC.md section 17): move volatility to the hours players can see it.
-- * Up to two big moves per coin a day (events_per_coin), 5-8 a day across four coins instead of 3-4, each announced
--   5 minutes ahead with the direction hidden. A coin's two events sit in opposite halves of the 08:00-21:00 window,
--   so its warning and active flags never overlap.
-- * Events are slower and a little smaller at the top (25-40% instead of 30-50% over 18-35 minutes instead of 8-25):
--   a 50% move in 8 minutes ran about 2% per step and tripped the 25%/5-minute price-band pause almost every time,
--   freezing player trading in the coin at the most interesting moment. Runs are bigger (15-30%, 50/50 direction).
--   Crash/spike/run weights 30/20/50, so a warning no longer says "probably a crash" (about 55% down, was 66%).
--   Crashes and spikes share one duration range, so an event's end time does not give its direction away either.
-- * The catch-up after a quiet period moves each coin by at most 5% (was 20%): the biggest moves no longer land in
--   one jump on the first poll after a night nobody could trade.
-- * Swing targets are drawn around where each coin is when a round begins (swing_relative), and a finished event moves
--   its coin's target (swing_event_anchor), both added off in 20261103180000: a coin's price against its start no
--   longer predicts its next hours, and crashes and spikes stick instead of being undone within the hour.
-- events_per_coin = 1 with the old event settings reproduces the previous schedule exactly.
-- Applying this changes today's schedule, so it refuses to run between 07:45 and 21:05 Los Angeles time while a
-- season is open (events and their warnings live inside 07:55-21:00).
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

do $$
declare v_la time := (now() at time zone 'America/Los_Angeles')::time;
begin
  if md5((select prosrc from pg_proc where oid = 'xtal_private.engine_day_events(bytea,bigint,integer,bigint[])'::regprocedure))
     <> 'db08e5eb84e4d87a98ee6512cd7294a7' then
    raise exception 'engine_daytime_events preflight: engine_day_events changed';
  end if;
  if exists (select 1 from public.seasons where status = 'open') and v_la between time '07:45' and time '21:05' then
    raise exception 'engine_daytime_events: apply between 21:05 and 07:45 Los Angeles time (now %)', v_la;
  end if;
end $$;

alter table xtal_private.engine_config
  add column events_per_coin smallint not null default 1 check (events_per_coin between 1 and 2);

create or replace function xtal_private.engine_day_events(p_secret bytea, p_season bigint, p_day integer, p_live bigint[])
returns table(ticker_id bigint, kind integer, warn_step bigint, start_step bigint, end_step bigint, total_bps integer, up boolean)
language plpgsql stable set search_path = '' as $$
declare
  c xtal_private.engine_config%rowtype;
  v_pool bigint[] := p_live; v_n integer; v_count integer; j integer; v_idx integer;
  v_weights jsonb; v_k jsonb; v_dur integer; v_lo integer; v_hi integer; v_min integer;
  v_start timestamptz;
  v_mid integer; v_am boolean; v_first_t bigint[] := '{}'; v_first_am boolean[] := '{}';
begin
  select * into c from xtal_private.engine_config;
  v_n := coalesce(array_length(p_live, 1), 0);
  if not c.events_enabled or v_n = 0 then return; end if;
  select jsonb_agg(e.k -> 0 order by e.o) into v_weights from jsonb_array_elements(c.event_kinds) with ordinality e(k, o);
  v_count := c.events_min + floor(xtal_private.rand_u(p_secret, p_season, p_day, 0, 'ev_count')
                                  * (c.events_max - c.events_min + 1))::integer;
  v_count := least(v_count, v_n * c.events_per_coin);
  v_mid := (c.event_start_hour + c.event_end_hour) * 30;
  for j in 1 .. v_count loop
    if j = v_n + 1 then v_pool := p_live; end if;            -- second pass: every coin can get a second event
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
    if c.events_per_coin > 1 then
      -- First pass alternates halves in draw order; a coin's second event goes in the other half. A morning event
      -- ends by v_mid - warn, so an afternoon warning (from v_mid - warn) never overlaps it.
      if j <= v_n then
        v_am := j % 2 = 1;
        v_first_t := v_first_t || ticker_id; v_first_am := v_first_am || v_am;
      else
        v_am := not coalesce(v_first_am[array_position(v_first_t, ticker_id)], false);
      end if;
      if v_am then v_hi := greatest(v_lo, v_mid - c.event_warn_minutes - v_dur);
      else v_lo := least(v_mid, v_hi); end if;
    end if;
    v_min := v_lo + floor(xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_start') * (v_hi - v_lo + 1))::integer;
    v_start := ((date '2000-01-01' + p_day) + make_interval(mins => v_min)) at time zone 'America/Los_Angeles';
    start_step := ceil(extract(epoch from v_start) / c.step_seconds)::bigint;
    end_step := start_step + (v_dur * 60) / c.step_seconds;
    warn_step := start_step - (c.event_warn_minutes * 60) / c.step_seconds;
    if xtal_private.engine_override_mult(p_season, ticker_id) is null then return next; end if;
  end loop;
end $$;
revoke all on function xtal_private.engine_day_events(bytea, bigint, integer, bigint[]) from public, anon, authenticated, service_role;

update xtal_private.engine_config set
  events_per_coin = 2, events_min = 5, events_max = 8, event_warn_minutes = 5,
  event_kinds = '[[30,18,35,2500,4000,0],[20,18,35,2500,4000,100],[50,30,90,1500,3000,50]]'::jsonb,
  swing_catchup_cap_bps = 500, swing_relative = true, swing_event_anchor = true,
  swing_anchor_since_step = floor(extract(epoch from now()) / step_seconds)::bigint,
  swing_event_since_step = floor(extract(epoch from now()) / step_seconds)::bigint, updated_at = now()
 where true;
alter table xtal_private.engine_config
  alter column events_per_coin set default 2,
  alter column events_min set default 5,
  alter column events_max set default 8,
  alter column event_warn_minutes set default 5,
  alter column event_kinds set default '[[30,18,35,2500,4000,0],[20,18,35,2500,4000,100],[50,30,90,1500,3000,50]]'::jsonb,
  alter column swing_catchup_cap_bps set default 500,
  alter column swing_relative set default true,
  alter column swing_event_anchor set default true;

notify pgrst, 'reload schema';

commit;
