-- Crypto-speed / high-volatility preset for XTAL market engine.
-- Keeps all zero-sum accounting, HMAC randomness, and invariant checks intact.
-- IMPORTANT: review PRICE_BAND_BPS (25% / 5-min auto-pause) and frontend 2% slippage
-- tolerance before applying, since large 3-second jumps can trip both quickly.

begin;

-- 1. Relax safety CHECK constraints while keeping firm upper/lower bounds.
alter table xtal_private.engine_config
  drop constraint engine_config_step_seconds_check,
  drop constraint engine_config_p_jump_bps_check,
  drop constraint engine_config_ah_p_jump_bps_check,
  drop constraint engine_config_max_jump_bps_check,
  drop constraint engine_config_poll_peak_ms_check,
  drop constraint engine_config_poll_normal_ms_check,
  drop constraint engine_config_poll_after_hours_ms_check,
  drop constraint engine_config_poll_quiet_ms_check;

alter table xtal_private.engine_config
  add constraint engine_config_step_seconds_check check (step_seconds between 2 and 3600),
  add constraint engine_config_p_jump_bps_check check (p_jump_bps between 0 and 9000),
  add constraint engine_config_ah_p_jump_bps_check check (ah_p_jump_bps between 0 and 9000),
  add constraint engine_config_max_jump_bps_check check (max_jump_bps between 1 and 1500),
  add constraint engine_config_poll_peak_ms_check check (poll_peak_ms between 1500 and 120000),
  add constraint engine_config_poll_normal_ms_check check (poll_normal_ms between 1500 and 120000),
  add constraint engine_config_poll_after_hours_ms_check check (poll_after_hours_ms between 1500 and 120000),
  add constraint engine_config_poll_quiet_ms_check check (poll_quiet_ms between 1500 and 120000);

-- 2. Apply fast-paced crypto preset (3s steps, big jumps & drops, ~2s client polling).
--    Scale quiet_gap_steps / max_replay_steps together to preserve the 5-minute quiet window (100 * 3s = 300s).
update xtal_private.engine_config
set
  engine_enabled = true,
  step_seconds = 3,
  p_jump_bps = 6500,
  ah_every_steps = 1,
  ah_p_jump_bps = 5000,
  max_jump_bps = 1200,
  tiers = '[[35,80,220],[35,220,480],[20,480,800],[10,800,1200]]'::jsonb,
  ah_tiers = '[[45,50,150],[35,150,350],[20,350,650]]'::jsonb,
  quiet_gap_steps = 100,
  max_replay_steps = 100,
  events_per_coin = 2,
  events_min = 6,
  events_max = 8,
  event_warn_minutes = 2,
  poll_peak_ms = 2000,
  poll_normal_ms = 2500,
  poll_after_hours_ms = 3000,
  poll_quiet_ms = 3000,
  swing_anchor_since_step = floor(extract(epoch from now()) / 3)::bigint,
  swing_event_since_step = floor(extract(epoch from now()) / 3)::bigint,
  updated_at = now()
where true;

-- 3. Rebase last_step_no to the new 3-second clock so switching never looks like a gap.
update xtal_private.market_state
set last_step_no = floor(extract(epoch from now()) / 3)::bigint
where true;

-- 4. Disable auto-pause (price band), school-hours closure, and any site/trading pause so play runs nonstop.
update public.config set value = 0, updated_at = now() where key in ('PRICE_BAND_BPS', 'SCHOOL_HOURS_ENABLED', 'TRADING_HALTED');
update public.pools set paused_until = null where paused_until is not null;

commit;
