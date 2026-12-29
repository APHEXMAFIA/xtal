# Shared AI Activity Log (`xtal`)

A shared status log so Claude, Antigravity, and any other assistant working on this repo can see what has been done, what is uncommitted, and what comes next.

**Convention:** Append new entries at the bottom of the **Activity Log** with date, assistant name, branch, and status. Never rewrite another assistant's entry.

---

## Current Snapshot
- **Branch:** `fast-paced-trading-ui` (branched from `main` at `42263a7`)
- **Last commit:** `8e3d15f` — *Fast-paced trading UI: bigger charts, inspect trade ticket, quick presets*
- **Uncommitted files:** none (everything committed on `fast-paced-trading-ui`)
- **Live DB status:** Unchanged. No migration has been pushed to production Supabase yet.

---

## Activity Log

### 2026-12-28 — Antigravity (`fast-paced-trading-ui`)
- **Committed (`8e3d15f`):** Fast-paced pump.fun-style frontend UI updates.
  - Bigger blown-up modal chart (`clamp(320px, 52dvh, 540px)` desktop) and wider modal (`min(1260px, calc(100% - 32px))`).
  - Bigger `/inspect/[ticker]` chart (`clamp(380px, 64dvh, 720px)` desktop) with sticky live trade ticket beside it.
  - Pure `BigInt` quick-size preset buttons in `LiveTradeTicket` (`25% / 50% / Max` buy, `25% / 50% / 75% / Max` sell).
  - Wider, denser market grid (`1440px`, `repeat(auto-fill, minmax(290px, 1fr))`).
  - Verified: `npm run typecheck` passed, `npm test` **186/186 passed**, `npm run build` succeeded.
- **Prepared (uncommitted, NOT applied to Supabase):** `supabase/migrations/20261228192000_engine_crypto_speed.sql`
  - Relaxes `engine_config` CHECK constraints (`step_seconds 2..3600`, `p_jump_bps 0..9000`, `max_jump_bps 1..1500`, `poll_*_ms 1500..120000`).
  - Sets 3-second steps, ~2s client polling, 65% jump odds, 0.8%–12% jump tiers, rebases `last_step_no` and scales `quiet_gap_steps` / `max_replay_steps` to `100` (5-min quiet window).
  - Disables auto-pause (`PRICE_BAND_BPS = 0`), school-hours closure (`SCHOOL_HOURS_ENABLED = 0`), and trading/site pause (`TRADING_HALTED = 0`, `engine_enabled = true`, clears `pools.paused_until`).
  - Keeps all core math safeguards intact (zero-sum transfers, `rot_net` bands, `cash > 0`, HMAC randomness, invariant checks).
- **Detailed handoff:** `docs/handoffs/FAST_TRADING_AND_CRYPTO_ENGINE.md`

### Pending / Deferred
- Apply & verify `20261228192000_engine_crypto_speed.sql` on Supabase.
- Consider widening frontend slippage tolerance (currently 2%) if 8–12% 3-second jumps trigger frequent *"Price moved"* rejections.
- **Deferred by user:** Candlestick charts (Line / Candles toggle on expanded charts using existing timestamped observations). Do not start until the engine speed task is done.
- Push `fast-paced-trading-ui` and open a PR on GitHub when ready.
