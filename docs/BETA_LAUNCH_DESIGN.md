# Temporary beta: implementation constraints

Status: implemented and rehearsed in an isolated XTAL environment. Production activation and four real beta accounts are still pending. The shared-environment release must apply both beta migrations, deploy the matching frontend and provision accounts with the private one-time bootstrap.

The four temporary accounts must be identified by a protected server-side registry, not by usernames or user-editable JWT metadata. The user chose to use the existing season for beta and end beta access Sunday November 1 at 6 PM Pacific (2026-11-02 02:00 UTC). The ordinary weekly reset should produce the fresh public season, with public admission still scheduled for Monday 7 AM Pacific (2026-11-02 15:00 UTC). Production changes require the explicit review and approval specified in the request.

## Existing behavior that an implementation must address

- `seasons_one_open` permits one open season. The user now explicitly accepts beta trading in the existing economy before its Sunday reset. Regular accounts must remain blocked before public admission; beta trades must not carry into the fresh post-reset pools.
- The profile insert trigger normally puts every new profile in the public launch queue. The beta registry excludes its four designated accounts from that trigger and uses separate high-entropy registration tokens, without consuming public invite codes. The signup trigger grants beta accounts a wallet in the current season.
- `xtal_private.open_season` grants every eligible profile a wallet. A server-side guard prevents beta identities receiving wallets after the cutoff. Beta season history is hidden from public players, including season lists, profiles, rankings, charts and directly readable public tables.
- The local `beta_launch_reset_gate` requires a post-cutoff, open and seeded season before admitting or authorizing public players. It has not been applied in production.
- Trade functions share an advisory season lock with the reset. Deadline handling must use the database clock after acquiring the relevant locks, and check at the transaction boundary so a transaction started before the deadline cannot commit beta activity afterward. Duplicate or delayed transition jobs must never reseed or reset an active launch season.
- Financial rows continue to refer to pseudonymous profiles. The profile-to-Auth foreign key is replaced by a matching insertion check and a deletion guard that allows only registered, scrubbed beta accounts to be deleted; other profile deletions remain restricted. A database job scrubs identities and sessions after cutoff. A daily Vercel worker uses the supported Auth admin API to delete them, retaining the anonymous ledger. Hobby scheduling may delay actual deletion within the hour; access is independently denied at cutoff and deletion retries daily.
- Account creation and Auth deletion are separate from database transactions. Provisioning uses protected slots and a resumable one-time bootstrap, and cleanup uses persisted stages and retries. Credentials belong only in a restricted local file; they are not generated or logged by this document.

## Required isolated verification

Use synthetic users through real Auth and player-role API paths. Exercise ordinary and beta access before, at and after the deadline; direct RPCs; queue exclusion; independent concurrent trades and transitions; duplicate jobs; scheduler delays; deletion failures; and restart/retry. Verify beta audit records remain isolated, real accounts and queue positions survive, launch pools and grants are fresh, and both seasons satisfy ledger conservation. Do not treat a frontend flag, a closed tab, or successful Auth deletion as a substitute for server-side expiry.
