# Chart and live-update handoff (backend → frontend), 2026-10-28

Backend status: `/chart` and the read-route speedups are implemented and tested locally, on branch
`claude/audit-1`. They're **not deployed**. The contract is in `docs/backend-contract.md` under "GET /chart" and
"Keeping prices and charts fresh". Nothing here needs changes to Claude-owned files.

## Why

Measured on a simulated full week (100 players), each open tab currently:
- polls `/market` every 5–10 s;
- after **every** change, refetches `/snapshot` and calls `/ticks` once per ticker. Rotation changes the market
  every minute, so this happens even when nobody trades;
- on load, downloads every price point of the season for all tickers: about 2.3 MB late in the week.

At 100 players that's over the Vercel Hobby limit of 1M function calls/month and the Supabase 5 GB egress
quota. See `docs/AUDIT-2026-10-28.md` F1, F2 and F4.

## What to change (Codex-owned files: `components/live-session.tsx`, chart components)

1. **Initial history:** `GET /chart?ticker=ID&minutes=<range>` for each **visible** ticker only, instead of the
   `/ticks` paging loop.
   - Map the UI ranges 10m/30m/1h to `minutes=10|30|60`. Longer views can use 1440 or 10080.
   - Refetch `/chart` when the range changes, or when `/market` says `ticks_truncated`.
2. **Incremental updates:** from `/market?since=V` when `changed: true`:
   - prices: `pools[]` (cash, coins) → `price_e8 = floor(cash × 10^8 / coins)`, using BigInt as `lib/economy.ts` does;
   - charts: append each `ticks[]` entry whose `version` is greater than that chart's last point. This makes it
     idempotent: duplicates and replays are ignored.
   - Drop points older than the window start (`now - minutes`) as time passes.
   - **Don't** call `/snapshot` or `/ticks` for these changes.
3. **Call `/snapshot` only:**
   - right after the player's own confirmed trade (immediately);
   - on season id or status change;
   - on tab return;
   - otherwise at most once per 60 s while visible.

   Between snapshots, portfolio value may use `liquidationValue()` from `lib/economy.ts`, labeled as an estimate.
4. **Stale responses:** keep the highest version applied. Discard any `/market`, `/chart` or `/snapshot` response
   whose version (`market.version`, `chart.market_version`, `snapshot.version`) is lower. Abort in-flight
   requests on unmount or range change, which you already do for snapshots.
5. **Poll cadence:**
   - 5 s while active; **15 s** (was 10 s) after 60 s idle; none while hidden;
   - one immediate poll on `visibilitychange` back to visible;
   - keep the 0–1 s jitter.
6. **Quotes:** debounce amount input (~300 ms) and abort the previous quote request when a new one starts.
   Quotes are 0.07 ms in the database, so this is about request count, not database cost.

## Smooth rendering

- **Update, don't remount:** update the existing chart instance or path in place. Don't key the chart on data,
  and don't recreate it when new points arrive.
- **Bursts:** coalesce updates into one `requestAnimationFrame`.
- **Stable axes:**
  - the x-axis is the fixed window `[now - minutes, now]`, advancing smoothly;
  - the y-axis is padded min/max with hysteresis: only rescale when a point leaves the padded band, or every
    ~10 s, to avoid jitter.
- **Between known points:**
  - draw a **step-after** line: the price holds until the next change, which is what really happens in the pool;
  - for the newest segment, you may extend the last price horizontally to "now";
  - don't draw curves that suggest prices that never existed;
  - you may ease the line from its old shape to its new one over ≤250 ms, but the latest price label must show
    the exact current value immediately.
- **Never animate money:** don't animate balances, cash or holdings toward new values. Show the authoritative
  number.
- **Hidden tabs:** stop the animation frame loop and polling. On return, poll once and redraw.
- **Reduced motion:** with `prefers-reduced-motion: reduce`, skip the line easing and the axis sliding; update
  instantly.

## Expected effect (calculation, not a measurement)

Per open tab per minute, 4 tickers:

| | Active | Idle |
|---|---|---|
| Today | ~16 function calls (11 polls + 1 snapshot + 4 ticks) | ~10.7 |
| After | ~12 (11 polls + ≤1 snapshot) | ~5 (4 polls + 1 snapshot) |

Chart load data drops from up to ~2.3 MB to ~12 KB (4 × 3 KB at 60 min). If the user also approves decision D5
(public, CDN-cached `/market` and `/chart`), polls stop counting as function calls almost entirely.

## Tests to add (frontend)

- Appending duplicate or older ticks leaves the chart unchanged.
- A stale `/market` or `/snapshot` response doesn't overwrite newer state.
- No `/ticks` or `/snapshot` request fires after a market-only change (mock transport).
- `ticks_truncated` triggers exactly one `/chart` refetch per visible ticker.
- Hidden tab: no timers fire; returning polls once.
- Reduced motion: no easing timers.
