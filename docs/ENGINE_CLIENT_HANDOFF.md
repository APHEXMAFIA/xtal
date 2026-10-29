# Engine v2 client handoff

Ready for Claude to combine and test locally. No release is authorized by this document.

Checkout: `~/XTAL-frontend-release`, branch `codex/engine-client-v2`, based on
`APHEXMAFIA/xtal main@5f5faf31a4a3c4d92127ff80e70c75d8bbf28dd8`.
All changes are uncommitted. Backend reference: local `claude/engine-v2@2394193` in
`~/XTAL-release`. No backend-owned files were changed or copied.

User visual correction after review: straight lines connect the actual recorded points in cards and
the expanded viewer, replacing the handoff's step-after direction. Catch-up segments stay dashed;
hover values still refer to actual observations. No curve smoothing or extra data points were added.

## Implementation

- `lib/market-polling.ts`: completion-based server cadence with jitter, doubled unfocused delay,
  hidden cancellation, five-minute idle pause, immediate resume/trade checks, error backoff and
  BroadcastChannel leader election. Broadcasts are scoped to the authenticated pseudonym. A returning
  follower asks the leader for its missing delta. Browsers without BroadcastChannel show an explicit
  unavailable state rather than silently creating multiple polling tabs.
- `lib/market-store.ts`, `lib/market-state.ts`: in-place pool/me/tick updates, independent delta cursor,
  stale response rejection, rank snapshots every three minutes while visible, bounded visible-chart
  subscriptions and truncated-history reloads. Rank snapshots cannot skip unseen chart ticks.
- `lib/wire.ts`, `lib/wire-api.ts`: validated engine/chart responses and the documented leaderboard
  `sort=return|trades` contract. Counts and financial values retain integer strings/BigInt precision.
- `components/live-session.tsx`: polling lifecycle, session failures, catch-up banner persistence and
  shared market state. Catch-up storage is guarded against unavailable localStorage.
- `lib/price-chart.ts`, `components/price-graphic.tsx`, `components/live-trend.tsx`,
  `components/interactive-chart.tsx`: bounded `/chart` history, straight lines connecting recorded points, real tick versions,
  one dashed segment into catch-up points (including historical `/chart` provenance), newest-point
  550 ms tween, reduced-motion snap, animation cleanup and keyboard price/time exploration.
- `lib/trade-preview.ts`, `lib/live-display.ts`, `components/live-trade-ticket.tsx`: on-device previews
  using the existing economy library; BigInt minimum output at floor(preview × 98 / 100); exactly one
  read-only quote after SLIPPAGE, requiring another explicit confirmation. Suspension blocks trades
  with the agreed message. Unknown outcomes retain reconciliation and never automatically retry.
- Market/Inspect consumers update existing charts without data-key remounts. Own portfolio valuation
  between snapshots is labeled estimated; rank and season return remain server-supplied.
- Leaderboard supports season return and completed-trade count, with server ranks and no wealth or
  biggest-gain ranking. Most-traded ticker activity remains unavailable and hidden in live UI.
- Rules include the three requested drift/account/browser-note statements. Development review adds
  explicitly labeled chart and catch-up samples; no mock order is presented as working.

## Verification

- `npm test`: **58/58 passed**, including mocked cadence/visibility/idle/backoff, leader handoff and
  private scope, missing follower deltas, no market-change snapshot/ticks refetch, duplicate/stale
  versions, truncated visible charts, snapshot races, burst bounds, historical catch-up markers,
  blocked storage, exact minOut, one SLIPPAGE quote, suspension and reduced-motion zero tween frames.
- `npx tsc --noEmit --incremental false`: passed.
- `npm run build`: passed after the final contract updates.
- Real local browser review at **390, 768 and 1440 px** using `?preview=1&review=1`: no horizontal
  overflow observed; stepped/dashed charts and catch-up message render; keyboard graph exploration
  works; trade-count selection works at 390 px. No console warnings/errors observed in that review.
  Evidence: `docs/screenshots/engine-client-review-1440.png`. Viewport override restored.

The browser review uses development fixtures only. This checkout deliberately retains the published
backend, so its `/chart` route and new engine behavior are not available until Claude combines the
changes. No real session/trade, multi-tab browser backend integration, database migration or production
behavior was verified in this session. Unit tests cover those client transports and lifecycle paths.

## Integration and release

Combine only the frontend diff/new files with Claude's engine, chart, accounts, access-hardening and
leaderboard/provenance work. Run the full backend/frontend suite and end-to-end sessions, tab handoffs,
trade receipts/slippage, suspension and rollover against that combined local stack. Earlier chart and
backend-contract polling paragraphs are superseded by ENGINE_HANDOFF's server cadence/me rules.

Claude's 19:15 entry resolves the historical catch-up and trade-count requests; both are consumed here.
Per-ticker Most traded is a separate unapproved backend addition, not a blocker for this engine client.
Prepare one combined release for user approval. Do not release the engine alone, directly upload a
working tree, or deploy before the approved commit → APHEXMAFIA/xtal push → exact Git-source build.

No commit, push, deployment, database or account/settings change occurred during this client session.
