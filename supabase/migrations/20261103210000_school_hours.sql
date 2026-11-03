-- School hours (owner request, 3 Nov 2026): XTAL is closed on school days from 07:45 to 14:15 Los Angeles time.
-- While closed: no trades, no comeback claims, no engine movement, no event warnings, and every page shows the closed
-- screen (server_site_paused). The closure is not market time: the first poll after it does not catch up the hours it
-- covered. On school days the big moves are scheduled after the closure (from 14:15 + the warning time to 21:00);
-- other days keep 08:00-21:00.
-- Settings in public.config: SCHOOL_HOURS_ENABLED (1 on, 0 off), SCHOOL_CLOSE_START_MIN / SCHOOL_CLOSE_END_MIN
-- (minutes after midnight, Los Angeles), SCHOOL_DAYS (bit mask by ISO weekday: Monday 1, Tuesday 2, Wednesday 4,
-- Thursday 8, Friday 16, Saturday 32, Sunday 64; 31 = Monday to Friday). Holidays: pause or switch off by hand.
-- Applying this reshapes today's event schedule, so like 20261103190000 it refuses to run between 07:45 and 21:05
-- Los Angeles time while a season is open.
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

do $$
declare
  v_pins jsonb := '{
    "xtal_private.advance_market(boolean)": "634aa64ccba4d28091189fe255d8f8e3",
    "xtal_private.launch_inner_execute_trade(bigint,text,bigint,bigint)": "44beee3a3fe89ffb8d15e911f470d907",
    "claim_comeback()": "711554f45e7777fa77c38273f161633c",
    "xtal_private.engine_day_events(bytea,bigint,integer,bigint[])": "881b99888a1136a6d5088b7923765fd9",
    "xtal_private.engine_event_flags(bigint)": "8b4a1444c9b22d3b61d0164e44f49521",
    "server_site_paused()": "1e3aa285aeb8666ffa8bec7574fc1a1c",
    "player_notices()": "b395fa9d2b96860fdcce913f54b96581"}';
  k text; v_got text; v_la time := (now() at time zone 'America/Los_Angeles')::time;
begin
  for k in select jsonb_object_keys(v_pins) loop
    select md5(prosrc) into v_got from pg_proc where oid = to_regprocedure(k);
    if v_got is distinct from v_pins->>k then raise exception 'school_hours preflight: % changed (md5 %)', k, v_got; end if;
  end loop;
  if exists (select 1 from public.seasons where status = 'open') and v_la between time '07:45' and time '21:05' then
    raise exception 'school_hours: apply between 21:05 and 07:45 Los Angeles time (now %)', v_la;
  end if;
end $$;

select pg_advisory_xact_lock(xtal_private.engine_lock_key());

insert into public.config (key, value) values
  ('SCHOOL_HOURS_ENABLED', 1), ('SCHOOL_CLOSE_START_MIN', 465), ('SCHOOL_CLOSE_END_MIN', 855), ('SCHOOL_DAYS', 31);
-- School days get a new event window: event anchoring restarts from now, so earlier events of the old schedule never
-- count as moves (20261103180000, swing_event_since_step). Which rounds use relative targets does not change.
update xtal_private.engine_config set swing_event_since_step = floor(extract(epoch from now()) / step_seconds)::bigint where true;

-- Is this Los Angeles date a school day with the closure switched on?
create function xtal_private.market_school_day(p_day date) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(xtal_private.cfg('SCHOOL_HOURS_ENABLED'), 0) = 1
     and (coalesce(xtal_private.cfg('SCHOOL_DAYS'), 0) >> (extract(isodow from p_day)::integer - 1)) & 1 = 1
     and coalesce(xtal_private.cfg('SCHOOL_CLOSE_START_MIN'), 0) < coalesce(xtal_private.cfg('SCHOOL_CLOSE_END_MIN'), 0)
$$;

-- Closed at this instant?
create function xtal_private.market_closed_at(p_at timestamptz) returns boolean
language sql stable set search_path = '' as $$
  with t as (select (p_at at time zone 'America/Los_Angeles') as la)
  select xtal_private.market_school_day(t.la::date)
     and extract(hour from t.la) * 60 + extract(minute from t.la) >= xtal_private.cfg('SCHOOL_CLOSE_START_MIN')
     and extract(hour from t.la) * 60 + extract(minute from t.la) < xtal_private.cfg('SCHOOL_CLOSE_END_MIN')
    from t
