# Handoff: Fast-Paced Trading UI & Crypto-Speed Engine

Date: 2026-12-28  
Branch: `fast-paced-trading-ui` (branched from `main` at `42263a7`)

This file summarizes the UI changes already committed on this branch and the Supabase engine migration prepared for review so Claude can pick up cleanly.

---

## 1. Completed & Committed: Fast-Paced Trading UI (`8e3d15f`)

Goal: Make XTAL feel faster and more pump.fun-like, with bigger blown-up charts and instant order sizing, while keeping exact `BigInt` math, one-press trading (`Buy now` / `Sell now`), and existing test contracts intact.

### Files Changed
- **`lib/trade-ui.ts`**
  - Added `buyPresetAtoms(snapshot, tickerId, percent)` (pure `BigInt`, capped at `max_trade_cash`).
  - Added `sellPresetAtoms(heldCoins, percent)` (pure `BigInt`).
- **`components/live-trade-ticket.tsx`**
  - Added quick-size preset buttons under the amount input:
    - Buy: `25%`, `50%`, `Max`
    - Sell: `25%`, `50%`, `75%`, `Max` (kept existing `Use all` / `Use trade limit` shortcuts)
  - Tightened trade ticket spacing (`Min`/`Max` inline row, `48px` primary button).
- **`components/ticker-preview.tsx`**
  - Added compact `.chart-area-head` with live price/change on the left and a **Full screen ↗** button on the right.
- **`components/inspect-ticker.tsx`**
  - Added side-by-side `.inspect-terminal` layout when connected: expanded chart on the left, sticky `<LiveTradeTicket>` on the right.
- **`app/globals.css`**
  - Widened `.market-page-header`, `.market-toolbar`, and `.ticker-grid` from `960px` to `1440px` (`repeat(auto-fill, minmax(290px, 1fr))`, `14px` gap).
  - Widened `.ticker-dialog` to `min(1260px, calc(100% - 32px))` with `minmax(0, 1fr) 360px` body.
  - Enlarged `.ticker-dialog .trend.large` to `clamp(320px, 52dvh, 540px)` (mobile: `clamp(230px, 36dvh, 320px)`).
  - Enlarged `.inspect-chart .trend.large` to `clamp(380px, 64dvh, 720px)` (mobile: `clamp(280px, 48dvh, 420px)`).
  - Defined `--border` and `--surface-muted` in `:root` and `html[data-after-hours]`.
  - Added `tabular-nums` for prices/readouts/badges and styled `.trade-presets` for both light and after-hours dark mode.
- **`tests/trade-ui.test.ts`**
  - Added unit tests for `buyPresetAtoms` and `sellPresetAtoms`.

### Verification (passed before commit)
- `npm run typecheck` (`tsc --noEmit`): passed
- `npm test` (`tsx --test tests/*.test.ts`): **186/186 passed**
- `npm run build` (Next.js 16.5.3 Turbopack): succeeded

---

## 2. Prepared (Uncommitted, NOT Yet Applied to Supabase): Crypto-Speed Engine Migration

File: `supabase/migrations/20261228192000_engine_crypto_speed.sql`

> **Status:** Written locally only. Has **not** been applied to the live Supabase database yet, and is **not** committed yet.

### What It Does
1. Relaxes `CHECK` constraints on `xtal_private.engine_config` (while keeping upper/lower bounds):
   - `step_seconds`: `between 2 and 3600` (was `5..3600`)
   - `p_jump_bps` / `ah_p_jump_bps`: `between 0 and 9000` (was `0..5000`)
   - `max_jump_bps`: `between 1 and 1500` (was `1..400`)
   - `poll_peak_ms` / `poll_normal_ms` / `poll_after_hours_ms` / `poll_quiet_ms`: `between 1500 and 120000` (was `3000..120000`)
2. Applies crypto-speed preset:
   - `engine_enabled = true`
   - `step_seconds = 3`
   - `p_jump_bps = 6500`, `ah_every_steps = 1`, `ah_p_jump_bps = 5000`
   - `max_jump_bps = 1200`
   - `tiers = [[35,80,220],[35,220,480],[20,480,800],[10,800,1200]]`
   - `ah_tiers = [[45,50,150],[35,150,350],[20,350,650]]`
   - `quiet_gap_steps = 100`, `max_replay_steps = 100` (keeps 5-minute quiet window: `100 * 3s = 300s`)
   - `events_per_coin = 2`, `events_min = 6`, `events_max = 8`, `event_warn_minutes = 2`
   - `poll_peak_ms = 2000`, `poll_normal_ms = 2500`, `poll_after_hours_ms = 3000`, `poll_quiet_ms = 3000`
   - Rebases `swing_anchor_since_step`, `swing_event_since_step`, and `xtal_private.market_state.last_step_no` to `floor(extract(epoch from now()) / 3)` in the same transaction.
3. Disables pauses so trading runs nonstop:
   - `PRICE_BAND_BPS = 0` (disables per-coin 25%/5-min auto-pause)
   - `SCHOOL_HOURS_ENABLED = 0` (disables school-hours closure)
   - `TRADING_HALTED = 0` (clears site/trading pause)
   - `update public.pools set paused_until = null where paused_until is not null;`

Core safeguards preserved: zero-sum pool transfers, `rot_net` bands (`-65%` / `+130%`), `cash > 0`, HMAC randomness, and invariant checks.

---

## 3. Open Follow-Ups for Claude / Next Steps
- **Apply & verify migration** on Supabase (test/check `price_ticks` growth and poll volume if player count grows).
- **Slippage tolerance:** Frontend one-press trading currently rejects orders if price moves > 2%. With 8–12% 3-second jumps, consider widening slippage tolerance (e.g., 5–10%) so orders don't constantly reject with *"Price moved."*
- **Candlestick charts (deferred by user):** User asked about adding a Line / Candles toggle to visualize fast up/down runs like a crypto chart, and explicitly asked to hold off until the engine speed task is finished. Can be built purely in the frontend from existing timestamped observations.
- **Push / PR:** Branch `fast-paced-trading-ui` has not been pushed to GitHub yet.
