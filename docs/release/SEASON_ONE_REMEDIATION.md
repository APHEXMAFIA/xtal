# Season One remediation candidate — historical preparation

**Superseded by [Monday final verification](MONDAY_FINAL_TEST.md). Production acquired additional migrations after this preparation; do not deploy or apply this historical plan.**

Prepared November 1, 2026. The candidate is the Git commit containing this document; obtain its exact SHA with `git rev-parse HEAD`. Tested base: `9398275f23204b8fecd7b157b37f9efcda7a5446`. Branch `codex/season-one-remediation`. This packet does not authorize production changes.

## Findings and disposition

| Finding | Evidence / launch impact | Disposition |
|---|---|---|
| Minimum buy cannot exit fully | All four unchanged launch pools: 100 cash atoms buys a holding worth 98 gross / 97 net atoms. Ordinary sell minimum is 100. | SQL + TypeScript proposal prepared; economic approval required. |
| Public Auth policy differs | Observed `disable_signup=false`, confirmation required. Isolated direct valid invite creates an unconfirmed identity outside the app limiter. No uninvited bypass demonstrated. | Exact hosted setting proposal below, not applied. |
| Installed baseline missing in main | Hosted migration `20261101225824` / opening-baseline; 34 hosted migrations versus 33 in deployed main. | Exact reviewed source added under original prepared filename `20261101230000`. Never replay to align timestamps. Reviewed file SHA256 `72a73f3c50a2ffbe09d1b48929b4dad407b00276ac1be3c289ab771b9e02d17c`. |
| Current production recovery copy missing | No protected current production export/off-site/isolated-restore evidence available. | BLOCKED on operator action. Synthetic rehearsal does not close this gate. |
| Backup target guard could be overridden | Prior accepted URL could contain libpq `?host=...`; embedded URL password could enter process args. | Local script rejects URL options/passwords/fragments, clears service/host overrides, forces verified TLS, rejects Git/symlink destinations, writes private checksum bundle. |
| Monitoring execution unconfirmed | User named themselves watcher; detailed schedule acceptance, backup operator and delivered alert not established. | Checklist below; no automation or delivered-alert claim. |

## Actual production snapshot (not migration defaults)

Read-only at November 1, 17:13 Pacific (main rechecked unchanged at 17:24): source/main and READY deployment `9398275`; deployment `dpl_GBn9qq9mFmtbfqA2HHhnkhFSvbme`, alias `xtal-market.vercel.app`. XTAL Supabase `nabjcpynsvmafijknawd`, organization `hhhjlqsayzmnrwkexieh`; Vercel team `team_cvwrbSpzTLPgVlwhEE2EVHvf`, project `prj_A1T7j9FDcS8nIP3oxuzKV9xXo8fj`; GitHub `APHEXMAFIA/xtal`, repo 1436606274. Verify ownership again before every external action.

34 migrations; baseline installed, sell-all not installed. Beta season database id 1; five beta accounts; 16 queued, none admitted; invariants `[]`, halt 0. Approved staged IDs: XTAL 5, ROGUE 6, APHEX 7, LOSI 8. Operator disabled, no operator environment configuration. No operator enablement included. At 17:28 the same production deployment remained READY; public page 200, signed-out snapshot 401, operator 404, X-Frame-Options DENY and CSP frame-ancestors present.

Cash atoms 2 decimals, coin atoms 6 decimals; price_e8 displayed at scale 4. START_BALANCE 5000, POOL_SEED_CASH 150000, FEE_BPS 100, MIN_TRADE 100, MAX_TRADE_PCT_BPS 500; join limit 60/900s; minimum trade interval 2000ms; sell cooldown 300s; band 2500bps/300s, pause 180s. Engine v4 on, step 15s, catch-up cap 2000bps, asymmetric +130%/−65% band. Observed polling peak 5000ms, normal/quiet 15000ms, after-hours 45000ms. These are observed overrides, not new recommendations.

Approved fresh reserve formula: `seed_coins = floor(150000 * 1000000 / start_price_cash_atoms)`.

| Coin | Requested XT / coin | Seed coin atoms | Displayed 4dp XT |
|---|---:|---:|---:|
| XTAL | 24 | 62500000 | 24.0000 |
| ROGUE | 4 | 375000000 | 4.0000 |
| APHEX | 15 | 100000000 | 15.0000 |
| LOSI | 52 | 28846153 | 52.0000 |

Every pool starts with 150000 cash atoms. LOSI's representable reserve makes its true rational price slightly above 52 (about 0.00000293%); this is integer rounding, not a fabricated price. Prices may move through the existing engine after opening; first-admission baseline prevents only overnight catch-up replay.

