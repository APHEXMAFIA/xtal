# XTAL frontend release approval packet — 2026-10-31

Status: **BLOCKED for release approval, including missing server trade idempotency.** Frontend remediation is prepared locally; the real integrated player journey and launch transition have not passed on a coordinated backend candidate.

## Candidate and boundaries

- Checkout: `~/XTAL-frontend-release`, branch `codex/frontend-launch-verification`.
- Base: `02f0d6e0243302428bf7ff242eb1b6ea247b63ad`, plus the uncommitted frontend/test/document changes listed in `FRONTEND_VERIFICATION_MANIFEST.json`.
- No backend-owned files, financial rules, security headers, migrations, database data, settings or production deployments changed.
- No commit or push. Other worktrees and branches preserved. The separate always-on engine experiment is excluded.
- Claude's uncommitted backend working tree now contains a proposed `tradeFailure` mapping and documented `409 TRADE_REJECTED` fallback. Its two frontend message/invalidation changes have been incorporated in this owned checkout. No backend patch was copied or tested here. Claude has now pinned backend remediation at `5381b6c1072f53380700befe08efcdf2ddd4aa4d` and reported backend rehearsal results. A combined candidate/environment and server idempotency contract remain required; agree one combined SHA and revalidate affected checks before approval. The local baseline still maps definite restrictions to `OUTCOME_UNKNOWN`. Claude subsequently recorded production release of backend 5381b6c in coordination; this frontend pass did not verify that deployment or integrate it into the local baseline.

## Durable-order revision from the old-tree review

The later review of the dirty `~/XTAL` tree identified a genuine unresolved-order persistence gap in this candidate too. See `OLD_TREE_REVIEW_RECONCILIATION.md` for each old-tree finding and its current status. The old tree was not modified or promoted to a release source.

Added write-ahead, account-scoped intent storage before POST, same-browser atomic claims with Web Locks, restoration across Inspect/Profile/Settings/reload and another tab, and fail-closed behavior for unavailable storage/locking. Removed the unsafe manual unlock on any newer receipt. A validated direct response or definite rejection can release its own record; ambiguous outcomes do not expire or unlock through a receipt heuristic. The privacy draft now discloses these locally stored order details. Settings now uses XT and the ticket shows the server minimum and maximum values.

**This is not complete trade recovery.** The server currently has no documented idempotency key/replay lookup. A crash before POST can leave a never-sent order blocked; a lost response can leave a committed order blocked. Different devices and cleared browser storage require server protection. Claude must implement and document the contract before approval. No undocumented wire field was invented. Existing in-memory reconciliation alone is no longer described as sufficient.

Final 112 unit and 54 mocked-browser tests supersede the earlier 100/45 and 96/39 results. The range/price/chart integrity fixes and evidence are documented in MARKET_REPRESENTATION_REVIEW.md. The browser additions verify persistence across routes/reload/tabs, rejection of unrelated receipts as proof, no POST when storage fails, and XT settings units. These remain frontend coverage, not real server idempotency evidence.

## Frontend fixes prepared

| Area | Status | Change and limit |
|---|---|---|
| Definite cooldown/pause rejection | PASSED in mocked browser contract | A 409 clears the old quote, shows the restriction or TRADE_REJECTED message, requests current state, and does not set uncertainty. Backend mapping still requires Claude's fix and real API verification. |
| Actual uncertain trade | PASSED in mocked browser contract | Network/5xx results remain uncertain. Receipts must be checked; no automatic retry or unsupported claim that no receipt means failure. |
| Restriction expiry | PASSED in mocked browser contract | Sell is disabled during the server-provided cooldown. Both restrictions clear after a newer server time/state arrives. No client clock grants trading authority. |
| Cooldown copy | PASSED | Shows `sellable_at`, without assuming every server cooldown is five minutes. Rules describe the currently approved five-minute policy. |
| Optional market metadata | PASSED | Invalid optional cadence falls back to 60 seconds; unknown theme/catch-up banner data is omitted. Invalid balances, pools and restriction timestamps still reject the update. |
| Window percentage | PASSED | Uses the real held-price observation at the window boundary instead of skipping to the first changed price inside it. BigInt precision preserved. |
| Reconnect | PASSED in mocked browser contract | Online event requests a delta immediately; no extra snapshot/ticks request per change. |
| Queue/beta network timeout | PASSED for queue abort/resume in browser mock; timeout expiry not yet covered | Both requests now have a 15-second timeout. Queue visibility return reschedules an aborted in-flight check. |
| Navigation | PASSED in mocked browser contract | Market, Portfolio and Leaderboard remain. Unfinished Trades/Friends are hidden; old section URLs fall back to Market. Detailed personal receipts stay in Portfolio. |
| Rules and privacy | Drafts implemented locally | `/rules` and `/privacy`, linked from signup/sign-in and account navigation. Signed-in queue/error/beta-ended screens also have accessible help links. Backend inventory refresh is still required before final approval. |
| Support contact | PASSED — operator confirmation | Operator supplied the XTAL-only mailbox and confirmed sending, receiving and monitoring in chat. The engineer did not independently send or receive email. Clickable links and keyboard access are browser tested. |

