-- Puts today's market back: poll-driven, 15 s steps, the old settings and the old function texts. One transaction.
-- Money is untouched: what engine_flow holds is written into the ledger (one engine row per coin and hour), so every
-- check still adds up. Not restored: the thinned price ticks (charts and weekly candles read the same either way).
begin;
select set_config('lock_timeout', '5s', true);

do $$
declare r record;
begin
  if to_regclass('xtal_private.nonstop_backup') is null then
    raise exception 'nonstop revert: not applied';
  end if;
  -- Refuse to overwrite a later change to one of these functions.
  for r in select key, new_md5 from xtal_private.nonstop_backup where key <> 'engine_config' loop
    if (select md5(prosrc) from pg_proc where oid = to_regprocedure(r.key)) is distinct from r.new_md5 then
      raise exception 'nonstop revert: % was changed after apply.sql; merge by hand', r.key;
    end if;
  end loop;
end $$;

select pg_advisory_xact_lock(xtal_private.season_lock_key());
select pg_advisory_xact_lock(xtal_private.engine_lock_key());

-- 1. Stop the jobs.
delete from cron.job_run_details where jobid in (select jobid from cron.job where jobname = 'xtal-engine');
do $$
declare r record;
begin
  for r in select jobname from cron.job where jobname in ('xtal-engine', 'xtal-thin') loop
    perform cron.unschedule(r.jobname);
  end loop;
end $$;

-- 2. Back to the old step length (converts the step baseline and the since-steps).
select xtal_private.admin_set_step_seconds(
  (select (value::jsonb ->> 'step_seconds')::integer from xtal_private.nonstop_backup where key = 'engine_config'));

-- 3. The old settings: exactly the columns apply.sql changed.
update xtal_private.engine_config c set
  p_jump_bps = o.p_jump_bps, calm_p_jump_bps = o.calm_p_jump_bps, busy_p_jump_bps = o.busy_p_jump_bps,
  ah_p_jump_bps = o.ah_p_jump_bps, ah_every_steps = o.ah_every_steps,
  quiet_gap_steps = o.quiet_gap_steps, max_replay_steps = o.max_replay_steps,
  tiers = o.tiers, ah_tiers = o.ah_tiers,
  swing_gain_up = o.swing_gain_up, swing_gain_down = o.swing_gain_down, swing_boost = o.swing_boost,
  swing_sigma = o.swing_sigma,
  poll_normal_ms = o.poll_normal_ms, poll_quiet_ms = o.poll_quiet_ms, poll_peak_ms = o.poll_peak_ms,
  poll_after_hours_ms = o.poll_after_hours_ms,
  updated_at = now()
  from jsonb_populate_record(null::xtal_private.engine_config,
         (select value::jsonb from xtal_private.nonstop_backup where key = 'engine_config')) o
 where c.id;

-- 4. Fold the flow into the ledger. Every hour sums to zero across coins, so each gets one step number; jump_idx 100
--    cannot collide with the engine's own rows.
insert into public.ledger (season_id, ticker_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta,
                           step_no, jump_idx)
select season_id, ticker_id, 'engine', 0, 0, 0, delta, 0, step_no, 100
  from (select f.season_id, f.ticker_id, f.delta,
               max(f.last_step_no) over (partition by f.season_id, f.hour) as step_no, f.hour
          from xtal_private.engine_flow f) x
 where delta <> 0;

-- 5. The old functions, then remove what apply.sql added.
do $$
declare r record;
begin
  for r in select value from xtal_private.nonstop_backup where key <> 'engine_config' loop
    execute r.value;
  end loop;
end $$;
drop function xtal_private.engine_tick();
drop function xtal_private.thin_price_ticks(timestamptz);
drop function xtal_private.admin_set_step_seconds(integer);
drop table xtal_private.engine_flow;
drop table xtal_private.nonstop_backup;

do $$
declare v jsonb := xtal_private.check_invariants();
begin
  if jsonb_array_length(v) > 0 then raise exception 'nonstop revert: invariants failed %', v; end if;
end $$;

commit;
