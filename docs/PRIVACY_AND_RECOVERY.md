# XTAL: stored data, deletion, monitoring and recovery (2026-10-29)

Verified facts for the privacy page (Codex) and the operator. Sources are the live XTAL project `nabjcpynsvmafijknawd`
(read-only queries, 2026-10-29/30), the migrations in this repository, and the local stack. Anything not checked is
marked **NOT VERIFIED**.

## 1. What is stored, where, and for how long

| Data | Where | Personal? | Retention (measured or in code) |
|---|---|---|---|
| Username (lowercase letters, digits, `_`) and an identical display name | `public.profiles` | A pseudonym the player chose; players cannot edit it later | Kept; removed by erasure (section 2) |
| Internal sign-in address `username@xtal.local`, password **hash** (bcrypt), created and last-sign-in times, metadata `{username}` | Supabase Auth (`auth.users`, `auth.identities`) | The address is not a real mailbox. No phone, no real email is collected | Kept; scrubbed by erasure |
| Session records: **IP address and user agent**, timestamps | Supabase Auth (`auth.sessions`, `auth.refresh_tokens`) | Yes (IP) | While a session lives; deleted on sign-out and by erasure. Supabase's own retention beyond that: NOT VERIFIED |
| Auth and API request logs (IP, path, status) | Supabase dashboard logs; Vercel request logs | Yes (IP) | Provider retention per plan: NOT VERIFIED. The application writes only fixed messages and never logs bodies, passwords, codes or join URLs |
| Fake-money records: wallets, holdings, **ledger** (every grant, trade, engine move), leaderboard history | `public.*` | Keyed by a random id; no name inside | Kept (append-only). Engine rows: about 2,300 per day at about 330 bytes each |
| Invite codes (code, batch, used-by random id, used time, expiry) | `public.invite_codes` | Not linked to a real person anywhere in the database | Kept |
| Join rate-limit rows: an HMAC of the client IP and a time (the raw IP is never stored) | `xtal_private.join_attempts` | Pseudonymous hash | Rows older than 1 day are deleted on the next join attempt; a last row can linger until then |
| Shared-browser flag: an HMAC of a random cookie token, user id, first/last time | `xtal_private.browser_signins` | Pseudonymous | Deleted after 30 days without use (daily job) |
| Price ticks (market history) | `xtal_private.price_ticks` | No | Deleted for a season when the next one opens |
| Job and engine error logs (fixed codes, no player data) | `xtal_private.*` | No | Engine errors: last 500; job history: 7 days |
| Query statistics (normalised SQL, no values) | `pg_stat_statements` | No | Supabase-managed |

**Not collected:** real names, school names, personal email addresses, phone numbers, payment details, locations,
device fingerprints. Real names exist only in the operator's private handout file outside the repository and database.

**Cookies set by the server** (all `HttpOnly`, `SameSite=Lax`, `Secure` in production):
- `sb-<project ref>-auth-token` (possibly `.0`, `.1`): the Supabase session. The name reveals the project ref, which is not a secret.
- `xtal_b`: a random token for the shared-browser flag, one year. The database only ever sees its HMAC.
Browser storage used by the frontend (preferences) is Codex's inventory to confirm.

**Providers:** Supabase (database, Auth; Free plan, region us-east-2), Vercel (hosting, Hobby), GitHub (code only; no personal data in the repository).
No analytics, error-tracking or email provider is installed (`package.json` has none; Auth sends no mail because the addresses are not real).

## 2. Account removal

**Problem found:** every table pointing at a player is `ON DELETE RESTRICT` and the ledger is append-only, so deleting an
Auth user fails for anyone with history (`launch-audit.test.ts`: "Database error deleting user"). Before this change there
was no supported way to honour a removal request.

**Supported now (migration `20261030000000_player_erasure.sql`, local only until released):**

```bash
cd backend && npx tsx scripts/admin.ts players erase USERNAME --yes      # remote needs --yes and XTAL_DATABASE_URL
```

It replaces the username with `removed_<random>`, rewrites the sign-in address to an unusable placeholder, clears the
password hash and metadata, bans the Auth user, deletes its identities, **sessions (IP and user agent)** and refresh
tokens, deletes its shared-browser rows, and suspends the profile (not ranked, no cash in later seasons). It is permanent.

