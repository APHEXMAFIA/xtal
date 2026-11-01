# XTAL market representation: audit and fixes

Prepared locally on `codex/frontend-launch-verification`, based on `02f0d6e0243302428bf7ff242eb1b6ea247b63ad` plus the pending frontend work. Exact source hashes are in `FRONTEND_VERIFICATION_MANIFEST.json`. Other worktrees and prior changes are preserved. No backend, economic rule, database, production configuration or deployment was changed.

## Confirmed mismatches and causes

1. **New percentage with delayed geometry.** `PriceGraphic` stored previous geometry in React state and updated it in an effect, tweening the newest point over 550 ms. Its parent had already rendered the new percentage and direction class. Removed that independent state/tween: the graph now uses current recorded points in the same render as the return.
2. **Season return beside a window chart.** Both percentage and line fell back to season return while range history was absent. A ticker can be positive since season start but negative over ten minutes. Live views now wait for the selected window instead of substituting another metric.
3. **Partial history treated as the full window.** An earlier implementation used the first observation inside the window when a window-start reference was missing. It now requires an actual held-price reference at or before the boundary. Newly created tickers without a full-window reference show unavailable rather than a made-up full-window percentage.
4. **Fresh pool price with a missing chart delta.** The old percentage could use a new current price even though the graph ended at an older recorded price. The shared range model detects this disagreement, shows an updating state and withholds both numeric return and stale geometry until history agrees. One bounded `/chart` repair per watched window/version recovers the gap; it never constructs a historical tick from a pool value.
5. **A chart can arrive ahead of the snapshot.** A newer chart watermark now asks the existing polling leader for an immediate delta, rather than waiting another complete cadence with mismatched state.
6. **Account metric freshness.** Portfolio season return/rank remain authoritative snapshot fields while live portfolio valuation can be an explicitly labeled estimate. The stale snapshot fields are now labeled as such when incremental valuations are active. Holdings chart headings identify their fixed past-hour range.

Initial suspicion that an open dialog held a stale ticker object did **not** reproduce in the current source: `TradingApp` already looks up the current ticker by ID. That behavior was preserved and exercised through live modal updates. The older dirty `~/XTAL` tree was not used as the release client.

## One exact rule for percentage and colour

For a selected interval ending at the server's timestamp:

- Reference: the last recorded price in effect at or before `server_time - range`.
- Current endpoint: the last recorded window price, which must agree exactly with the current server pool price before the return is shown.
- Display basis points: `((current_e8 - reference_e8) * 10000n) / reference_e8`, using BigInt division truncated toward zero.
- Format: signed percentage with two decimals. Positive displayed basis points are green; negative are red; zero is neutral gray. Sub-basis-point changes display `0.00%` without a sign and use neutral treatment, including tiny negative changes. There is no negative zero.
- Missing history/reference, zero reference, errors and incomplete updates do not produce a numeric range return. Loading, insufficient-history and updating states identify the issue.

The same `useTickerRange` / `marketRangeView` model supplies percentage and chart direction on cards, ticker dialogs, Inspect and holding-price charts. Range/ticker switching cannot reuse another key's return. No latest-tick indicator was added.

**Range return and latest movement are different:** 100 → 110 → 106 is **+6.00%**, green for that range, even though the newest update fell. Conversely, 100 → 90 → 94 is **−6.00%**, red, even though the newest update rose. The whole chart's colour describes the selected interval; it is not a per-segment direction signal.

## Data path and meanings

| Value | Source and meaning |
|---|---|
| Spot price | Snapshot `price_e8`, then the approved exact pool ratio `floor(cash * 10^8 / coins)` from `/market` pools. Scale 4 in XT; visible spot prices round to two decimals without changing atoms. |
| Historical reference | `/chart` bounded window anchor/observations; the backend carries the price in effect at `from`. The client retains real observations and only clips geometry at the visible boundary. |
| Selected-range return | Presentation derivation above. Backend `change_bps` describes the season and is not substituted for it. |
| Execution result | Server trade receipt, cash/coins and fee fields. These are not the displayed spot quote. No new average-execution-price field was introduced. |
| Portfolio return/rank | Server `pct_return_bps` / `rank`, refreshed on the existing snapshot schedule and identified as the last snapshot after deltas. They are not ticker price changes. |
| Holding liquidation/portfolio value | Existing backend snapshot values, or the existing explicitly labeled parity-helper estimate between snapshots. This pass adds no financial settlement or competing balance calculation. |
| Leaderboard return/trade count | Existing server-ranked season fields, never derived from chart direction or spot prices. |

