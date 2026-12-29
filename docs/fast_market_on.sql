-- Switches the fast market on (needs migration 20261228060000_fast_market_storage.sql). Undo: fast_market_off.sql.
-- 5-second steps, a move for about half the coins each step, bigger bursts, 5-second screen updates, and routine
-- engine moves summed per hour so the database does not grow with them.
begin;
select set_config('lock_timeout', '3s', true);
select xtal_private.admin_set_step_seconds(5);

update xtal_private.engine_config set
  sum_moves = true,
  calm_p_jump_bps = 3000, p_jump_bps = 5000, busy_p_jump_bps = 8000, ah_p_jump_bps = 4000,
  ah_every_steps = 1,
  -- [weight, from, to] in hundredths of a percent: mostly small ticks, now and then a burst of up to 4%
  tiers = '[[50,15,50],[30,50,120],[15,120,250],[5,250,400]]',
  ah_tiers = '[[75,10,30],[25,30,90]]',
  -- far more moves per hour, so much less lean upwards and a gentler pull towards the hidden targets
  p_bias_bps = 5100, mood_bias_bps = 200,
  swing_gain_up = 0.6, swing_gain_down = 1.4, swing_boost = 0.6,
  poll_normal_ms = 5000, poll_quiet_ms = 5000, poll_peak_ms = 5000, poll_after_hours_ms = 5000,
  updated_at = now()
where true;

-- Same job, run every 5 seconds (only where the jobs are on).
select cron.schedule('xtal-engine', '5 seconds', $c$set statement_timeout = '10s'; select xtal_private.engine_tick()$c$)
 where exists (select 1 from cron.job where jobname = 'xtal-season-clock');

do $$
declare v jsonb := xtal_private.check_invariants();
begin
  if jsonb_array_length(v) > 0 then raise exception 'invariants failed %', v; end if;
end $$;
commit;
