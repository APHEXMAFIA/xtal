# Backend launch-readiness audit (2026-10-29 / 30)

**Scope:** authentication and invites, database authorization, economy and engine, performance and cost, privacy and recovery.
**Environments:** (a) production, **read-only** queries only (project `nabjcpynsvmafijknawd`, organisation "XTAL", Free plan; ownership checked before use), (b) local stack with synthetic players for everything that writes.
**Nothing was applied to production, pushed or deployed.** All fixes below are local files awaiting your release approval.
Companion document: [`PRIVACY_AND_RECOVERY.md`](PRIVACY_AND_RECOVERY.md) (data inventory, deletion, alerts, backup and restore, Codex handoff).

## Findings (ranked)

| # | Severity | Finding | Evidence | Status |
|---|---|---|---|---|
| 1 | **High (launch blocker unless accepted)** | **No database backup exists and no restore had ever been rehearsed.** The Free plan has no automatic backups (Supabase backup docs advise `db dump` and off-site copies). | `get_organization` → plan `free`; docs fetched 2026-10-30 | Script and procedure delivered; restore rehearsal **PASSED** locally (it also caught a broken first dump recipe). Production dump **not run** (needs the DB password). Decision 1 |
| 2 | **Medium** | **No alert reaches a human.** Invariant failure, failed jobs and engine errors land in tables and Vercel logs only. | Read `admin_alerts`, cron routes; two unacknowledged `job_failed` alerts sat unseen | Documented; needs your chosen destination (Decision 2) |
| 3 | **Medium** | **No way to honour an account-removal request.** All player foreign keys are `RESTRICT` and the ledger is append-only, so deleting an Auth user fails once they have history. | `launch-audit.test.ts` "account deletion": `deleteUser` → "Database error deleting user" | **Fixed locally:** `admin_erase_player` + CLI `players erase`, tested. Not applied to production |
| 4 | **Medium (defence in depth)** | **Hosted Auth public sign-up is ON** (`disable_signup:false`). Invite-only holds only because of the `auth.users` trigger. | `GET /auth/v1/settings` (public) | Trigger **tested against 7 bypass shapes** (no code, wrong code, no email/anonymous, real-domain email, name mismatch, filtered name): all refused, nothing consumed. Turning sign-up off in the dashboard is a one-click extra lock; the join route uses the admin API, which still creates users with sign-up disabled (the local stack has it disabled and every API test creates players that way). Decision 4 |
| 5 | Low | **No security headers** on the live site (only HSTS): the trade screen could be framed (clickjacking); no `nosniff`. | `curl -I https://xtal-market.vercel.app/` | **Fixed locally** in `next.config.ts`; verified on a production build and 22 real-Chrome tests pass with it. Needs release. A script-src CSP is **not** added: Next's inline bootstrap scripts need a nonce design (frontend work) |
| 6 | Low | Supabase project **name contains a personal email address**. | `get_project` | Dashboard rename (Decision 4) |
| 7 | Low | **Legacy API keys still enabled** (`anon` JWT valid to 2108, plus the legacy service-role JWT). The app uses the new publishable/secret keys. | `get_publishable_keys` | Disable legacy keys after confirming nothing else uses them (dashboard) |
| 8 | Low | **Sign-in has no per-username throttle**, only Supabase's per-IP limit, and usernames are public on the leaderboard. Hosted limit values and password-policy settings could not be read with the available tools. | `app/api/xtal/sign-in/route.ts`; **NOT VERIFIED** hosted | Accepted for a ~100-player fake-money game unless you want a minimum password length above 8 (rule change: your call) |
| 9 | Info (correction) | **Leaked-password protection is a Pro-plan feature**, so the earlier "turn it on in the dashboard" note was wrong for the Free plan; the advisor warning cannot be cleared without paying. | Supabase password-security docs | Accept |
| 10 | Info | Production housekeeping: 2 unacknowledged `job_failed` alerts, heartbeat rows for removed jobs, 3 old `engine_errors` (all from before the engine fix). | Read-only queries | Left alone; acknowledge with `admin.ts alerts ack ID` if you agree |
| 11 | Info | Preview deployments inherit the production Supabase URL and publishable key (no secrets; Preview has no server secrets). Git-triggered builds are currently BLOCKED anyway. | `vercel env ls` (names only) | Remove Preview scope from the two public variables |
| 12 | Info | `execute_trade` has no client idempotency key. Duplicate clicks within 2 s are refused (`RATE_LIMITED`); a retry after a lost response more than 2 s later would be a second, valid trade. The client is told never to auto-retry and to reconcile via `last_receipt_id`. | `execute_trade`; contract docs | Design accepted; a key would be a contract change (not made) |
| 13 | Info | Read endpoints have no app-level rate limit. The engine step is clock-bound, leaderboard cached 60 s, `get_ticks`/`get_my_trades` clamped, so a hostile player can cost requests but not unbounded work. Failure mode on Free tiers is throttling/pausing, not a bill. A Vercel firewall rate rule on Hobby: **NOT VERIFIED**. | `launch-audit.test.ts` clamps and scale timings | Accept; optional rule |
| 14 | Info | Realtime Broadcast/Presence channels exist for any holder of the public key; no table is published. Hosted behaviour **NOT TESTED**. | `pg_publication_tables`: none | Low |