## Exact proposed trade contract (joint SQL/client release)

Only `gross < min_trade` changes: permit it for `side=sell` iff the locked player's actual full holding equals the submitted integer coin atoms. No client assertion/flag is trusted. Partial sales and every buy retain the ordinary minimum. Fees, cap, cooldown, suspension, halt, zero-output rejection and conservation remain intact. A minimum buy in each launch pool can then exit for 97 cash atoms at unchanged prices. This is a rule change, not a fee refund.

Migration `20261101230100_sell_all_below_minimum.sql` (SHA256 `c25108e4c7db7d362bfdd110a52f552ea855d365be87a71ea74c0a6be230043d`) patches exactly one guarded anchor in `xtal_private.evaluate_trade(text,bigint,bigint,bigint,bigint,bigint)`. Both quote and execution use it. `lib/economy.ts` mirrors that exact predicate; ticket disclosure and rules describe the exception. API is unchanged: string integer atoms; minOut `floor(preview.net * 98 / 100)` using BigInt; existing idempotency/receipt recovery remains. No order splitting. A whole position above the cap still cannot sell in one order. If net payout is zero, the ticket explains no trade was placed; it must not invent a payout or clear the holding.

Frontend handoff: test this exact SQL and client together. Keep compact display formatting, exact six-decimal sell input/Use all atoms, range-based percentage/chart direction and in-place market updates. This candidate does not alter the user's preferred quantity precision or public season labels. No new data collection.

## Exact Auth setting proposal

After separate approval and re-verifying XTAL project ownership: PATCH Management API `/v1/projects/nabjcpynsvmafijknawd/config/auth` with **only** `{"disable_signup":true}` (or dashboard Authentication setting “Allow new users to sign up” off). Leave email confirmation and all other settings untouched. Do not place credentials in shell arguments, files in Git, reports or chat. Read back only the relevant booleans. App provisioning uses server-only Auth admin creation and the invite trigger; normal app join and original-password sign-in are tested with public signup disabled. Synthetic invite races create only one identity; rejected attempts leave the invite unused. Never consume a real invite to smoke-test production. Revert only this setting to its recorded original false if explicitly approved and a regression requires it; the original path has the confirmed stranding issue.

Official reference: https://supabase.com/docs/reference/api/v1-update-auth-service-config . No hosted setting changed in this work.

## Protected backup: operator action, currently BLOCKED

Use a trusted encrypted machine, private directory outside every Git repository and sync/share folder, mode 0700. Verify the project in the XTAL dashboard. Download its database CA certificate from its connection/security settings to a protected local file. Use the **exact** XTAL session-pooler host from Connect (region us-east-2, port 5432, username `postgres.nabjcpynsvmafijknawd`), or native pg_dump 17 with direct XTAL host. Never use transaction pooler port 6543. Do not guess a pooler hostname or copy credentials from another application.

1. In the candidate checkout run `bash backend/scripts/backup.sh` with password-free `XTAL_DATABASE_URL` and an absolute `XTAL_DATABASE_CA` path exported locally. The script silently prompts for the password. Do not paste a password here. Requires Node and native pg_dump 17 or Docker; no software installation/payment is authorized by this packet.
2. The script writes a unique private bundle under `~/XTAL-private/backups`: `data.sql.gz` and `manifest.json`, timestamp/project/bytes/SHA256. Check command exit success, gzip integrity and checksum. Record the verified source SHA **and separately** installed migration inventory/function hashes/config snapshot beside the export. Source alone does not establish hosted schema. Store those privately: the data export includes password hashes and invite information.
3. Copy the bundle and inventory to a separately protected off-site location approved by the owner. Verify its checksum on the destination. Record only a non-sensitive storage label, access owner and verification timestamp; never publish the backup or a share URL. Off-site and restore fields initially say NOT VERIFIED by design.
4. Restore only to an explicitly disposable XTAL environment isolated from production, on encrypted storage, with loopback endpoints, outbound mail captured/disabled, and cron disabled before loading. Match actual installed migrations (currently 34, not the unapproved sell-all rule). Do not use `supabase db push` against production. Never reset shared `xtal-local`.
5. Build the empty isolated schema from reviewed matching migrations. Save and disable ALL local cron jobs, including admission/beta scrub, before loading real copied data. In a single local-only psql transaction with ON_ERROR_STOP, set session_replication_role=replica, truncate empty public/xtal_private tables (migrations seed config), load the decompressed data-only export including setval statements, restore replication role, commit. Discard/rebuild the disposable target after any failure; do not continue from a partial load. Never print dump rows or embed them in test logs.
6. Before exposing even a local UI: keep jobs disabled, disable the restored operator identity and clear its ephemeral sessions; keep trading halted in this recovery copy. Compare private fingerprints/counts for registrations, Auth identities/password hashes, invite redemptions, original queue numbers/admission, wallets, holdings, ledger, pools, ticks, config and request identities. Run invariants; verify every restored sequence exceeds/maxes its table's used IDs. Test original-password sign-in only with an authorized synthetic record included before backup or a separately approved owner test—do not reset a real user's password or request it. Synthetic rehearsal verifies fresh login, new ledger sequence, new trade, existing request-id replay and queue gate; a real-data restore still needs separate evidence.

