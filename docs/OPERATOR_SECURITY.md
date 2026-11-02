# Isolated operator candidate

This is a staged candidate, not a production release. The user authorized Codex to take over the isolated backend work on 2026-11-01. Production identity provisioning, migrations, enablement and deployment require approval of the exact candidate and XTAL target.

## Implemented boundary

- `/operator` remains 404 unless server configuration `XTAL_OPERATOR_ENABLED=true`. The default is disabled. The database also starts with its singleton operator identity disabled and empty. Neither a query parameter nor a browser flag enables it.
- A protected singleton identity is outside the player economy. Creating it requires an owner-staged, expiring SHA-256 digest of a random 256-bit, single-use bootstrap capability. Supabase Auth's established admin create-user API supplies that capability during creation. The BEFORE trigger validates and consumes it, strips it from metadata on insert and subsequent updates, and the existing join trigger skips only the protected UUID. Ordinary invitation handling remains intact. A separate profile trigger refuses to enroll that UUID in the player economy.
- Sign-in uses a server-configured operator login identifier and password through Supabase Auth. Password length is bounded to 16–72 bytes; provisioning must use a unique generated password. The login identifier is never returned to the browser. There is no registration, enrollment, factor replacement or recovery UI.
- Separate `xtal-operator-auth` cookies are HttpOnly, SameSite Strict and Secure in production. They preserve the player cookie namespace. The browser uses only XTAL routes; no Auth token, refresh token, password or factor secret is returned in JSON or stored in React persistence/localStorage.
- Every inspection goes through authenticated PostgREST and a scoped SECURITY DEFINER function. Both route and database fail closed. Database authorization requires the protected enabled UUID; JWT AAL2; a live, matching Auth session at AAL2; the owner's pinned, verified TOTP factor still present and matching the session; a non-banned account; a one-hour absolute lifetime from the Auth session creation; and a ten-minute server-enforced idle timeout. Opening the application session additionally requires a live Auth TOTP AMR verification within five minutes. Refreshing a JWT cannot extend the absolute or idle limits. Sign-out/session deletion revokes copied unexpired tokens at the database boundary.
- TOTP is the tested fallback, not phishing-resistant. Its local enrollment/verification was enabled only on the disposable `xtal-launch-audit` stack. Hosted factor settings and phishing-resistant alternatives remain UNVERIFIED. Do not change hosted settings or imply those checks passed.
- State-changing cookie requests require an exact configured origin, including scheme; forwarded-host headers are not trusted. JSON bodies use the existing 4096-byte streaming bound. Upstream calls have eight-second timeouts; the route has a thirty-second platform duration bound. There are no GET mutations.
- Fixed database-backed global buckets allow ten sign-in attempts and ten MFA attempts per five minutes. Inspection is limited to thirty successful reads per session per minute. No raw network identifiers are collected. The global authentication limit can be deliberately exhausted by outsiders: this conservative lockout/availability tradeoff must be accepted or replaced with a reviewed deployment-level control before enablement; no paid service was added.
- Successful read audits commit atomically before data is returned. Failed inspections return a denied result instead of raising, so their bounded audit survives transaction completion. Denied inspection audit entries are sampled at most once a minute in separate operator/other buckets. Authentication attempts and limiter exhaustion are recorded at fixed bucket transitions; these are aggregate records, not a claim that every failed password has an attributable audit row. Provider logging is a separate layer.
- New private tables have RLS enabled and all API-role table privileges revoked. Public RPC execution is explicitly scoped. Service-role access alone cannot invoke the player-data RPC. Audit records have no dashboard mutation path; database owners can still change them. Audit retention is not yet decided, so no pruning is installed.

## Read contract

`POST /api/operator/sign-in {password}` returns `{v:1,requiresMfa:true}` only after the configured account authenticates and a pinned verified factor is found. `POST /api/operator/verify {code}` performs a real challenge/verification against the pinned factor, then independently authorizes the database inspection. `POST /api/operator/inspect {search?,offset?}` checks the current Auth identity and calls `operator_inspect`. `POST /api/operator/sign-out {}` revokes the current operator Auth session. Responses are no-store; errors are sanitized stable codes. Never automatically retry a failed authentication request.