## Fixes and files (all local, none applied)

| Change | Files |
|---|---|
| Player erasure | `supabase/migrations/20261030000000_player_erasure.sql`, `backend/scripts/admin.ts` (`players erase`), `backend/tests/erasure.test.ts` |
| Security headers | `next.config.ts`, `tests/security-headers.test.ts` |
| Backup and restore rehearsal | `backend/scripts/backup.sh` (unrun), `backend/scripts/restore-rehearsal.ts` (run, passed) |
| New audit tests | `backend/tests/launch-audit.test.ts` |
| Docs | this file, `docs/PRIVACY_AND_RECOVERY.md` |

No existing contract changed; the migration adds one admin-only function (no API role can execute it, tested), and the headers change no response body. Frontend impact: none required.

## Results by area

Legend: PASSED, FAILED, BLOCKED, NOT APPLICABLE, NOT TESTED. "Live" = read-only against production. "Local" = synthetic players on the local stack through real PostgREST/Auth/the built app.

| Area | Result | Basis |
|---|---|---|
| Invite-only cannot be bypassed (direct Auth sign-up, OTP, anonymous, trigger shapes) | PASSED | Local `launch-audit` (2 tests) + existing `join`, `join-http` suites; hosted sign-up setting read live (finding 4) |
| Invite redemption under concurrency and failure | PASSED | Existing `join-http` (concurrent route joins create one account; database failure leaves the code unused) |
| Sessions verified server-side; forged/expired tokens | PASSED | Existing `access-matrix` (forged, expired, unknown-user tokens refused) |
| Admin and password-reset authority | PASSED | `reset-passwords` and every admin function run only over a direct DB connection; live grants: no API role can execute any `xtal_private` function (query over `pg_proc`) |
| Sensitive endpoint rate limits | PASSED with gaps | Join: per-IP, DB-enforced, tested. Trade: 2 s per player, DB-enforced. Sign-in: Auth per-IP only (finding 8). Hosted Auth limits NOT VERIFIED |
| Bounded request size, work, timeouts | PASSED | 4 KiB JSON cap, int64 validation, server-side clamps (`get_my_trades` 200, `get_ticks` 2000), allowed chart ranges. No explicit upstream timeouts in routes (platform defaults) |
| Failures don't reveal accounts or invites | PASSED | Join and sign-in generic responses; Auth error body for unknown code contains no invite wording (local) |
| RLS, grants, views, RPCs | PASSED | Live catalog: RLS on all 22 tables, only six own-row/open read policies, no write privilege for any API role, no anon execute, definers pin `search_path`, no default privileges for API roles from `postgres`; local API matrix (anon, A, B, forged) |
| Definer functions ownership/grants | PASSED | Live `pg_proc`: all owned by `postgres`, all `search_path=""` except Supabase's own `rls_auto_enable` (not executable by API roles) |
| Realtime, Storage | PASSED / NOT TESTED hosted | No publication tables, 0 buckets (live); no hosted Realtime channel test |
| Secrets server-only | PASSED | Vercel: three secrets Production-only; public bundle scanned: no project URL, key or `SUPABASE` string in the 9 landing chunks |
| Economy: integer precision, extremes, minimums, caps | PASSED | Local: int64 max on both sides, one past int64, 0, -1, null, negative `min_out`, text injection, all typed errors with no change; existing `math`, `trade`, `parity` suites |
| Concurrent/duplicate trades, atomicity, rollback | PASSED | Existing `concurrency`, `trade` suites and 64 browser tests (QA report) |
| Ledger append-only, conservation | PASSED | Live `check_invariants() = []`; existing ledger immutability test |
| Leaderboard liquidation valuation | PASSED | Existing `leaderboard-trades`/`parity`; scale run ranks 100 players in 33 ms |
| Halt, season closure, atomic idempotent reset, join/reset/trade races | PASSED | Existing `season`, `engine-rest` (reset over the API), `concurrency` |
| Engine accounting and activity rules | PASSED | Existing `engine` (18 tests) and `engine-rest`; live: engine on, last tick 40 s old, no new errors |
| Query plans and indexes at scale | PASSED | Local, 100 players, 8 tickers, 1 week of engine rows (161k ticks + 161k ledger) + 35k trades: snapshot 6 ms, my trades 6 ms, leaderboard 33 ms cold, chart 7d 18 ms, ticks 10 ms; no sequential scan on the two big tables for the per-player queries |
| History retention and growth | PASSED | Engine rows about 2,300/day at about 330 bytes: well under the Free 500 MB for years; ticks pruned each season; job history 7 days |
| Connection usage, idle load, cache permissions | PASSED | 5 tabs ≈ 1 tab of polling, hidden tab 0 requests (QA); every API response `no-store` |
| Cost controls | NOT APPLICABLE / NOT VERIFIED | Free plans have no overage billing; provider usage limits and emails go to the account owner (NOT VERIFIED in the dashboard). No paid service was added |
| Dependency advisories | PASSED | `npm audit` 0 vulnerabilities (app and backend). Supabase security advisor: only expected INFO (RLS without policies on intentionally private tables) and WARN (player-callable definer functions, by design; leaked-password protection, Pro only) |
| Privacy inventory | PASSED | `PRIVACY_AND_RECOVERY.md` section 1 |
| Account/data deletion | PASSED (fixed locally) | Finding 3; `erasure.test.ts` |
| Error monitoring without sensitive logging | PASSED / BLOCKED | Routes log only fixed strings (code review). **No alert destination** (finding 2) |
| Backup and restore | PASSED locally / BLOCKED in production | Rehearsal passed; production has no backup until you run `backup.sh` or upgrade |
| Hosted Auth rate limits, password policy, log retention, Vercel firewall | BLOCKED | Not readable with the connected tools; dashboard only |
| Load test of production | NOT TESTED (prohibited) | |

## Tests run (actual results)

- `backend/tests/launch-audit.test.ts`: 6 of 6 pass. `backend/tests/erasure.test.ts`: 2 of 2 pass.
- `tests/security-headers.test.ts`: 2 of 2 pass. Frontend suite: 70 of 70 pass; `tsc --noEmit` clean for the app and the backend.
- Real-Chrome run of `site` and `journey` against the build with the new headers: 22 of 22 pass, no console errors.
- Restore rehearsal: PASSED (fingerprints match, invariants clean, original password signs in, next trade succeeds).
- Full backend suite on a fresh database with the new migration: see the result line in the final report of this session (it contains tests that take about 16 minutes by design).

## What is not claimed

Coverage is what is listed above, on synthetic data. Production was only read. No claim that the backend is free of bugs, that hosted Auth settings match the local ones, that the dump script works against the hosted database, or that provider-side logs and backups behave as documented.
