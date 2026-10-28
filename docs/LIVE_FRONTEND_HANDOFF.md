# Current frontend ready for combined release

Worktree: `~/XTAL`, branch `codex/frontend-v1`. Uncommitted; no new commit was approved or made. Preserve all current Profile, Settings, brand, card and inspect work when making the release. This handoff supersedes earlier frontend documents saying all live data is unconnected.

## Implemented against the written v1 contract

Accepted `XTAL-integration/docs/backend-contract.md`, including Claude's 2026-10-27 22:05 ticker-field clarification, and `docs/JOIN_HANDOFF.md`. No undocumented endpoints or fields were introduced.

- `lib/wire.ts`, `lib/wire-api.ts`: frontend wire types, response validation, same-origin HttpOnly-cookie requests, 15-second request timeout, explicit session-expiry handling. Internal-address identities fail validation and never render. Earlier proposed `lib/api.ts` and `lib/contracts.ts` remain inactive for network wiring; their Amount display type is still used by existing formatting/fixture tests.
- `components/live-session.tsx`: normal Market and Inspect read `/snapshot`; poll `/market?since=` at 5 seconds active or 10 seconds idle plus jitter, pause while hidden, poll on return. A changed market or season triggers an authoritative snapshot refresh. Failed refresh pauses trading. History restoration clears the displayed snapshot and revalidates.
- Charts backfill `/ticks` with version cursors, including pagination beyond 2000 rows, and read further ticks after snapshot changes. The 10/30/60-minute windows use actual timestamps. Display price ratios and normalized SVG coordinates use BigInt before converting only bounded chart geometry to Number. This is not economy or portfolio arithmetic. Empty/failed history has explicit text. History has a conservative 60,000-row pagination ceiling per ticker; hitting it shows unavailable instead of a partial chart.
- Current prices, season changes, ranks, returns, balances, full-position liquidation values and trade caps remain server-authoritative. Market changes trigger fresh snapshots rather than importing the backend-owned economy module. Cash is scale 2 in XT, coins scale 6, price_e8 displays at scale 4. Seed values are validated but never used to calculate returns locally.
- `components/live-views.tsx`: live Portfolio, season-selectable `/leaderboard` and own `/trades`, with loading, empty, error and retry states. No other player's balances or holdings are shown.
- `components/live-trade-ticket.tsx`: separate Buy and Sell values. Whole-unit saved Buy defaults become cash atoms at scale 2; no default reaches Sell. Live entry supports up to 2 cash decimals or 6 coin decimals without floating point. Get quote only calls `/quote`. Confirm buy/sell sends `/trade` once, with `minOut` bound to the exact quote/side/amount/ticker/season. Editing or market-version changes invalidate the quote. Only validated execution responses produce a receipt result; snapshots refresh after success. No optimistic balance changes or invented fee calculation.
- Unknown execution outcomes are never retried automatically. The shared Market session blocks new trades, retains the last receipt baseline, and offers a read-only receipt check. No newer receipt is not treated as proof of failure. New receipts are shown by ID with a request to review Trades and an explicit acknowledgement before enabling new orders. This in-memory safeguard lasts for the current Market session; it is not backend idempotency and does not survive a full reload.
- `components/live-account.tsx`: authenticated `/profile` data maps to the existing Profile display, with real `/sign-out` and session-expiry replacement navigation. Settings is gated by `/profile` and its browser-local storage uses the verified, unique, read-only session username, with provider remounting on identity change. These preferences authorize nothing; no user ID is sent for profile authorization.
- Auth default fetch is now wrapped so browsers never call native fetch with the adapter as its receiver. The exact regression from Claude is included. Sign-in accepts only the optional Profile return path. Join handles initial and subsequent hash navigation and immediately clears the address. Every submitted join error stays generic.
- Popular is hidden in preview and live views pending an agreed ranking contract. Required price-drift disclosure appears on the live Market and `/rules`. Sidebar order stays Market, Portfolio, Leaderboard, Trades, Friends. Friends remains explicitly unfinished.
- Existing development fixtures are loaded only by development `preview=1` branches. No fallback to fixtures on a live failure. Demo remains clearly labeled.

## Verification completed here

- 36 unit/render tests passed, including the unbound-fetch regression, exact large integer formatting/conversion, documented wire validation, authoritative change formatting, timestamp windows, quote/minOut binding, mismatched execution rejection, concurrent auth suppression, unknown outcomes without automatic retry, session-error classification, open-redirect rejection, live portfolio rendering and stale/uncertain trade controls.
- TypeScript passed and production build passed after final source changes.
- 119 real-browser regression assertions passed: Market 42, Inspect 18, Profile 25, Settings 34. Updated checks expect hidden Popular and real normal-mode account requests. An additional 3 checks passed for initial fragment prefill, second same-page fragment replacement and clean address. Disposable in-memory syntax inputs were cleared and were never registered or recorded.
- Preview visually inspected at 390, 768 and 1440px. Current screenshots: `docs/screenshots/live-wiring-preview-*.png`; details: `docs/live-wiring-browser-results.json`. No console warnings/errors were reported by the verification tab. Preference tests reset preview values to defaults.
- Existing uncommitted work preserved. No backend-owned paths added or edited. Claude worktrees were read only. No private CSV read, launch invites used, database actions, external account usage, branch changes, Git configuration changes, commits, pushes or deployment.

Correction to the historical auth verification: the earlier frontend browser failures were not evidence requests reached missing routes; Claude identified the native-fetch receiver bug. That bug is now fixed and covered by his regression test. The old entries are preserved as history, not repeated as current evidence.

## Claude release checklist

This checkout deliberately has no `app/api` server routes. Unit transports are mocked; preview browser checks are not successful authenticated backend tests. Do not claim this source is already deployed or fully verified end to end.

After the user approves commits, build the agreed release from this frontend branch and add only the backend-owned paths. Preserve the current frontend, including new `lib/wire*`, `lib/live-display.ts`, and `components/live-*`; do not replace them with the older reference `components/trading-app.tsx`, `components/live-views.tsx`, or reference frontend adapters.

Run combined end-to-end tests for authenticated snapshot/market polling/history, actual Buy/Sell quote and confirmation, slippage and limits, unknown-outcome reconciliation, rollover/halt, current/past rankings/trades, Profile and sign-out, expired sessions, account-scoped preferences, both auth return paths and hashchange. Use disposable isolated local test accounts/codes only; never the launch batch.

Then use the approved release sequence: commit, push to the verified XTAL repository, deploy the same commit through Vercel Git integration, and record that commit in COORDINATION.md. No direct working-tree uploads. All remote configuration and release approvals remain the user's decisions.