`backend/scripts/restore-rehearsal.ts` **creates synthetic data and resets its disposable target**; it is not a tool for importing a real production backup. It exercises the same single-snapshot selectors and excludes ephemeral operator sessions to avoid references to non-exported Auth sessions. Actual backup import and restored real-user access remain operator-controlled, not claimed performed.

Not recovered by this data export: schema/migration history, Auth sessions/refresh tokens, MFA factors and hosted Auth settings, cron definitions/history, custom roles/passwords, Vercel env/secrets/aliases, Supabase infrastructure settings, storage objects/assets. Auth users/identities are included. Players must sign in anew; operator stays disabled pending controlled MFA re-enrollment. Database restore is not a complete service restore. Restore to another target/promotion and any destructive production recovery require exact approval; no guaranteed lossless rollback after later trades.

Official provider backup guidance: https://supabase.com/docs/guides/platform/backups (Free projects should export and keep off-site copies).

## Watch schedule and escalation

All times America/Los_Angeles (PST after the November 1 DST change). Beta cutoff is `2026-11-02T02:00:00Z` = Sunday 18:00; opening `2026-11-02T15:00:00Z` = Monday 07:00. Minute admission only begins when a valid post-cutoff season exists. Countdown expiry alone never authorizes trading.

Watcher: user identified themselves; detailed schedule acceptance **UNCONFIRMED**. Backup operator **UNCONFIRMED**. Automatic alert destination/delivery test **NOT VERIFIED**. Support inbox monitoring is user-attested; this is not evidence of incident alerts. No recurring automation installed by this packet.

| Check (Pacific) | Evidence / expected state | Escalation |
|---|---|---|
| Sun 17:45 | Run read-only monitor, capture private queue/registration fingerprints, backup/off-site gate, 4 staged approved coins, jobs, clean invariants, halt 0. | Missing backup/coverage: NO-GO; do not claim readiness. |
| Sun 18:05 | All five beta market access gated at 18:00; scrub recorded. Fresh season from 18:01 job; four 150000-cash pools, correct integer reserves, real accounts/invites/queue positions retained, zero beta launch wallets/ranks. No admissions overnight. | Reset failure: preserve halt, inspect result/errors, no blind reset/reseed. |
| Sun around 19:05 | Actual Auth deletion recorded and no designated beta Auth users remain. | Vercel Hobby cron may run within the scheduled hour; successful HTTP invocation alone is not deletion proof. Escalate missing cleanup; no manual account deletion without approval. |
| Mon 06:45 | Valid fresh season, config unchanged, no beta, four core jobs active, beta scrub retired only after all five scrubbed, invariants [], halt 0, backup and watcher reachable. | Any failure: do not admit/open by bypassing gates. |
| Mon 07:02 | Admission batch of up to 100 in original queue order; queued users not bypassed; first admitted poll has no overnight catch-up replay, seeded baseline guarded. No production test order. | Stuck admission: inspect season readiness, halt and job result before any approved repair. |
| Mon 07:30 / 09:00 / 12:00 | Invariants, current balances/ledger conservation, job errors/latency, real read path/401 signed out, queue drain, provider usage. | Confirmed data-integrity incident: authorized operator halt; preserve evidence and request recovery approval. |

Run `backend/scripts/launch-monitor.sql` through an owner-verified read-only database session. It emits counts/config/job status, not player identities. Preserve private before/after queue fingerprints: a count alone cannot prove unchanged positions. `season-one-verify.sql` supplies phase-specific assertions; ignore other phases only when documented. Do not log raw error/alert payloads without redaction.