$$;

-- When a closure in progress ends (null when open).
create function xtal_private.market_reopens_at(p_at timestamptz) returns timestamptz
language sql stable set search_path = '' as $$
  select case when xtal_private.market_closed_at(p_at)
              then ((p_at at time zone 'America/Los_Angeles')::date
                    + make_interval(mins => xtal_private.cfg('SCHOOL_CLOSE_END_MIN')::integer)) at time zone 'America/Los_Angeles'
         end
$$;

-- The engine step at which today's closure ends (null when today is not a school day).
create function xtal_private.market_closure_end_step(p_at timestamptz, p_step_seconds integer) returns bigint
language sql stable set search_path = '' as $$
  select case when xtal_private.market_school_day((p_at at time zone 'America/Los_Angeles')::date)
              then floor(extract(epoch from ((p_at at time zone 'America/Los_Angeles')::date
                         + make_interval(mins => xtal_private.cfg('SCHOOL_CLOSE_END_MIN')::integer)) at time zone 'America/Los_Angeles')
                         / p_step_seconds)::bigint
         end
$$;

-- Patch a function definition: each (old, new) pair must match exactly once.
create function xtal_private.school_hours_patch(p_fn regprocedure, p_pairs text[]) returns void
language plpgsql set search_path = '' as $$
declare d text := pg_get_functiondef(p_fn); i integer;
begin
  for i in 1 .. array_length(p_pairs, 1) / 2 loop
    if (length(d) - length(replace(d, p_pairs[2 * i - 1], ''))) <> length(p_pairs[2 * i - 1]) then
      raise exception 'school_hours: anchor % not found exactly once in %', i, p_fn;
    end if;
    d := replace(d, p_pairs[2 * i - 1], p_pairs[2 * i]);
  end loop;
  execute d;
end $$;

-- 1. The engine: no movement while closed, and no catch-up of the closure.
select xtal_private.school_hours_patch('xtal_private.advance_market(boolean)'::regprocedure, array[
  $o$  v_gap bigint; s bigint; v_moved integer := 0; v_ah boolean;$o$,
  $n$  v_gap bigint; s bigint; v_moved integer := 0; v_ah boolean; v_close_end bigint;$n$,
  $o$     or xtal_private.cfg('TRADING_HALTED') <> 0 then$o$,
  $n$     or xtal_private.cfg('TRADING_HALTED') <> 0 or xtal_private.market_closed_at(now()) then$n$,
  $o$  v_gap := v_cur - v_last;$o$,
  $n$  -- School hours are not market time: a quiet period that spans today's closure starts at its end.
  v_close_end := xtal_private.market_closure_end_step(now(), c.step_seconds);
  if v_close_end is not null and v_last < v_close_end and v_close_end <= v_cur then v_last := v_close_end; end if;
  v_gap := v_cur - v_last;$n$]);

-- 2. Trades and comeback claims are refused while closed.
select xtal_private.school_hours_patch('xtal_private.launch_inner_execute_trade(bigint,text,bigint,bigint)'::regprocedure, array[
  $o$    perform xtal_private.raise_code('TRADING_HALTED');
  end if;$o$,
  $n$    perform xtal_private.raise_code('TRADING_HALTED');
  end if;
  if xtal_private.market_closed_at(now()) then perform xtal_private.raise_code('MARKET_CLOSED'); end if;$n$]);
select xtal_private.school_hours_patch('public.claim_comeback()'::regprocedure, array[
  $o$    perform xtal_private.raise_code('TRADING_HALTED');
  end if;$o$,
  $n$    perform xtal_private.raise_code('TRADING_HALTED');
  end if;
  if xtal_private.market_closed_at(now()) then perform xtal_private.raise_code('MARKET_CLOSED'); end if;$n$]);

