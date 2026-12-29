-- Back to the 15-second market as it was before fast_market_on.sql. Moves already summed stay counted.
begin;
select set_config('lock_timeout', '3s', true);
select xtal_private.admin_set_step_seconds(15);

update xtal_private.engine_config set
  sum_moves = false,
  calm_p_jump_bps = 700, p_jump_bps = 1500, busy_p_jump_bps = 6000, ah_p_jump_bps = 1250,
  ah_every_steps = 1,
  tiers = '[[40,20,60],[32,60,150],[20,150,250],[8,250,400]]',
  ah_tiers = '[[75,10,40],[25,40,120]]',
  p_bias_bps = 5500, mood_bias_bps = 500,
  swing_gain_up = 1.5, swing_gain_down = 3.5, swing_boost = 1,
  poll_normal_ms = 15000, poll_quiet_ms = 15000, poll_peak_ms = 5000, poll_after_hours_ms = 45000,
  updated_at = now()
where true;

select cron.schedule('xtal-engine', '15 seconds', $c$set statement_timeout = '10s'; select xtal_private.engine_tick()$c$)
 where exists (select 1 from cron.job where jobname = 'xtal-season-clock');
commit;