Serialization/runtime validation, MarketStore version checks, chart cache keys, tick deduplication, truncation repair, BroadcastChannel election and hidden/idle behavior remain in the path. No `/snapshot` or `/ticks` refetch is added for ordinary changes. A missing endpoint can trigger a bounded visible `/chart` repair; a chart ahead of prices can trigger one leader delta request.

Chart lines connect recorded observations and preserve dashed catch-up provenance. No interpolation creates intermediate price values or timestamps. Existing graph nodes remain in place for normal updates; missing/incoherent data intentionally shows an updating state. The removed tween also means reduced-motion users and ordinary users get the same immediate recorded-data geometry.

## Verification

All new browser checks use synthetic mocked API responses against the real built Next.js app in installed Chrome. They are not authenticated backend integration or production evidence. Test servers have loopback-only placeholder backend configuration and process-local test clocks. No system or production clock is changed.

- Deterministic unit cases: exact +4%, −4%, zero; latest-down/range-positive and latest-up/range-negative; repeated baseline crossings; tiny positive/negative changes; missing/short history; zero reference; price/history disagreement; bounded missing-delta repair with no financial snapshot/ticks reads.
- Existing unit coverage retained: duplicate/out-of-order/stale market and chart responses, delayed history, reconnect gap replay, one polling leader, integer precision, trade recovery and reduced motion.
- Chrome assertions at 390, 768 and 1440: actual signed text and computed SVG green/red/gray; updates through several jumps/falls; retained SVG node identity; simultaneous card/dialog consistency; range changes with pending history; ticker changes with pending history; missing-delta updating state and repair. Existing browser cases additionally cover reconnect, multiple tabs, keyboard, navigation and trade recovery.
- Account-render regression: server Portfolio return remains +1.23% while the ticker window shows +4.00%, with the snapshot source label preserved.

Commands: `npm test`, `npx tsc --noEmit --incremental false`, `npx next build`, `git diff --check`, `npx playwright test -c tests/browser/playwright.config.ts`.

Final results: **111/111 unit tests**, **54/54 Chrome browser checks** (18 cases at each of 390/768/1440 px, 53.7 seconds), TypeScript, production build and whitespace checks all passed. Mobile and desktop graph screenshots were visually inspected. Local synthetic review: `http://127.0.0.1:3201/?preview=1&review=1`; opening was requested in Codex. Port 3200 belongs to the separate backend checkout and was left untouched. JSON and synthetic screenshots are under Git-ignored `test-results/frontend-launch-results.json` and `test-results/frontend-launch/`.

## Backend handoff and limits

No confirmed backend price-formula defect was established by this local frontend pass. Claude should confirm these existing contract guarantees on the combined candidate:

1. Every market response supplies authoritative `server_time`, cadence and coherent version. Changed pools and per-ticker ticks must refer to the same captured state; a missing delta must be marked truncated.
2. `/chart` includes a held-price anchor when one exists, ordered/deduplicated versions, correct ticker/season/range, and the current price at its watermark. If a ticker is younger than the range, do not invent a pre-creation reference.
3. Reconcile older contradictory documentation that still suggests fixed snapshot/ticks loops or `/ticks` after truncation. Current client follows the agreed `poll_ms`, `me` and `/chart` contract.
4. Live update latency before the response arrives is bounded by server polling cadence, focus state, idle pause and engine generation. This pass removes client rendering delay and requests corrective deltas for gaps; it does not silently increase polling or alter the engine.

**NOT VERIFIED:** authenticated live market values, real engine/trade timing, current combined backend/frontend operation, other browsers, physical touch devices and assistive technology. No production account or order was used. The separate server-idempotency and launch-readiness blockers remain in the release packet; this graph fix does not close them.
