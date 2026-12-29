# Shared AI Activity Log (`xtal`)

A shared status log so Claude, Antigravity, and any other assistant working on this repo can see what has been done, what is live in Supabase, and what comes next.

**Convention:** Append new entries at the bottom of the **Activity Log** with date, assistant name, branch, and status. Never rewrite another assistant's entry.

---

## Live Supabase State (`nabjcpynsvmafijknawd`, Season 12)
Everything below is **LIVE** in production Postgres as of 2026-12-28:

- **Engine cadence & polling (`xtal_private.engine_config`):**
  - `engine_enabled = true`, `step_seconds = 3` (relaxed CHECK: `2..3600`)
  - `poll_peak_ms = 2000`, `poll_normal_ms = 2500`, `poll_after_hours_ms = 3000`, `poll_quiet_ms = 3000` (relaxed CHECK: `1500..120000`)
  - `quiet_gap_steps = 100`, `max_replay_steps = 100` (5-min quiet window, `last_step_no` rebased)
  - `p_jump_bps = 6500` (CHECK `0..9000`), `calm_p_jump_bps = 4500`, `busy_p_jump_bps = 8500`, `ah_every_steps = 1`, `ah_p_jump_bps = 5000`
- **Tuned for organic crypto waves (no seismograph / Bart Simpson):**
  - `max_jump_bps = 400` (4% cap per single 3s tick; relaxed CHECK still allows up to `1500`)
  - `tiers = [[50,15,55],[30,55,130],[15,130,240],[5,240,400]]`
  - `ah_tiers = [[55,15,50],[30,50,110],[15,110,220]]`
  - `p_bias_bps = 6000`, `ah_p_bias_bps = 5800`, `edge_pull = 0.12`
  - `swing_gain_up = 0.8`, `swing_gain_down = 0.9`, `swing_boost = 0.2`
- **Pauses disabled (`public.config`):**
  - `PRICE_BAND_BPS = 0` (no per-coin auto-pause)
  - `SCHOOL_HOURS_ENABLED = 0` (open 24/7)
  - `TRADING_HALTED = 0` (unpaused)
- **Big-move events (every 5 minutes, 24/7, completely unannounced):**
  - `xtal_private.engine_day_events` updated to generate 288 5-minute slots/day (1.5–3.5 min duration, 10%–25% move, 50/50 up/down, random approved coin).
  - `xtal_private.engine_event_flags()` replaced to always return `'[]'::jsonb` and `event_warn_minutes = 0` so no warning or active badges ever show.
- **Live tickers (14 total in Season 12, each seeded with `150000` = `1,500.00 XT`):**
  - Existing: `XTAL`, `ROGUE`, `APHEX`, `LOSI`
  - Added (IDs 44–53): `VORT` (7.50 XT), `FROG` (2.25 XT), `NOVA` (38.00 XT), `DUST` (0.85 XT), `RUGX` (11.40 XT), `ZAP` (19.75 XT), `CRAB` (4.60 XT), `MARS` (64.00 XT), `GLCH` (14.20 XT), `WHAL` (47.50 XT)
  - Each has matching `public.pools` row, `public.ledger` `type='seed'` row, and automatic `pools_price_tick` tick.

---

## Activity Log

### 2026-12-28 — Antigravity
- Earlier local UI branch `fast-paced-trading-ui` (`8e3d15f`, `8b7df1b`) was based on `42263a7` and superseded by Claude's PR #16 (`b7abc4e` on `main`) and PR #17 (`claude/meme-speed`). Not pushed over `main`.
- Applied and verified live Supabase changes listed above on `nabjcpynsvmafijknawd`.
- Note: PR #17 (`claude/meme-speed`) should be checked against the live `engine_config` / `engine_day_events` / `engine_event_flags` state above before merging any DB migrations so changes don't overwrite each other.