## Rules draft and factual sources

`app/rules/page.tsx` describes fake credits without cash value; 1% rounded-up fee; 1 XT minimum; greater-of-5%-or-50-XT trade cap; price impact; explicit confirmation and 2% minimum-output tolerance; latest-buy cooldown; price-band pause; engine movement/events; weekly reset; full-liquidation-after-fees return ranking and trade counts; no public wealth; approved beta/public schedule.

Sources: current `lib/economy.ts`, the cap-floor/cooldown/engine migrations, `docs/ENGINE_SPEC.md`, `docs/backend-contract.md`, and the coordination record. Some older contract prose still describes the superseded cap and polling cadence. Claude must reconcile that documentation and confirm configuration values for the combined candidate. No economic setting was edited.

## Privacy draft and unresolved inputs

`app/privacy/page.tsx` uses the backend inventory in `docs/PRIVACY_AND_RECOVERY.md` (including Claude’s observed uncommitted recovery updates), current frontend storage code and recorded activation/erasure updates. It distinguishes app IP hashing from provider/session IP records; public leaderboard identity from private financial details; session/shared-browser cookies; local preferences/catch-up markers/1,500-point Portfolio storage; iCloud support correspondence; ownership verification before removal; and retained pseudonymized accounting records. It makes no blanket anonymity or legal-compliance claim.

Operator confirmed the contact inbox works in both directions and will be monitored. The page asks for a username and request description and explicitly says never to send passwords or invitation codes.

Still needed from Claude: updated inventory at the final candidate, actual provider log/backup retention, support-correspondence retention, identity-verification/removal procedure and evidence that removal works under current guards. No retention period, legal identity or address has been invented. The local notice honestly states that some periods are not confirmed; that disclosure does not substitute for the operator deciding and implementing retention.

No legal applicability conclusion is made by this implementation pass. Any legal review remains separate.

## Browser evidence

Command: `npx playwright test -c tests/browser/playwright.config.ts` after `npx next build`.

The suite runs real installed Chrome against the built app at **390, 768 and 1440 px**. API responses are intercepted with synthetic data. This is frontend browser/contract coverage, **not integrated backend verification**. The test servers use loopback-only placeholder backend configuration; test-server processes have controlled times before cutoff and after opening. Neither the system clock nor production time is altered.

Covered: navigation, Back/refresh, exact holding prefill, dialogs/Escape/focus return, keyboard chart exploration, definite 409 restrictions/expiry, uncertain 503 and receipt checks, repeated submit during a slow response, one SLIPPAGE re-quote, expired-session redirect, honest waiting after countdown zero, real BroadcastChannel election, offline/reconnect behavior, support/privacy links, and sampled overflow. Reduced motion is enabled for these browser cases; existing unit tests verify that reduced motion schedules no chart tween frames.

JSON results and synthetic screenshots: `test-results/frontend-launch-results.json` and `test-results/frontend-launch/` (Git ignored). The test source is under `tests/browser/`.

Final verification on the manifest below:

| Check | Actual result |
|---|---|
| `npm test` | **PASSED — 112/112**, no failures or skips |
| `npx tsc --noEmit --incremental false` | **PASSED**, exit 0 |
| `npx next build` | **PASSED**, exit 0; loopback-only placeholder backend settings |
| `git diff --check` | **PASSED** |
| Chrome frontend suite | **PASSED — 54/54** (18 cases at each of 390/768/1440), 56.6 seconds |
| Mobile navigation repeat | **PASSED — 3/3** after bounding actions/screenshot capture and disabling animations for capture |
| Protected-path diff | **PASSED — empty** for backend, migrations, API/server/economy, deployment settings and headers |
| Full real integrated journey | **BLOCKED**, not replaced by the mocked results above |

An intermediate mobile browser check timed out; another initial test did not open mobile navigation before looking for Support. The selector setup was corrected, actions and screenshot capture were bounded, and final repeated/full runs passed. This is not evidence that all browser/device timing behavior is solved. Chrome screenshots at 390 and 1440 were visually inspected; focus remained visible and the sampled surfaces had no horizontal overflow. Browser runtime errors were collected in the navigation flow and none were observed there. Other browser cases assert behavior; a universal console-error clearance is not claimed.