Expected jobs before cutoff: `xtal_launch_queue_admit` and `xtal-beta-scrub` each minute; `xtal-season-clock` minute 1 hourly; invariants minute 31 hourly; cleanup 04:15 UTC daily. Beta scrub legitimately unschedules itself after cutoff/scrub; require it before cutoff, not indefinitely after successful cleanup. Successful cron transport can contain `run_job ok:false`; inspect heartbeat action/reason/error flags as well. **Never run `admin_schedule_jobs(true)` as diagnosis**: it removes beta scrub. Repair strategy: compare approved job names/schedule/commands, prepare only the missing exact job using cron.schedule, preserve IDs/other jobs; get approval before production schedule changes. Rehearsal explicitly rebuilds the local five-job fixture.

## Halt, failed reset, rollout and rollback

For a confirmed incident, authorized operator path is `select xtal_private.admin_set_trading_halted(true)` on the verified XTAL database. This packet does not itself authorize a production halt or resume. Preserve the reset exception's sticky halt. Inspect run_job result and underlying failure, fix the cause under appropriate approval, back up current state, and permit the existing retry only when safe. A successful retry leaves halt=1. Run invariants and transition checks; only a deliberate `admin_set_trading_halted(false)` may resume after approval. It refuses corrupt state. Never update the config flag directly to bypass that validation. Reset retries after a valid new season/trading are rehearsed no-ops.

Before rollout: obtain exact approval for sell-all rule/migration, hosted Auth setting and exact Git-source deployment SHA, plus real backup and watcher evidence. Re-verify APHEXMAFIA/main and production have not changed; coordinate concurrent work. Do not apply baseline again: compare installed definition to reviewed file and record timestamp mapping. Apply only approved missing sell-all migration, then deploy matching client; minimize the compatibility window. Do not change caps, fees, launch instants, admission, settings outside the one approved field, or operator controls. No file-upload deployment.

After rollout: verify READY deployment exact SHA and alias; site 200, signed-out snapshot 401, frame protections retained; migration anchor/function and preview parity, invariants and jobs. No real orders or accounts as smoke tests. If client rollback is needed, prior READY deployment is `dpl_GBn9qq9mFmtbfqA2HHhnkhFSvbme`; coordinate the economic evaluator too—old previews reject full exits under the new SQL. `backend/scripts/rollback-sell-all.sql` prepares the reverse evaluator patch and requires its exact anchor and is a separate approval; it reinstates the stranded-small-holding behavior. Do not delete migrations or rewind financial rows. Restoring an older database loses post-backup activity unless separately recovered; it is not an easy rollback.

## Decisions made while you were away

- Copy only reviewed baseline/sell-all files and required fixtures, not Claude's branch: preserve concurrent operator/backend changes. Local only, pending rule/deploy approval. Revert via Git revert of this candidate; do not undo the baseline already installed in production.
- Preserve sticky reset halt and all existing economic limits: safe failure requires deliberate owner resume. No production behavior changed. Recovery fixture proves the existing behavior.
- Harden backup connection/destination handling and record checksum/exclusions: prevent wrong-target exports and false recovery claims. Local script only; reverting the backup script restores weaker safeguards and is discouraged.
- Keep frontend changes to preview parity, rule/limit disclosure and honest zero-payout error text: no unsolicited precision/season redesign. Local only, matched SQL release required. Revert paired client/evaluator together if approved.
- Do not automate tonight's actions, change Auth or deploy while away: exact approval and real recovery evidence are outstanding. No silent use of earlier unrelated release approvals.

## Remaining evidence and follow-up

Actual cutoff, reset, Auth cleanup and Monday opening are future events at the recorded production snapshot; NOT VERIFIED until observed. Real production backup import/off-site copy and remote TLS connection are not proven by unit/synthetic tests. Hosted Auth setting remains unchanged. Baseline source reconciliation is prepared but not yet in main; approval/provenance of its earlier hosted application must be reconciled with Claude's older “pending” coordination entry. No new invitation, account or trade was created in production.

Nonblocking frontend handoff: coarse small-quantity display and public “Season 2” label; keep exact atoms independent of presentation. Nonblocking operational follow-up: safe scheduler maintenance, complete retention/media-rights/legal review and provider-budget controls. No paid services introduced.

### Current advisor triage

Read-only hosted security advisor at 17:21 Pacific: no ERROR-level findings; 25 INFO RLS-without-policy instances on intentionally denied direct-access tables; 17 WARN authenticated SECURITY DEFINER RPC instances; one WARN leaked-password protection disabled. These are scanner findings, not 43 demonstrated exploits. Do not add permissive RLS policies or revoke required RPCs merely to silence the scanner. The required authorization boundary is the RPC's verified player/session checks and restricted grants; candidate access-matrix/real-Auth tests exercise those. Operator RPC additionally requires its disabled-by-default pinned identity, fresh MFA and session. Leaked-password protection remains a separate hardening/provider-plan decision, not changed here; no paid service added. Official reference: https://supabase.com/docs/guides/auth/password-security .