Inspection returns at most 25 players per page, 20 current-season receipts per player, holdings, cash and liquidation net worth, rank, return, and admission state. Amounts are authoritative integer strings, cash scale 2 and coins scale 6. Valuations use the existing database liquidation function and standings. There are no browser balance calculations. Server search is bounded to 20 characters and offsets to 1000. Local filters apply to the loaded page. User IDs, Auth addresses, invitation codes and factor details are absent. Trading/engine configuration is read from the database; job, invariant and backup cards explicitly remain unverified rather than implying successful checks.

Sensitive details clear when the tab hides or after local inactivity. There is no background keep-alive. The backend remains authoritative even if browser code is modified. An in-flight response cannot restore hidden-tab details.

## Owner controls

These controls are present and default off. The page and its routes return 404 unless `XTAL_OPERATOR_ENABLED=true`. The database also refuses every call unless the protected operator identity is enabled and the live session passes the existing operator check. A normal player session cannot call them successfully. The service role is not granted execute.

The operator reviews an action, the database stores that exact action for five minutes, and a second call applies it only when the action, target, and reason still match. The screen asks the operator to type CONFIRM before that second call. Cancelling does not apply it. Each accepted, refused, and replayed call writes `xtal_private.operator_audit`.

- **Pause trading** sets `TRADING_HALTED` so new trades are rejected. **Resume trading** clears it only when `check_invariants()` is empty. A broken economy stays paused.
- **Players** are the existing read-only list. Suspend and unsuspend change that player's suspension flag. A suspended player still cannot trade.
- **Invites** can be generated in a new batch of at most 20, or an unused code can be revoked. Generated codes are shown once after confirmation. The audit row stores the batch and a fingerprint, not the raw code.
- **Alerts** from `xtal_private.admin_alerts` can be marked acknowledged. The screen shows the kind and a short summary, not player identifiers buried in the stored detail.
- **Move cash** transfers a positive integer amount from one player's open-season wallet to another's. Both sides are ledger rows of type `transfer` sharing one id, and the pair must sum to zero. The action is refused when the sender lacks the cash or the accounting checks are already failing. It does not create cash, grants, or pool reserves.
- **Announcement** sets the banner every player sees at the top of the app: a message, a style of info, warning, or success, and an optional expiry. **Clear** takes it down. The same prepare, CONFIRM, and audit path applies. Players can hide a banner on their own device. The screen also shows "Trading paused" while trading is halted and "Season ends in X" during the last 24 hours of a season. Each player has a notification list of their own trades, sell-cooldown endings, coin pauses, season changes, and announcements. No email or push is sent.

No control bypasses row level security from the browser. The browser calls the operator's own authenticated API, which calls `operator_prepare` / `operator_commit`. Those functions are the only path that mutates these rows for this screen.

Enable this only after the migration below has been reviewed for the exact XTAL database. Do not apply it to the Supabase organizations or projects named `scatter` or `My Project`, and do not turn the flag on during that review.

1. Keep `XTAL_OPERATOR_ENABLED` unset and the operator identity disabled.
2. Apply `supabase/migrations/20261102120000_operator_actions.sql` and then `supabase/migrations/20261102143000_announcements_and_notifications.sql` only to a database whose ownership is verified as XTAL. There is no new environment variable. Players see the banner and the notification bell once that second migration is on the database. Do not apply either migration while reviewing this change.
3. Provision the operator with the existing bootstrap, password, and pinned TOTP steps. Do not convert a player.
4. Set the server-only `XTAL_OPERATOR_LOGIN` and `XTAL_OPERATOR_ORIGIN`. Set `XTAL_OPERATOR_ENABLED=true` last, after a denied-player check on that target.
5. To stop it immediately, set `xtal_private.operator_identity.enabled` false and revoke the operator's Auth sessions. Turning off the app flag hides the page, but direct RPC access also stops when the identity is disabled.

Lost responses for the same confirmation return the stored result and do not apply a transfer twice. Reversal of a transfer is another confirmed transfer in the other direction. Hosted MFA settings, backups, and production rollout remain unverified.

Ticker approval, season reset, password reset, and engine switches are still not on this screen. Hosted MFA settings, backups, and a production rollout have not been verified. Do not enable the flag near launch until those gates are accepted. Preserve automatic schedules and the economic rules.

## Provisioning and recovery packet — prepared, not executed in production