**What remains, and why:** wallet, holding and ledger rows and the invite row stay, tied only to a random id with nothing
personal attached. Deleting them would break the conservation checks and past standings. This is the ledger-retention
conflict: a person's *identity* can be removed; the anonymous game record cannot. The privacy page should say exactly that.
Tested by `backend/tests/erasure.test.ts` (identity gone, old password and placeholder cannot sign in, a token issued before
erasure cannot trade, money record and invariants unchanged, leaderboard hides them, no player or server key can call it).
Supabase-side log retention for that person's past requests is outside the application's control.

## 3. Monitoring and alerts

| Signal | Where it appears | Notifies anyone? |
|---|---|---|
| Money invariant fails (hourly pg_cron, nightly Vercel cron fallback) | Trading halts, engine turns off, row in `xtal_private.admin_alerts`; cron route returns 500 into Vercel logs | **No.** Nobody is told |
| A scheduled job throws | `admin_alerts` (`job_failed`), `job_heartbeat` | **No** |
| Engine step throws | `engine_errors` (max 1 per minute); market freezes, trades continue | **No** |
| Site down or slow | Nothing in place | **No** |

**There is no agreed alert destination.** That is a launch decision (section 7). Free options that need the owner's own
account: an uptime monitor that fetches the site and sends email; Supabase and Vercel account emails for pausing and usage
limits (both already go to the account owner's address). `admin.ts check`, `alerts`, `jobs` and `engine status` show everything on demand:

```bash
cd backend && npx tsx scripts/admin.ts check ; npx tsx scripts/admin.ts alerts ; npx tsx scripts/admin.ts jobs ; npx tsx scripts/admin.ts engine status
```

Housekeeping found in production on 2026-10-30 (not changed, needs the operator's OK): 2 unacknowledged `job_failed`
alerts and 2 heartbeat rows for removed jobs (`rotation`, `leaderboard`), plus 3 `engine_errors` rows, all from 2026-10-29
before the engine WHERE fix. They would hide a real alert if left.

## 4. Halt, rollback, recovery

**Stop trading (reversible, seconds):** `admin.ts season halt` / `season resume` (resume re-runs the invariant check and refuses on a violation).
**Stop the market moving:** `admin.ts engine off` / `engine on` (never replays a backlog).
**Stop everything:** pause the Vercel project (`vercel` dashboard or `update_project`/`pause_project`); the database keeps its state.
**Roll back the app:** promote the previous READY deployment in Vercel (instant; no database change). Releases are Git-source deployments of one tested commit.
**A failed or blocked weekly reset:** `run_job('season_clock')` runs at minute 1 of every hour. If the reset throws, it sets `TRADING_HALTED = 1` and writes a `job_failed` alert; if it cannot open a season (no 2-10 approved coins) it leaves the old season open, writes `reset_blocked` and tries again next hour. Either way the public queue does not admit anyone, because admission needs a fresh post-cutoff season (`launch_season_ready()`). Recover: fix the cause, run `select xtal_private.run_job('season_clock');` once (a second run returns `NOT_DUE`, never a second reset), then, only if it had halted, `admin.ts season resume`. A reset that exceeds the job's 120 s statement timeout is cancelled without an alert (only `cron.job_run_details` shows it); check that table after 6:01 PM.
**Do not run `admin_schedule_jobs` before the beta scrub has finished:** it unschedules every `xtal-%` job, which includes `xtal-beta-scrub`. If it was run, re-create the scrub with `select cron.schedule('xtal-beta-scrub', '* * * * *', 'select xtal_private.scrub_expired_beta()');` (the scrub removes its own job once it has run after the cutoff).
**Roll back a migration:** migrations are forward-only. Prepare a reverse migration for the specific change and review it; never edit applied files. For data damage, restore from backup (below).
**Auth, secrets and configuration are not in the database backup:** Auth *users* are (only if `auth.users` and `auth.identities` are dumped, which `scripts/backup.sh` does); Auth *settings*, API keys, Vercel environment variables (`SUPABASE_SECRET_KEY`, `JOIN_IP_HMAC_SECRET`, `CRON_SECRET`), domain and cron settings are not. Keep them in the owner's password manager.
Changing `JOIN_IP_HMAC_SECRET` only resets pseudonymous rate-limit and shared-browser hashes.

## 5. Backups (the Supabase Free plan has none)

Per Supabase's backup documentation, automatic daily backups exist only on Pro and above; Free-plan projects are advised to
export with `db dump` and keep off-site copies. Free projects are also paused after low activity over 7 days (restorable for 90 days).
So today **there is no recovery copy of the database at all.**

```bash
cd backend && XTAL_DATABASE_URL='postgresql://postgres@db.nabjcpynsvmafijknawd.supabase.co:5432/postgres' ./scripts/backup.sh
```

Leave the password out of the URL; the script asks for it without echoing it, so it never lands in shell history or the
process list. The direct host is IPv6-only. On 2026-10-31 this Mac reached it over IPv6, but Docker Desktop could not, so
`backup.sh`'s Docker fallback fails for the direct host: install `pg_dump` (`brew install libpq`, free) or use the
session pooler URL from the dashboard's Connect panel (`postgres.nabjcpynsvmafijknawd@aws-N-us-east-2.pooler.supabase.com:5432`),
which the script also accepts.

Writes `~/XTAL-private/backups/xtal-<UTC time>.sql.gz` (mode 0600, refuses any other project). It contains password hashes:
never commit it, copy it off this Mac. `backup.sh` itself has **not** been run (it needs the database password and
`pg_dump`/Docker). The revised single-snapshot backup and restore rehearsal have not yet been exercised against a full isolated XTAL stack.

**Restore (rehearsed locally on 2026-10-30, `npx tsx scripts/restore-rehearsal.ts`: PASSED):**
1. New Supabase project in the XTAL organisation (or the same one after the damage is understood); apply all migrations in order.
2. In one session: `set session_replication_role = replica;` then `truncate table <every table in public and xtal_private> restart identity cascade;` (migrations pre-seed config rows, so a plain load fails with duplicate keys: found by the rehearsal).
3. Load the dump into that session. Replica mode stops the join gate and ledger guards from firing during the load.
4. Run `select xtal_private.check_invariants();` (must be `[]`), sign in as a restored player with the original password, make one trade.
5. Re-enter the Auth settings and Vercel variables by hand; re-run `admin_schedule_jobs(true)`; point `NEXT_PUBLIC_SUPABASE_URL` and the keys at the new project if it is new.
What the rehearsal proved: counts and a checksum of wallets, holdings, ledger, pools, profiles, invites, ticks and Auth users (including password hashes) match after a rebuild from an empty database; invariants clean; original password works; the next trade succeeds (sequences continue). What it did **not** prove: a restore into the hosted project, and the Supabase-managed pieces listed above.
The earlier rehearsal used two independent dumps and did not test concurrent signup. The revised script uses one dump with explicit table patterns. On 2026-10-31 the rehearsal was extended to the launch tables and rerun; see the launch approval packet for its result. It now also checks the launch queue (positions and admission times), the beta registry, seasons, tickers, standings history, config (including a hand-changed value), engine config, market state, Auth identities and every sequence's position.
**Not in the dump, re-create by hand after a restore:** `auth.sessions` (everyone signs in again; the launch gate needs a live session), the hourly/daily cron jobs (`admin_schedule_jobs(true)`, mindful of the beta-scrub note in section 4), Auth settings, API keys and the Vercel variables.

## 6. Data the privacy page can state (handoff)

- Collected: chosen username; an internal sign-in address that is not a real email; password stored only as a hash; fake-money activity; IP address and browser type in short-lived session and server logs.
- Never collected: real names, school, email, phone, payment, location.
- Shared with: Supabase (database, sign-in) and Vercel (hosting) as processors; nobody else; no ads, analytics or trackers.
- Cookies: sign-in session and one anonymous browser token, both HttpOnly.
- Removal: ask the operator; the username, sign-in and sessions are removed and the account becomes an anonymous placeholder; anonymous game history stays because it is part of past standings.
- Do **not** claim: automatic deletion, a fixed log-retention period, backups, encryption beyond what the providers do, or that IPs are never stored (they are, in Auth sessions/logs).
Real names appear nowhere in the product. Players choose their username; the operator should tell them not to use their real name.

## 7. Decisions for the operator

1. Backups: run `backup.sh` before Nov 2 and on a schedule you will keep (say, before each Sunday reset), or move to Pro (paid; includes daily backups and no pausing). Needs your approval to spend.
2. Alert destination: pick one (an uptime monitor emailing you; your own phone via the Supabase/Vercel account emails). Needs your account.
3. Apply the erasure migration and the header change in the next approved release.
4. Dashboard changes (yours): rename the project (its name contains a personal email address). Turn off Auth public sign-up: the repository's `supabase/config.toml` has it off and `join.test.ts` asserts it, but production has it on (checked 2026-10-31), so with a valid invite code someone could sign up through the Auth API directly and skip the join route's per-address rate limit (codes stay single-use). Every account the app makes uses the server's admin call, which this setting does not affect. Disable legacy API keys only after the dashboard shows them unused (the app reads the publishable and secret key variables, but the Vercel values were not inspected). Remove the Preview scope from the two public Supabase variables.