### Observed 17:45 production check

Performed read-only at `2026-11-02T01:45:22Z`: 34 migrations (baseline version `20261101225824`), beta season still open until 02:00Z, all five jobs active with approved schedules, four correct staged coins, 16 real profiles/used invites/queue positions, zero admitted, five beta accounts not yet scrubbed/deleted (expected before cutoff), halt 0, invariants `[]`. Private before-transition registration/queue fingerprints saved for later comparison. No current protected production backup was demonstrated. This observation does not establish coverage of the remaining watch schedule or a backup operator.

## Verification results for this candidate

Environment: owned disposable project `xtal-season-one-remediation`, Supabase workdir `/tmp/xtal-season-one-remediation-db`, API/DB loopback ports 58821/58822, built Next app on 3482; 35 reviewed migrations. No shared database reset. The fast four-coin rehearsal uses the six production economic values with test spacing/cooldown overrides; the real UI journey uses all 13 observed config values and the actual 300-second cooldown, with engine off to isolate the arithmetic. Local Auth required confirmations and disabled public signup; TOTP enrollment/verification was enabled **only in this disposable config** to exercise operator tests. Hosted operator/settings were unchanged.

| Check | Actual result |
|---|---|
| `npm test` | PASSED, 135 tests |
| Frontend/backend TypeScript | PASSED, `npx tsc --noEmit` and backend tsconfig |
| `npx next build` | PASSED |
| Backend regression run | PASSED, 202 tests, zero failures; explicit `--test-skip-pattern='100,000 steps'` excludes the separate stress case from the count |
| Backup script tests | PASSED, 2 tests, including host override rejection, permissions/checksum, remote TLS flags and system-Bash Docker fallback |
| Built Chrome with mocked transport | PASSED, 57 checks across 390/768/1440; clearly mocked backend |
| Real local Auth/routes/Chrome | PASSED, two recovery journeys and a two-player queue/admission/minimum LOSI buy/actual 300-second cooldown/exact full sale/Portfolio/ranking/signout/signin journey; 19025 coin atoms submitted, one buy and one sell, no residual holding or console errors |
| All four launch coins | PASSED, 98 gross / 97 net full exit after minimum buy; partial minimum and zero-output preserved; independent-connection duplicate request replays one receipt and one sell; BigInt preview matches execution; invariants [] |
| Launch / reset | PASSED with five beta fixtures, real minute-cron admission, real account/invite/queue preservation, staged seeds, no beta launch wallet/rank, retry no-op, injected failure sticky-halt and deliberate invariant-checked resume |
| Math / engine / access | PASSED, 10000 SQL/TypeScript random parity cases per test, 10000 mixed operations, 10000 engine-rounding cases, 6000-step jump/band checks, overlapping polls, player A/B/anonymous/Admin access, hostile inputs, idempotency and rollback |
| Production security advisor | Reviewed read-only; no ERROR findings; remaining INFO/WARN triage above |
| Local security advisor | PASSED at the CLI's available coverage; reported no issues; not a substitute for hosted advisor warnings/access tests |
| Whitespace | PASSED, `git diff --check` |

Test limitations and corrections: the first broader campaign was not a passing run. It omitted the synthetic cron secret, used a local config without TOTP, and inherited an admission job removed by the browser fixture. Those preconditions/teardown were corrected; a fresh disposable rebuild produced the 202-pass run. The older filter also accidentally ran the 100000-step stress case; only its own local SQL query was canceled. That case is INCOMPLETE and is not counted as passed. Final exclusion uses Node's explicit skip flag. Browser automation was corrected for the changed disclosure and for confirming the same 1-XT quote twice; the successful actual five-minute journey uses the final product behavior. The fixture now restores its local admission job afterward. No production problem was hidden by weakening assertions.

Synthetic restore PASSED on this 35-migration candidate: fingerprints (including registrations, identities, queue, ledger, pools, holdings, request identities, config and sequences) matched, invariants clean, original-password login/new trade/request replay/queue denial passed. Opposite-Auth-policy comparison PASSED (1 test): signup enabled + confirmations required reproduced valid-invite consumption/unconfirmed identity outside app limiter, while no-invite was denied and normal app join worked. The proposed disabled-signup equivalent preserved the invite and normal app join/sign-in. Full details are recorded in the accompanying final evidence report; production backup/off-site/import remain BLOCKED regardless of synthetic results. Exact final SHA is in the report and Git history, not guessed from an earlier run.
