# Monday opening verification — November 1 evening

Status: NO-GO for production sign-off. Isolated verification finished; production corrections remain prepared and require exact approval.

## Actual production checked at 21:07 Pacific

GitHub main remained `9398275f23204b8fecd7b157b37f9efcda7a5446`. Production has **36** migrations, not the 34 observed at 17:45. The additional installed migrations are `20261102020107 opening_readiness_fixes` and `20261102022207 season_display_number`. Their exact SQL has been captured privately and reconciled into this candidate (only the season-display file's extra blank EOF line is normalized); they must NOT be applied again to production. The earlier 35-migration preparation and its test totals are historical, not proof of this new production state.

Observed transition PASSED: beta season closed; public season database id 2 opened at 18:01:00 Pacific. All five designated beta accounts scrubbed and deleted from Auth. Four approved pools retain exact opening reserves (150000 cash each; XTAL 62500000, ROGUE 375000000, APHEX 100000000, LOSI 28846153 coin atoms). Sixteen real registrations, redeemed invitations and original queue positions survived; private before/after registration and queue fingerprints match. Sixteen fresh wallets, zero beta launch wallet, zero players admitted before Monday 07:00. Invariants [], halt 0. Four core jobs active/healthy; beta scrub retired normally. Actual Monday admission/opening still awaits observation.

## Newly verified blockers

1. **Auth provisioning regression (HIGH).** The installed `opening_readiness_fixes` migration adds an insert-time `new.email_confirmed_at is null` rejection. With real local GoTrue Auth-admin `createUser(email_confirm=true)`, a valid synthetic invite produces HTTP 500, consumes nothing and creates no account. Changing only that guard in the same disposable environment makes the identical request succeed, confirms the account and permits password sign-in. Confirmation is performed after the initial insert in this provisioning path. Do not add a user-metadata bypass flag.
2. **Required reset safety removed (HIGH policy/recovery gap).** The same installed migration removes the exception handler's reset-specific TRADING_HALTED update, contrary to the user's requirement to preserve it. A production-equivalent isolated fault test reproduces halt 0 after a failed reset. Tonight's actual reset succeeded; that does not verify failure safety.
3. **Current protected production backup/off-site/import evidence remains unavailable (BLOCKED).** Synthetic restores do not replace this evidence.
4. **Live client/server source drift.** Main lacks three installed migrations; the deployed client still has the old below-minimum preview while the installed evaluator now permits exact whole-position exits. The previously proposed standalone sell-all migration was moved to `docs/release/proposals/` to prevent a duplicate application. Its old anchor is no longer valid against current production.

## Prepared corrections — NOT applied to production

- `20261102051003_restore_season_reset_safety_guard.sql`: guarded restoration of only the reset-failure sticky halt. A successful retry continues to require deliberate invariant-checked resume.
- `20261102051918_restore_app_join_provisioning.sql`: guarded removal of only the insert-time confirmed-email check; preserves existing invitation validation, identity checks and atomic redemption. **Must be paired with approved hosted Auth `disable_signup=true`**, applied first and read back successfully. Disabling signup alone does not fix the installed guard's rejection of the admin path; removing the guard while public signup stays enabled restores the earlier unconfirmed-account stranding path.
- Matched client preview/disclosure from the prior candidate handles the already-installed exact-full-holding exception. Fees, caps, cooldowns, launch times, admission, balances and operator controls are unchanged.

The local corrected candidate has 38 migrations. Public signup is disabled and email confirmation required in its isolated test settings. Hosted signup was read back as enabled, confirmation required. No setting, migration, deployment, account or financial state in production was changed by this verification.

## Verification method

Owned loopback environments only: primary `xtal-season-one-remediation` (58821/58822, app3482), real-browser `xtal-monday-auth` (59621/59622, app3494), and separate long stress stack `xtal-monday-stress` (59221/59222). No shared database reset. The full 100000-step engine test completed in its own stack to avoid cancellation or contamination of browser fixtures.

Confirmed-user synthetic fixtures model the real Auth-admin outcome; dedicated real Auth tests continue to reject public signup and verify rollback. Historical browser setup now explicitly observes the queue and admits its local synthetic account, rather than expecting signup to bypass admission. Older assertions about six displayed decimals, placeholder Trades and broken navigation must be reconciled with current approved behavior; they are not authority to regress the product.

Production-equivalent 36-migration math/whole-position tests passed 4/4. Its fault test reproduced the missing halt, and the isolated guard A/B test reproduced the legitimate Auth-admin failure. A first broad campaign with the unsafe installed guard had 108 passes/96 failures; these are NOT a passing candidate or dismissed as harmless fixture failures. The corrected candidate is being verified separately.

All production corrections and deployment require exact approval after the final SHA and results are available. Do not replay installed migrations, remove data, auto-resume a halt, or invoke a reset as a diagnostic.

## Auth-version validation

Read-only health endpoints report hosted GoTrue v2.197.0 and the CLI's local image v2.192.0. This version difference is explicit, not concealed. The official hosted-version [admin creation implementation](https://github.com/supabase/auth/blob/v2.197.0/internal/api/admin.go#L512) inserts the user before [applying confirmation](https://github.com/supabase/auth/blob/v2.197.0/internal/api/admin.go#L566), preserving the ordering reproduced locally. Differences between these versions' admin-create methods concern provider constants, duplicate lookup configuration and password-strength checks, not that ordering. No real production signup/invite was attempted.

Controlled fixture cleanup now pauses local background cron under `XTAL_TEST_MANUAL_JOBS=1`; real scheduler rehearsals explicitly re-enable their known jobs and verify actual admission. This prevents intentional engine-state corruption/truncation from racing maintenance. A previous corrected-candidate run had 188 passes and a wipe/cron deadlock cascading through the engine test file; it is not reported as a passing full run. The final campaign runs with controlled fixtures.

## Full stress result

PASSED: the entire 100000-step engine test with mixed trades completed without cancellation in 1725 seconds, conservation and pool-positivity assertions intact. It ran in the separate 37-migration stress environment; the final 38th migration only corrects Auth insert-time provisioning, and the engine definitions are compared explicitly before attributing this component coverage to the candidate. Earlier canceled attempts remain incomplete historical attempts and are not counted as passes.

The mature browser fixture moves only its original synthetic seed observation and controlled season/cutoff dates; it does not fabricate application chart points. Fresh insufficient-history behavior remains honest. At Monday opening the actual public season has roughly 13 hours of seed history, so shorter windows can have a valid reference; a full-day return may legitimately remain unavailable until enough history exists.

## Current verification results

| Check | Actual result |
|---|---|
| Unit tests | PASSED 135/135 |
| Backend regressions, corrected 38-migration candidate | PASSED 203/203, no failures/cancellations/skips; separate stress case excluded explicitly |
| Complete 100000-step engine stress | PASSED 1/1, 1725 seconds; engine, math, evaluator and job function hashes match final candidate |
| Real Auth paired-policy rehearsal | PASSED 1/1: no-invite and valid-invite public signup denied without consumption; application join creates a confirmed signed-in player |
| Real local Chrome, integrated suite | All 67 unique checks have passing coverage: 53 non-market cases in the broad run plus final market rerun 14/14. The original broad run remains 59 passed / 1 timeout / 7 skipped; this was not one clean all-file campaign |
| Built Chrome, mocked transports | PASSED 57/57 at 390/768/1440 px; mocked coverage is explicitly separate from real Auth/database coverage |
| Root and backend TypeScript | PASSED; rerun after fixture changes |
| Production Next build | PASSED; no rebuild during browser campaign |
| Production dependency audit | PASSED: npm audit --omit=dev reports zero known vulnerabilities; this is scanner coverage, not proof of absence |
| Corrected 38-migration synthetic restore | PASSED; matching protected data fingerprints, original-password sign-in, read/new trade, request replay and waiting-player denial |
| Production signed-out smoke | PASSED: home 200, snapshot 401, disabled operator 404, X-Frame-Options DENY and CSP frame-ancestors preserved |
| Production reset and beta cleanup | PASSED by read-only observation after cutoff; not a claim that each scheduled watch occurred on time |
| Actual Monday admission and post-opening traffic | NOT TESTED: future event; isolated real-minute admission rehearsal passed |
| Current protected production backup, off-site copy and isolated import | BLOCKED: no verified evidence supplied |
| Tested incident alerts and backup watcher | NOT VERIFIED |

Fresh read-only checks at 22:02–22:04 Pacific still show production 36 migrations, halt 0, invariants [], 16 real registrations/queue positions, zero admitted and all four core jobs active. Total profiles includes five scrubbed beta tombstones; these are not five additional real players. All five beta Auth users are gone. Current pools retain their exact reset reserves. Main and the READY production deployment remain 9398275f23204b8fecd7b157b37f9efcda7a5446, deployment dpl_GBn9qq9mFmtbfqA2HHhnkhFSvbme, alias xtal-market.vercel.app.

### Coverage and limits

The backend campaign includes invitation concurrency/rollback, anon/player A/player B/operator access, financial conservation, integer parity, request identity/replay, late replies, reset rollback, sticky-halt recovery, queue preservation, actual minute-cron admission and no-reset-after-opening assertions. Only verified disposable XTAL projects were mutated. The browser suite exercises real local Auth and routes, exact ledger/pool/wallet comparisons, quotes, both trade sides, uncertainty recovery, polling/one-tab leadership, reduced motion, chart integrity and keyboard/mobile layouts. A separately completed real 300-second cooldown/full-position LOSI sale submitted exactly 19025 coin atoms and left no residual holding. The general browser fixture uses accelerated spacing and synthetic mature history; do not describe its duration as a production cooldown test.

The final runtime build is the prepared client on main 9398275 plus the reviewed display/whole-position-preview correction. Subsequent changes reconcile SQL and tests/docs; no unrelated frontend redesign is included. The production-equivalent signup failure was reproduced locally and corroborated against the hosted Auth version's official source; no real production invitation or registration was attempted. Local Auth v2.192.0 differs from hosted v2.197.0. Production financial writes, player-session tests, load tests, and destructive recovery were deliberately not run.

Earlier failed fixture campaigns are not counted as passing. Browser checks now await the rendered destination after refresh rather than reading the transient initial heading. Assertions for removed placeholder navigation and six-decimal display were updated to current approved behavior; integer execution assertions and private-data checks remain. A temporary concurrent Next rebuild caused asset failures in one discarded run; the final campaign uses a stable build. No product error was silently converted into a passing expectation.

## Release packet and approval boundaries

**NO-GO for production sign-off.** Corrected candidate work is local/prepared and will be backed up to the candidate GitHub branch only. This test request does not authorize a production setting, migration, main merge or deployment. The already installed full-holding exception is an observed production fact, not a new economic change authorized by this report. Preserve all launch times, fees, caps, engine behavior, admission and starting balances.

Exact actions requiring approval, in order:

1. Verify a current protected production recovery copy and accepted Monday watch coverage. Follow the protected export/import procedure and exclusions in the historical remediation packet's backup section; do not paste credentials or backup data in chat. Record checksum, verified target, UTC time and a protected off-site location. Keep operator access disabled.
2. Read back the exact production trigger and Auth setting again to ensure no concurrent change. Apply only the prepared Auth payload `auth-disable-signup.json` to the verified XTAL project; read back `disable_signup=true`. Then apply only `20261102051918_restore_app_join_provisioning.sql`. Disabling public signup preserves application Auth-admin provisioning, demonstrated in the isolated rehearsal. Do not leave the insert guard removed with provider signup enabled.
3. Apply only `20261102051003_restore_season_reset_safety_guard.sql` to restore the owner's required fail-closed reset policy. The guarded function replacement aborts on an unexpected body. Never clear an actual halt without inspecting errors and clean invariants.
4. Merge/release the reviewed exact candidate SHA to APHEXMAFIA/xtal main and deploy that Git-source SHA to XTAL's verified Vercel project/team. No uploads, settings changes or migrations unrelated to this packet. Reconcile installed migrations by exact source/name/hash; never replay the installed opening-baseline, opening-readiness or season-display migrations, and never falsify migration history.
5. Validate READY/SHA/alias, home 200, snapshot 401, operator 404, frame headers, Auth setting, function guards, invariants, four pools, queue and job health. Do not create a real account or trade as a smoke test. Observe actual Monday admission at/after 07:00 Pacific (15:00Z), then checks at 07:02, 07:30, 09:00 and noon.

No approved production action was performed in this run. New isolated evidence does not itself authorize one.

### Watch and recovery

The user is the identified watcher; acceptance of the detailed remaining 06:45/07:02/07:30/09:00/noon Pacific schedule and a backup operator is unconfirmed. Tested alert delivery is unverified. Sunday 17:45 and late post-cutoff snapshots exist; do not invent 18:05 or 19:05 observations. Monitoring SQL is `backend/scripts/launch-monitor.sql`; it reports counts/configuration/jobs without player identities. Check only read-only status until an explicitly approved intervention is necessary.

On failed reset/invariant error: preserve evidence, use the approved halt procedure, inspect rolled-back state and job errors, repair in isolation, then seek exact recovery approval. Successful retry must preserve a sticky halt until deliberate invariant-checked resume. Never call scheduler repair/reset/admission as a diagnostic. The synthetic backup excludes sessions/MFA/provider settings/jobs/deployment secrets/assets; a database import is not a complete service recovery.

Rollback: unshipped local changes can be reverted by reverting the final candidate commit on its branch and rerunning checks. The prior local preparation commit 5d5c5d5 also contains changes absent main; reverting only the final commit does not return to main 9398275. If deployed, restore the prior verified Vercel deployment by exact id only under release approval, with the known old-client sell-preview limitation. Do not blindly undo the paired Auth correction: restoring the old insert guard re-breaks legitimate signup; enabling provider signup without it reintroduces invite stranding. Any reversal requires an explicit incident decision, captured prechange function/config, isolated test and separately approved guarded SQL/config changes. Do not roll back the database or financial rows to undo a code change. Restoring older data can lose newer activity; no lossless destructive rollback is claimed.

## Decisions made while you were away

| Decision and reason | Affected files/contracts | Evidence | Applied scope and rollback |
|---|---|---|---|
| Reconcile exact newly installed SQL; remove duplicate sell-all proposal from automatic migration chain | Three installed migrations in source; archived `docs/release/proposals/` | Read-only installed history/source, matching evaluator tests | Local only; revert candidate commits, without replaying or deleting production history |
| Prepare paired provider-signup disabling and narrowly remove incompatible INSERT guard | Auth payload, restore-app-join migration, real Auth rehearsal | Legitimate admin creation fails with only guard present; paired policy passes | Prepared only; no production setting changed; reversal has the signup risks above |
| Restore requested sticky reset-failure halt | Restore-season-reset-safety migration | Injected failure/retry/recovery tests | Local disposable DB only; no automatic production resume; guarded reversal needs incident approval |
| Update stale harness assumptions and isolate cron fixtures | Backend tests, e2e support/specs/config | Clean backend, market/site, mocked and final browser campaigns | Local only; revert test changes if reverting candidate; do not regress current product behavior to match obsolete tests |
| Preserve actual fees, limits, launch schedule, queue and engine behavior | No new economic/admission contract | Four-coin parity, stress, reset/queue rehearsals | Unchanged production; synthetic timing/history overrides are test-only |

Fresh read-only hosted security advisor: no ERROR findings; 25 INFO intentionally denied RLS tables without policies, 17 WARN authenticated SECURITY DEFINER RPCs and one WARN leaked-password protection disabled. These are scanner warnings, not 43 demonstrated exploits. Required authorization checks are covered by access-matrix tests; a clean scanner is not a guarantee of security. Do not add permissive table policies or revoke necessary authenticated RPCs to silence warnings. Provider retention/legal/media-rights questions and disabled leaked-password protection are not asserted resolved. No paid service was added.

### After-hours browser timeout — explicit failed campaign

The all-file Chrome campaign completed with **59 passed, 1 failed, 7 not run**. The failed assertion required new chart points within a fixed 40 seconds. This campaign ran after 22:00 Pacific, when the unchanged server can prescribe 45-second polling (twice that for unfocused tabs). The earlier market-only campaign ran before that boundary and passed. The test now brings the inspected page forward and derives its bounded allowance from the real `/market` `poll_ms` (including the unfocused multiplier), while preserving the requirement for a new recorded point and the same chart DOM element. No production/application cadence was shortened to satisfy a test. The entire market file is rerun under actual after-hours conditions; its final result is recorded below. This failure remains in evidence rather than being erased by a rerun. The all-file campaign's real 300-second cooldown journey, 390/768/1440 layouts and security checks passed.

Finding references: installed signup guard `supabase/migrations/20261102020107_opening_readiness_fixes.sql:59`; removed failure halt at line 51; exact-full-position evaluator exception at line 33. Prepared correction files use unique-body anchors and abort on source drift. Frontend contract remains integer atoms, existing 98% minimum output, existing server limits and request identities; no new browser data collection.

The first after-hours market recheck passed the chart-update assertion in 45.6 seconds, then reproduced another obsolete fixed 30-second next-poll assertion (9 passed, 1 timeout, 4 dependent checks not run). All remaining polling-dependent waits now derive a bounded allowance from the server configuration, including after-hours and unfocused behavior. Application/server code and timing policy remain unchanged. The final whole-market-file rerun is separate evidence; neither failed campaign is relabeled as passing.

Migration-history mapping: the checked-in baseline file is `20261101230000_season_one_opening_baseline.sql`, already installed under hosted version `20261101225824`; the checked-in operator file is `20261101203253_operator_boundary.sql`, installed as `20261101210235`. Other historical source timestamps also differ from tool-applied hosted versions. These are existing source/history differences, not instructions to replay SQL or run an automatic history repair. The new readiness/display SQL uses its actual installed hosted versions. Only the two explicitly prepared restore migrations are proposed for new production application, after exact approval and fresh anchor verification.

## Final completion record

Final whole-market-file rerun PASSED **14/14** in 6.5 minutes under actual after-hours timing, including the new-point/in-place assertion, stale-version rejection, reconnect, range/hover stability, halt/resume and reduced motion. Together with the broad campaign's **53 non-market** passes, all **67 unique real-backend browser cases** now have passing coverage on this coherent client/schema candidate. The two failed timing campaigns remain recorded above; do not describe the original all-file campaign as passing or hide its skipped dependents. No application polling policy was changed. Final real UI evidence again records exactly 19025 coin atoms, two buy/sell submissions, no residual holding or console errors and the actual 300-second cooldown.

Final policy rehearsal PASSED 1/1 after making its private evidence output standalone-safe; TypeScript and staged whitespace checks passed. Production dependency audit reports zero known production dependency vulnerabilities. Synthetic restore is still distinct from the unverified production recovery copy.

Candidate branch: `codex/monday-final-verification`, based on main `9398275f23204b8fecd7b157b37f9efcda7a5446` and preserved preparation commit `5d5c5d5392b9d58d34c1f5861e162922e67da344`. The exact final revision is the Git commit containing this completion record and is recorded separately in COORDINATION.md and protected evidence to avoid a circular self-hash. Runtime build source is unchanged by the final test/document reconciliation. Tested database: corrected 38-migration schema on the named disposable stacks above; production remains the separately observed 36-migration schema.

Last direct production check at 22:18 Pacific: incompatible signup INSERT guard still installed, zero early admissions, 16 queued, halt 0 and invariants []. GitHub main still 9398275. This report makes no claim about an unobserved future opening or subsequent concurrent production changes. No production mutation or deployment was performed.
