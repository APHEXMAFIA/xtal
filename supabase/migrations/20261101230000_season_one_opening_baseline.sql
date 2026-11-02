-- Season One opening prices (OPTIONAL, needs the owner's approval before production).
--
-- Problem: the new season is seeded at the reset (Sunday 6:01 PM Los Angeles) and nobody can poll the market until
-- admission starts (Monday 7:00 AM), so the first player's poll sees a 13-hour gap and the engine applies ONE catch-up
-- move (engine v4: up to 20%, toward the round's targets). Rehearsed on 400 synthetic openings: the median coin moved
-- 10-16% and the 90th percentile hit the 20% cap, so the opening prices would not be the seeded 24 / 4 / 15 / 52 XT.
--
-- Fix: when the admission job is about to admit the very first player, start the engine clock at "now" so the overnight
-- gap is not replayed. The move is guarded so it can never touch a market that has started: it does nothing once anyone
-- is admitted, once any trade exists, or once the engine has moved a pool in the open season. It writes no ledger rows,
-- changes no pool, wallet or holding, and is safe to repeat. Engine behaviour after the opening is unchanged.
create function xtal_private.launch_market_baseline() returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_season bigint; v_step integer; v_n integer;
begin
  perform pg_advisory_xact_lock(xtal_private.engine_lock_key());
  if not xtal_private.launch_season_ready() then return false; end if;
  select id into v_season from public.seasons where status = 'open';
  if v_season is null then return false; end if;
  if exists (select 1 from xtal_private.launch_queue where admitted_at is not null) then return false; end if;
  if exists (select 1 from public.ledger where season_id = v_season and type in ('buy', 'sell', 'engine', 'engine_catchup')) then return false; end if;
  select step_seconds into v_step from xtal_private.engine_config;
  update xtal_private.market_state
     set last_step_no = floor(extract(epoch from now()) / v_step)::bigint, last_step_at = now(), last_catchup = null
   where season_id = v_season;
  get diagnostics v_n = row_count;
  return v_n = 1;
end $$;
revoke all on function xtal_private.launch_market_baseline() from public, anon, authenticated, service_role;

-- Call it from the admission job, before the first batch is recorded (anchor must match exactly once; the launch
-- instant literal in the function is left as it is).
do $$ declare d text;
  a text := $o$  if exists(select 1 from xtal_private.launch_queue where admitted_at >= date_trunc('minute', now())) then return 0; end if;
$o$;
begin
  select pg_get_functiondef('xtal_private.admit_launch_batch()'::regprocedure) into d;
  if position(a in d) = 0 or position(a in substr(d, position(a in d) + 1)) > 0 then
    raise exception 'unexpected admit_launch_batch body';
  end if;
  execute replace(d, a, a || $n$  -- First admission only: the market starts at its seeded prices instead of replaying the overnight gap.
  perform xtal_private.launch_market_baseline();
$n$);
end $$;
