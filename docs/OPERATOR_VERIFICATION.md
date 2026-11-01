# Operator candidate verification — 2026-11-01

Candidate: `codex/operator-auth-readonly`, rebased on main revision `7b0a22bbbea2c85fc12d6deb8ab07eb64721da3c`, preserving the concurrent engine release. It includes the earlier disabled frontend from `882cb46e6bd0e9fe3df9403356a32db04d40ba20`. Migration SHA-256: `2f447c7e72305895d942044289fbf6b00f286aef70ccea20ff2180f89807d233`. Final exact candidate SHA is recorded in the coordination log and delivery. This candidate is not deployed.

Environment: owned checkout `~/XTAL-operator-frontend`; disposable Supabase `xtal-launch-audit`, API 58421/database 58422; actual Next production build on loopback 3472 and headless installed Chrome. Synthetic identities only. No hosted data or accounts used. TOTP was enabled only in that stack's local configuration. Full migration replay includes the 32 baseline migrations plus the prepared operator migration.

| Area | Result | Evidence and limits |
|---|---|---|
| Operator database boundary | PASSED | 14/14 tests: Auth-admin bootstrap isolation and scrubbing; anonymous/player/wrong-session/AAL1/metadata denial; authorized holdings/receipts/cash/liquidation value; emergency disable; pinned-factor changes; idle/absolute/revoked session denial; table grants/service-role denial; persistent limiter; bad bootstrap; parallel reads; durable denied audit; audit-failure rollback; copied-session revocation. SQL fixtures exercise authenticated/anonymous roles, not merely service-role clients. |
| Real Auth and browser | PASSED | Actual password login, TOTP enrollment/challenge/verify and PostgREST; copied unexpired AAL2 token denied after Auth signout; Chrome operator login; password-only denial; untrusted origin denial; no-store; private Strict cookies; separate working player session preserved; inspection at 390/768/1440 without page overflow; operator disable clears displayed player details. |
| Default-disabled build | PASSED | Built UI and API return no-store 404 despite forged flags, preview query and cookies. |
| Unit/render checks | PASSED | 130/130, including exact-origin tests and default-off behavior. |
| Static/build checks | PASSED | Frontend TypeScript, backend TypeScript, Next production build, whitespace check. |
| Existing player regression | PASSED, LIMITED | 61 passed, 0 failed, 3 skipped across join, access, account, concurrency, season, trade, trade identity and lockdown suites. The three existing request-identity HTTP cases require XTAL_APP_URL and were not run in this regression invocation. This is not a full backend/engine/launch rehearsal. |
| Migration installation | PASSED | Complete baseline + candidate migration chain replayed on disposable database; defaults remain disabled/empty. Existing grants, schedules and economic rules not changed. |
| Local security advisor | PASSED, LIMITED | CLI local security advisor returned no issues. This is not proof of absence of vulnerabilities or a hosted advisor result. |
| Sensitive action step-up and replay | NOT IMPLEMENTED | No sensitive mutation endpoints or controls. No action-bound verification or mutation idempotency is claimed. |
| Financial correction/conservation/reversal | NOT IMPLEMENTED | No changes to accounting or financial state in application functionality. Existing trading regressions passed as above. |
| Access/support/market/invite/season controls | NOT IMPLEMENTED | No exposed mutation capability. Subsequent stages require tested contracts and rules. |
| Recovery and provider MFA configuration | NOT TESTED in production | Controlled recovery is documented, not fully rehearsed. Hosted phishing-resistant support/settings, password policy and factor recovery need verification before enablement. |
| Operator monitoring/backup/retention | BLOCKED | No verified monitoring destination or actual backup evidence added. Job/invariant/backup cards deliberately say unverified/not run. Audit retention not decided. |
| Production rollout | BLOCKED | Requires exact approval for migration, dedicated identity/factor provisioning, server configuration, enablement and deployment. No production action performed. |

Verdict: **NO-GO for production operator enablement or sensitive controls.** The authentication/read-only stage is a tested isolated candidate. Remaining stages and rollout gates are listed in OPERATOR_SECURITY.md. Existing production remains outside this change.