The new queue visibility-return regression passes with an aborted pending request and synthetic visibility events. OS-level hidden-tab lifecycle behavior and actual 15-second network timeouts still require broader integration/device checks.

## Integrated journey and backend handoff

| Required evidence | Status | Why / next action |
|---|---|---|
| Invite → real signup → real queue position → refresh/sign-in → admission | BLOCKED | Needs Claude's isolated current candidate, synthetic invite provisioning and controlled launch clock. Mock queue coverage does not prove atomic enrollment or admission. |
| Market → actual quote/buy → authoritative balances/chart → cooldown → sell → receipts/rankings → sign out | BLOCKED | No financial operation was run against a database in this frontend pass. Existing backend fixtures bypass or fail the new gates; do not weaken authorization to make them pass. |
| SELL_COOLDOWN/TICKER_PAUSED actual route-to-browser, no financial mutation | FAILED on baseline mapping; BLOCKED for corrected verification | Claude must map definite business exceptions to 409 and prove unchanged ledger/wallet/holding checksums. Then run browser races after preview in independent sessions. |
| Real lost-response trade and reconciliation | NOT VERIFIED | Browser mock tests protection only. Need actual commit with lost response, no second execution, matching receipt and final balances. |
| Two real sessions; revoked/expired tokens | NOT VERIFIED | Browser handles mocked 401; current database/session guards need real player-role requests. |
| Slow/stale/out-of-order responses | PASSED in existing unit/mock coverage | MarketStore regressions cover stale versions, delayed charts and duplicate ticks. Repeat through the integrated app under controlled network delays. |
| Genuine background-tab throttling and idle load | NOT VERIFIED in OS/browser lifecycle | Unit clocks verify hidden/idle cancellation and cadence. Real browser election is tested. Actual browser suspension/device behavior still needs integrated observation. |
| Beta cutoff → scrub/reset → Monday admission, including job failures/retries | BLOCKED | Claude owns rehearsal. Cutoff: Nov 1 18:00 Pacific = Nov 2 02:00 UTC. Opening: Nov 2 07:00 Pacific = 15:00 UTC. Verify old beta sessions cannot trade and stale waiting state never grants access. |
| Touch device, assistive technology, 200% zoom, Safari/Firefox | NOT VERIFIED | Chrome viewport/keyboard checks do not cover these. |
| Global feed, daily top-five, Friends, CAPTCHA | NOT IMPLEMENTED | No feed or CAPTCHA contract added. Do not describe these as shipped capabilities. |

Rehearsal must use real invitation signup and player sessions with `session_id` and `auth.sessions`, actual API routes and all production authorization active. Check database balances, fees, holdings and ledger against integer results after every accepted/rejected trade. Use independent sessions for quote/execution races. Record the combined SHA, migrations/config and exact failures. Never run destructive seed helpers against a shared or production database.

## Asset rights

| Asset | Evidence | Status |
|---|---|---|
| Nunito font | `public/fonts/Nunito-LICENSE.txt` includes the SIL Open Font License; local font file is served. | License text present; preserve it. |
| Logo/artwork | User supplied; no separate permission/licensing evidence in the release. | NOT VERIFIED — operator confirmation needed. |
| Two videos and poster | User supplied and metadata/audio removed in prior media work. That does not establish rights to visuals or incorporated material. | NOT VERIFIED — operator confirmation needed. |

## Release approval conditions

1. Agree one backend/frontend candidate and include/defer any new engine changes explicitly.
2. Correct backend trade-error mapping and test real authorization without disabling launch/session guards.
3. Run the integrated journey and controlled-time transition above; retain synthetic evidence and invariants.
4. Claude closes recovery/backup/monitoring blockers and refreshes the privacy inventory; operator resolves asset rights and remaining policy inputs.
5. User approves the concrete combined release. Only then commit/push/deploy the exact tested candidate and verify the production SHA and guards.

## Integration follow-up

The current source review and integration matrix are in `INTEGRATION_VERIFICATION_2026-10-31.md`. A chart anchor newer than the snapshot now requests the existing polling leader to refresh server time. The isolated combined frontend/backend/database rehearsal remains blocked pending Claude’s pinned environment and contract.

## Tested frontend fingerprint

`c64124996d5be805005fcbf6a7f5db08bf32d6261b61e206521fbbe1f5f971c8` over the 40 source/test/review files in `FRONTEND_VERIFICATION_MANIFEST.json`. The release packet itself is excluded to avoid a self-hash. This identifies an uncommitted working tree, not a release SHA. Recompute and revalidate after combination with Claude’s backend.