1. Verify XTAL ownership and approved exact SHA, migration digest and target. Review hosted MFA capability/settings and choose the supported factor. Obtain separate approval before applying the migration or changing provider settings. Keep the app flag and database identity disabled.
2. On a trusted operator workstation, generate a random 32-byte bootstrap token in memory. In an owner-authorized transaction stage only its SHA-256 hex digest and a five-minute expiry in the singleton identity. Do not place the raw token in shell arguments, history, source, logs, reports or chat. Abort if an identity already exists. This is a sole-operator capability, not a public invite.
3. Through the established Auth admin create-user API create a new dedicated identity with a unique generated password and the capability in `user_metadata.xtal_operator_bootstrap`. Use a private server-side script/session with request logging disabled. The capability is stripped before storage and on Auth's follow-up metadata update. Do not use ordinary signup or convert an existing player. Read back and assert the bootstrap is consumed and absent from both metadata objects. Verify zero profiles, wallets, holdings, grants, queue entries and leaderboard membership for the UUID.
4. On that trusted workstation, use supported Auth password sign-in and TOTP enroll/challenge/verify. Transfer the authenticator secret privately to the operator; never save it to project artifacts. Pin the verified factor UUID in the protected singleton through owner-only access. The application offers no enrollment/replacement bypass. Verify factor ownership and type before enabling the database row. Verify the hosted password policy as well; the application sign-in length check is not a replacement for provider enforcement on direct Auth API calls.
5. Configure the new server-only variables through a separately approved XTAL deployment: `XTAL_OPERATOR_LOGIN`, `XTAL_OPERATOR_ORIGIN` (canonical HTTPS origin, no trailing slash), and, only after acceptance testing, `XTAL_OPERATOR_ENABLED=true`. None is a NEXT_PUBLIC variable. Verify denied role/MFA/revocation cases on the actual approved deployment before real data use.
6. Emergency disable: owner-authorized `update xtal_private.operator_identity set enabled=false where singleton;` takes effect at the next RPC. Revoke the operator's Auth sessions using supported Auth administration; explicitly verify no matching `auth.sessions` rows remain. Do not assume clearing cookies is revocation. Disabling the app flag alone does not disable direct RPCs.
7. Lost-factor recovery requires out-of-band owner verification, database disable, supported Auth session revocation and controlled factor removal/re-enrollment from the trusted workstation, then deliberate pin replacement and the full denial/revocation tests. There is no recovery code, secondary operator or password-only fallback in the application. If owner/provider access is lost, access remains blocked; operational recovery is NOT fully rehearsed in this candidate.

The raw creation/enrollment request can contain secrets before database stripping. Do not assume provider or workstation logs are safe without inspection. Never request production credentials in chat. No production identity, factor or secret was generated by this work.

## Decisions made while you were away

| Decision and reason | Affected paths/contracts | Application | Rollback and limits |
|---|---|---|---|
| Implement only the tested auth/read stages; keep consequential actions unavailable | operator routes, workspace, migration | local candidate only | Keep both enable flags off and do not deploy. No financial mutation requires reversal. |
| Pin one TOTP factor; owner-only enrollment/recovery avoids password-only replacement | identity row and authorization function | disposable local stack only | Disable identity, revoke sessions, review a replacement factor path. Hosted settings unchanged. |
| One-hour absolute and ten-minute idle limits, fixed global authentication buckets | database authorization and limiter | disposable local stack only | Change in a reviewed migration; shorter sessions may require signing in again. Global limiter has the availability limitation above. |
| Manual read refresh and explicit unknown operational cards | read DTO and workspace | local frontend candidate | Restore the prior disabled frontend commit; no assertion of backup/job health is lost. |

For local test rollback, remove this candidate and rebuild the disposable stack from the baseline migrations. That destroys synthetic data; it is not a production rollback procedure. For a future deployed rollback, disable the protected identity and revoke sessions first, then restore the prior application SHA. Leave private audit data intact. Removing the migration requires restoring the exact baseline join function and removing dependent triggers/functions in a separately reviewed owner migration. Dropping audit data is destructive and has no verified recovery path here.

## Sources

- [Supabase TOTP MFA](https://supabase.com/docs/guides/auth/auth-mfa/totp): supported enrollment/challenge/verify flow.
- [Supabase sessions](https://supabase.com/docs/guides/auth/sessions): live `session_id` lookup and token revocation limitations.
- [Supabase MFA](https://supabase.com/docs/guides/auth/auth-mfa): assurance and factor lifecycle.
- [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security): role grants and definer boundaries.
- [Next authentication](https://nextjs.org/docs/app/guides/authentication): authorization at the data boundary, not only presentation.

Verification results and exact candidate revision are recorded in coordination and the final delivery. Do not infer production coverage from the local tests.
