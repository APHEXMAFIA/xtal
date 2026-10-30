# Backend launch audit handoff — 2026-10-30

Status: PARTIAL, NOT READY FOR RELEASE. Reviewed released backend revision a303fac. Fixes are uncommitted in the separate `codex/backend-launch-audit` worktree; the security report describes the original revision, not a deployed fix. Production was not accessed or modified in this session.

## Findings and fixes

- **FAILED / high — no independent launch or admission gate.** The trade RPC checks the current season and halt but not the approved opening instant; its authenticated grant permits direct RPC calls. A local migration adds a database-time check before trading, preserving the existing closed-season error and halt logic. It does not implement a persistent queue, server-side admission after opening, or protect market reads. Production remains unlocked as far as this session established.
- **FAILED / high — backup spans two snapshots.** Separate dumps can straddle signup. The local script now uses one dump for all specified tables; the rehearsal is updated to match. Full restore and concurrent-signup rehearsal of this new version are NOT TESTED.
- **FAILED / medium — suspension race.** The trade suspension check previously read without a conflicting row lock. The local migration locks the profile until the transaction completes. A real two-session race test is NOT TESTED.
- **FAILED / medium — direct RPC accepts an unexpired signed-out session token.** A copied valid token can reach the trade RPC without a live-session check; runtime reproduction is NOT TESTED and no fix is included. A compatible session revocation strategy needs design and isolated API testing.
- **FAILED / medium — backup destination matching was substring-based.** A lookalike connection string could pass target checks. The local script now parses and checks the expected direct host or local stack host/port. This check alone does not independently establish remote-account ownership.

## Actual verification

- PASSED: SQL migration applied to a disposable database containing a synthetic stand-in; controlled test-clock checks immediately before, at, and after opening passed. The same migration was applied to a second disposable database containing the actual local installed trade function definition; a prelaunch call returned the existing closed-season error. The latter test does not cover live PostgREST authorization or post-opening trading.
- PASSED: a disposable database dump included synthetic Auth, game, private-schema and sequence data in one dump. Unit test exercises parsed destination restrictions and mock dump selectors; backup syntax, backend TypeScript, and whitespace checks passed.
- PASSED: production-only dependency advisory metadata reported zero vulnerabilities for the application and backend packages at time of scan; this is not proof that all dependencies are safe.
- NOT TESTED: real API role matrix, real invitation creation and reuse, full trade/reset/engine suite with this migration, independent-session trade/suspension race, scheduler failures, bypass attempts, full restore, security advisors, hosted configuration and billing. Existing test harnesses reset shared local state; they were not run against the shared stack. A separate full local stack with different project identity and ports is required. The guard also requires controlled-clock handling in the trade-based regression suite.

## Contract and frontend handoff

Opening is November 2, 2026, 7:00 AM Pacific (15:00 UTC). The temporary guard returns the existing `SEASON_CLOSED` error before that time. It exposes no queue position, admission, server clock, or frontend countdown contract. Do not claim access is locked globally or that reaching zero means admission. The user approved up to 100 admissions at opening and subsequent minute batches, in persistent order, including offline players; existing users enroll on first prelaunch visit. Design and implement those contracts jointly before release.

## Privacy and recovery facts

The existing architecture collects chosen usernames, password hashes, session records including IP/user-agent, invite redemption metadata, game records, request logs, and pseudonymous rate-limit/shared-browser records. Actual provider log retention is NOT VERIFIED. Existing erasure tooling is documented in `PRIVACY_AND_RECOVERY.md`; ledger records remain linked to pseudonymous identifiers. Confirm actual deployed behavior and legal wording before disclosure. Existing documentation says no human alert destination was agreed and no verified production backup was available; these are historical findings, not freshly verified production status.

For recovery, follow `PRIVACY_AND_RECOVERY.md` for the halt, rollback and restore workflow, after reviewing its warnings about destructive restore, database and Auth users versus provider settings, credentials, files and configuration. The revised backup/restore workflow must be rehearsed in an isolated environment before relying on it. Never perform these steps against production without explicit approval.

## Remaining decisions and release blockers

Choose a human alert destination and backup owner/schedule; verify provider retention and spending controls without assuming alerts are hard caps. Implement and verify the full access/admission control, validate sign-out behavior, and obtain current advisor results and full isolated regression/recovery evidence. Integrate this work on top of the latest approved backend and frontend, review the shared contract, and obtain explicit production-change approval before deploying or applying migrations.