-- 3. Events: on school days the window starts after the closure plus the warning time.
select xtal_private.school_hours_patch('xtal_private.engine_day_events(bytea,bigint,integer,bigint[])'::regprocedure, array[
  $o$  v_mid integer; v_am boolean;$o$,
  $n$  v_mid integer; v_am boolean; v_day_lo integer;$n$,
  $o$  v_mid := (c.event_start_hour + c.event_end_hour) * 30;$o$,
  $n$  v_day_lo := c.event_start_hour * 60;
  if xtal_private.market_school_day(date '2000-01-01' + p_day) then
    v_day_lo := greatest(v_day_lo, xtal_private.cfg('SCHOOL_CLOSE_END_MIN')::integer + c.event_warn_minutes);
  end if;
  v_mid := (v_day_lo + c.event_end_hour * 60) / 2;$n$,
  $o$    v_lo := c.event_start_hour * 60;$o$,
  $n$    v_lo := v_day_lo;$n$]);
select xtal_private.school_hours_patch('xtal_private.engine_event_flags(bigint)'::regprocedure, array[
  $o$     or xtal_private.cfg('TRADING_HALTED') <> 0 then return '[]'::jsonb; end if;$o$,
  $n$     or xtal_private.cfg('TRADING_HALTED') <> 0 or xtal_private.market_closed_at(now()) then return '[]'::jsonb; end if;$n$]);

-- 3b. Pop-ups that must be read: a notice can hold its button for up to 60 seconds and carry several paragraphs.
-- Everyone who has not read it sees it, on their next check if they are online, or when they next sign in.
alter table xtal_private.notices
  add column hold_seconds smallint not null default 0 check (hold_seconds between 0 and 60),
  add column paragraphs jsonb check (paragraphs is null or (jsonb_typeof(paragraphs) = 'array'
                                     and jsonb_array_length(paragraphs) between 1 and 10 and char_length(paragraphs::text) <= 4000));
select xtal_private.school_hours_patch('public.player_notices()'::regprocedure, array[
  $o$'body',n.body,$o$,
  $n$'body',n.body,'holdSeconds',n.hold_seconds,'paragraphs',n.paragraphs,$n$]);

-- The owner's notice of 3 Nov 2026, to everyone, held for 15 seconds (lib/school-notice.ts has the same text).
insert into xtal_private.notices (user_id, title, body, hold_seconds, paragraphs, expires_at)
values (null, 'Important Notice: XTAL and School Hours',
  'XTAL is closed Monday through Friday, 7:45 AM to 2:15 PM Pacific, until an agreement is reached. Please keep XTAL out of class time and don''t try to get around school blocks or filters. Outside school hours the game stays open as usual. Full notice on the Rules page.',
  15,
  jsonb_build_array(
    'As of November 3, 2026, XTAL will be closed during school hours, 7:45 AM to 2:15 PM Pacific, Monday through Friday, until an agreement is reached.',
    'XTAL has grown quickly, and we''ve heard that it''s been showing up during the school day. We want to handle that the right way. We''re working on an arrangement that makes sense for everyone, and we''ll share updates as soon as we have them.',
    'In the meantime, we ask everyone to keep XTAL out of class time and not to try to get around any school blocks or filters.',
    'Thank you for all the support and excitement around XTAL, it truly means a lot to us. School comes first, and we want to respect the learning environment so that XTAL can stay around. Outside school hours, the game stays open as usual. We''ll keep you posted.'),
  clock_timestamp() + interval '30 days');

drop function xtal_private.school_hours_patch(regprocedure, text[]);

-- 4. The site: closed screen while closed; the status says why and when it reopens.
create or replace function public.server_site_paused() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value <> 0 from public.config where key = 'TRADING_HALTED'), true)
      or coalesce(xtal_private.market_closed_at(now()), false)
$$;
create function public.server_site_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'paused', coalesce((select value <> 0 from public.config where key = 'TRADING_HALTED'), true),
    'closed', coalesce(xtal_private.market_closed_at(now()), false),
    'reopensAt', xtal_private.market_reopens_at(now()))
$$;

do $$
declare f text;
begin
  foreach f in array array['xtal_private.market_school_day(date)', 'xtal_private.market_closed_at(timestamptz)',
                           'xtal_private.market_reopens_at(timestamptz)', 'xtal_private.market_closure_end_step(timestamptz, integer)',
                           'public.server_site_paused()', 'public.server_site_status()'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  grant execute on function public.server_site_paused(), public.server_site_status() to service_role;
  if xtal_private.check_invariants() <> '[]'::jsonb then
    raise exception 'school_hours: invariants not clean: %', xtal_private.check_invariants();
  end if;
end $$;

notify pgrst, 'reload schema';

commit;
