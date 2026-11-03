# Staff panels: owner and moderator

Requested by the owner on 2026-11-02. The panel at `/operator` now has two roles, each with its own login, password and
authenticator app. Neither login is a player: neither has a wallet, holdings or a leaderboard place.

- Migration: `supabase/migrations/20261103040000_staff_panels.sql`. It builds on Codex's `operator_boundary`
  (20261101203253): same singleton identity, pinned TOTP factor, AAL2, live session, one-hour and ten-minute idle limits.
- Server: `lib/server/operator.ts` (`/api/operator/[operation]`). Panel: `components/operator/staff-panel.tsx`,
  `components/operator/operator-access.tsx`. Players: `components/site-notices.tsx`, `app/api/xtal/notices/route.ts`.
- Tests: `backend/tests/staff-panels.test.ts` (roles, limits, banner and pop-ups, presence and delayed feed,
  fresh-code market actions and audit, revocation) and `backend/tests/operator-http.test.ts` (browser sign-in, 404 when off).

## Who can do what

The database decides, not the browser. Every staff function checks the role first and refuses with `DENIED`, which the
server turns into 403.

| | Owner | Moderator |
|---|---|---|
| Totals: online now, players, trades today, trading open or paused | yes | yes |
| Who is online, by name (seen in the last 5 minutes) | yes | yes |
| Trade feed | real time | 5 minutes late |
| Post and clear the banner | yes | yes |
| Pop-up to one player or everyone | yes | no |
| Market: each coin against its start price, active glides | yes | no |
| Glide a coin to a price, with an optional banner announcement | yes, fresh code | no |
| Stop a glide | yes, fresh code | no |
| Pause or resume all trading | yes, fresh code | no |
| Player inspection: balances, holdings, recent trades (Codex's read-only view) | yes | no |
| Suspend or restore a player (no change to balances or holdings) | yes, fresh code | no |

"Fresh code" means an authenticator code entered on this session within the last five minutes. The Market tab asks for
one before each action.

What the moderator can never see: balances, holdings, engine settings, glides, target prices, or anything about where a
price is heading. The moderator cannot give a player cash or coins, because no staff function does that for either role.

Not built, on purpose: financial corrections (giving or taking cash or coins). They need their own reviewed design: a
check bound to the exact correction, and ledger entries that keep the books balanced. Until then the panel has no such
control and the database has no such staff function.

What remains a moderator risk: banner text is free-form, so a moderator could post a misleading message. Each banner
records who posted it (`owner` or `moderator`) and the text in the audit log, and the owner can clear it.

## Departure from the operator candidate's gate

`docs/OPERATOR_SECURITY.md` says the operator boundary has no market controls and must not gain them without an
action-bound step-up (verification tied to the exact action and parameters, used once). The owner asked for market
controls, so this release adds glide, stop glide, and pause or resume trading. It also adds suspending or restoring a
player, which `backend/scripts/admin.ts players suspend` already did from the command line. They use a lighter check:

- owner role, with the pinned factor, AAL2, a live session and the idle limits, as before;
- an authenticator code entered within five minutes. This is recent re-verification, not bound to one action;
- each action and its audit entry commit in one transaction;
- the actions call the existing `admin_engine_glide`, `admin_engine_glide_stop` and `admin_set_trading_halted`.
  Resuming trading still refuses while the books don't balance. `staff_suspend` sets `profiles.suspended_at` and
  `suspended_note` (a reason is required to suspend), as the command-line script does.

There is still nothing that changes balances, holdings, invitations, seasons or tickers.

## Players

- Banner: one at a time, shown across the top of the app (beside the sidebar on wide screens), with a × that hides it
  in that browser until a new banner is posted. It can expire after a number of hours or stay until cleared.
- Pop-ups: up to three unread cards at the bottom right, each with "Got it", which marks it read for that player. They
  expire after 7 days. The banner and pop-ups are not shown on `/operator`.
- Both arrive through `GET /api/xtal/notices`, checked on load, every 60 seconds while the tab is visible, and when the
  tab comes back into view. That adds about one request per minute per open tab; the market itself polls about every
  15 seconds.
- Presence: the market poll (`get_market`) marks the player as seen, at most once every 20 seconds. "Online" means seen
  in the last five minutes.

## Audit

Every staff change is written to `xtal_private.operator_audit` with `role`, `action` and `detail`: banner text, notice
recipient, glide symbol, target, hours, whether it was announced, and the player and reason for a suspension. Staff reads (overview, trades, market) are logged
at most once a minute per action.

## Release (each step needs the owner's approval)

Order matters: the app's notices endpoint needs the migration, and Vercel variables take effect only on the next deploy.

1. **Preflight.** XTAL ownership, `main` unchanged, migration count, hashes. Save the current
   `pg_get_functiondef` of `xtal_private.on_auth_user_created()` and `public.get_market(bigint)` for rollback. The
   migration patches both by anchor and aborts (`STAFF_JOIN_REVIEW_REQUIRED` or `STAFF_MARKET_REVIEW_REQUIRED`)
   if production differs from what was tested.
2. **Apply** `20261103040000_staff_panels.sql` (sha256 recorded in the approval), then check grants, invariants and that
   both identities exist disabled.
3. **Authenticator.** Confirm TOTP multi-factor is on in Supabase (Authentication → Multi-Factor). It is on by default.
4. **Owner login.** The owner runs, in their own terminal, never pasting the output into chat:

   ```bash
   cd backend && NEXT_PUBLIC_SUPABASE_URL=https://nabjcpynsvmafijknawd.supabase.co NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<publishable key> npx tsx scripts/provision-staff.ts owner
   ```

   It asks for a Supabase secret key, hidden. Make a new one for this in Project Settings → API Keys and delete it
   afterwards. The script prints two short SQL statements. They contain no secrets: the first is a SHA-256 digest, the
   second is IDs. Run them in the Supabase SQL editor or ask the release session to run them. The QR code opens on the
   owner's screen; scan it with the owner's authenticator app. The script prints the login and password once: save
   both in a password manager.
5. **Moderator login.** Same command with `moderator`, with the moderator present: the QR code must go on *their* phone.
   Give them the password privately and never in a group chat.
6. **Vercel (production):** `XTAL_OPERATOR_LOGIN`, `XTAL_MODERATOR_LOGIN` (the two logins; not passwords),
   `XTAL_OPERATOR_ORIGIN=https://xtal-market.vercel.app`, `XTAL_OPERATOR_ENABLED=true`. None is `NEXT_PUBLIC`.
7. **Ship.** Fast-forward `main` to the approved commit and deploy that commit.
8. **Live checks:** `/operator` loads; both roles sign in; the moderator gets 403 on market, pop-ups and players;
   a banner shows for a player and clears; no runtime errors.

## Turning it off

- Hide the panel: remove `XTAL_OPERATOR_ENABLED` and redeploy, or roll back to the previous deployment. This does not
  stop direct calls, so also do the next step.
- Disable a login, effective at its next request:
  `update xtal_private.operator_identity set enabled = false where singleton;` for the owner, or
  `update xtal_private.moderator_identity set enabled = false where singleton;` for the moderator.
  Then sign the account out everywhere in Supabase (Authentication → Users) and check that no `auth.sessions` rows
  remain for it.
- Clear the banner: `update xtal_private.announcements set cleared_at = now() where cleared_at is null;`

## Starting a login over (lost phone, failed setup)

Run these in order, replacing `<kind>` with `operator` for the owner or `moderator`, and `<user id>` with that login's
user id. Then run the setup script again.

```sql
update xtal_private.<kind>_identity
   set user_id = null, factor_id = null, enabled = false, bootstrap_digest = null, bootstrap_expires_at = null
 where singleton;
delete from xtal_private.operator_sessions where user_id = '<user id>';
```

Then delete the user in Supabase (Authentication → Users). The identity row and `operator_sessions` both reference
the account, so the delete fails until both statements above have run.

## Rolling back the database

The migration adds tables and functions and changes two existing functions: the join trigger also skips the moderator,
and `get_market` also records presence. Disabling both logins makes everything else inert. A full removal is a
reviewed follow-up migration that drops the staff functions and tables and restores the two saved function bodies
from preflight.

## Local checks

`backend/scripts/provision-staff-local.ts` creates a synthetic owner and moderator on a disposable stack only, and
writes their secrets to a private file. Run the tests with the disposable-stack variables:

```bash
cd backend && XTAL_DISPOSABLE_DB=<id> XTAL_SUPABASE_WORKDIR=<dir> npx tsx --test tests/staff-panels.test.ts tests/operator-http.test.ts
```
