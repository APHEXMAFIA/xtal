# Operator panel: frontend handoff and security gate

## Status

The `/operator` page always returns 404. It has no sign-in, enrollment, read endpoint, privileged API, or mutation. The unmounted `OperatorWorkspace` is a presentation component for a future server-authorized read-only route; its DTO shape is a proposal for coordination, not an implemented backend contract. It uses no browser secrets and performs no network requests. Financial, account, market, invitation, season, and security actions are absent. Never mount the component with real data based on a client-side flag, preview parameter, username, or user metadata.

The production trigger `xtal_private.on_auth_user_created` uses an ordinary invitation to create a profile and grant a wallet. Later migrations wrap/replace launch behavior. Neither normal signup nor an Auth admin create-user call is an approved operator-provisioning path until backend establishes and tests a separate path that cannot grant a profile, wallet, season membership, queue position, or ranking. Do not convert an existing player.

## Contract request to backend

1. An independently provisioned, protected operator identity and explicit revocation/disable outside this UI. Establish who may bootstrap and recover access, factor enrollment/replacement controls and audit, failed-attempt logging that survives a failed business transaction, and safe lockout recovery. No real user identifiers or authentication secrets in source, logs, handoffs, or UI.
2. For every route and any directly callable RPC: server-verified identity, explicit operator allowlist, valid live session and revocation check, MFA assurance `aal2`, age/idle/absolute lifetime enforcement, and deny-by-default. Authenticated does not imply operator. Fail closed if the authorization provider, database, or security controls are unavailable.
3. Separate read-only operations with narrowly scoped DTOs and bounded server-side search, filters and pagination. Include last-observed time and unknown/unavailable states; never infer backup success from configuration alone. Do not return credentials, tokens, factor details, internal auth addresses, private identifiers without a justified need, or unrestricted SQL. Prevent caching of responses and sensitive HTML.
4. For future mutations, reauthenticate through a supported factor challenge and record server-verified proof of fresh verification, bound to the operator, live session, operation identity, exact target, action, parameters, reason and expiry. Lock and revalidate authorization, state and proof at execution. Require one-time consumption, replay-safe operation IDs, and persisted outcomes. `aal2`, token refresh, or a client clock alone is not freshness. Define stale/expired/failed/unknown results; do not auto-repeat an uncertain mutation.
5. Require CSRF/origin protection, bounded bodies and rates, no GET mutations, auditable successes and durable failed-security-attempt logging, safe error handling, and concurrency/rollback tests. Financial mutations need append-only ledger and audit entries in the same transaction, explicit independent reconciliation, and approved rules. Operator-triggered events remain disabled pending economic and player-disclosure decisions.

## Provider and framework facts

Supabase documents `aal2` as evidence that a second factor was used, not a guarantee that it was used recently. Its docs also warn that factor unenrollment may not lower the token's assurance until refresh; authorization must account for factor/session revocation. Supabase documents a JWT `session_id` that can be checked against `auth.sessions` after sign-out. A token that merely has not expired is not enough.

- https://supabase.com/docs/guides/auth/auth-mfa
- https://supabase.com/docs/guides/auth/auth-mfa/totp
- https://supabase.com/docs/guides/local-development/cli/config
- https://supabase.com/docs/guides/auth/sessions
- https://supabase.com/docs/guides/database/postgres/row-level-security
- https://nextjs.org/docs/app/guides/authentication

A phishing-resistant factor is preferred if the actual XTAL deployment supports it; availability, configuration and recovery have not been verified. The checked-in local Supabase config disables TOTP enrollment and verification and leaves WebAuthn configuration commented out. That local configuration is not evidence of hosted Auth settings. Current provider docs describe WebAuthn configuration and TOTP APIs; inspect the actual XTAL Auth project and test factors in an isolated environment before choosing. TOTP is an established fallback, not phishing-resistant. Do not enable MFA globally or make provider-setting changes as part of this frontend branch. AAL checking must use validated server-side claims and an authorized database path, not trust an unverified browser decode.

## Rollout gates and rollback

- Merge no frontend operator access until backend contract, separate provisioning, factor recovery, live session validation, MFA checks and emergency disable are demonstrated using synthetic identities in a verified isolated XTAL environment.
- Verify player flows, anonymous/ordinary-player/wrong-operator/password-only/expired/revoked/step-up cases, direct RPC denial, audit durability, cross-origin requests and no-store behavior. Financial actions require additional conservation, concurrency and rollback tests.
- User must explicitly approve the exact production target, migrations, provisioning and deployment. This branch makes no production changes.
- To roll back this frontend-only branch, do not deploy it, or revert its commit in a new reviewed change. If an operator or privileged data has been provisioned, revocation and data retention require a separate backend-owned runbook; this document does not claim those changes are reversible.
