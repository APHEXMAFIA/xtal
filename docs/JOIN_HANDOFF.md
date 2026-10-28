# Join and sign-in handoff (backend → frontend)

Status: implemented and tested on the local XTAL stack. The hardening migration
`20261028003720_invite_hardening.sql` is applied to the XTAL production project and verified
(2026-10-27). No launch codes exist.

## Routes

All bodies are JSON (`Content-Type: application/json`, max 4 KB). Every response has `v: 1` and
`Cache-Control: no-store`. Requests must come from the same site (the browser's `Origin`).

### POST `/api/xtal/join`

Request: `{ "username": string, "password": string, "code": string }`

| Field | Server rule |
| --- | --- |
| `username` | trimmed and lowercased, then 3–20 of `a-z 0-9 _`; must pass the name filter; unique |
| `password` | 8–72 bytes |
| `code` | trimmed and uppercased, then 8 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` |

Success, `200`:

```json
{ "v": 1, "joined": true, "signedIn": true, "username": "moonkid" }
```

Session cookies are set on the same response. If `signedIn` is `false`, the account exists
and is usable: send the player to `/sign-in`.

Failure, always `400` with this exact body:

```json
{ "v": 1, "error": { "code": "INVALID_OR_USED_CODE" } }
```

This one response covers every failure: unknown or used code, a taken or filtered username, bad
input, rate limit, cross-site request, and database or Auth failure. The response never says
which one, so it can't reveal whether an account or code exists.

### POST `/api/xtal/sign-in`

Request: `{ "username", "password" }`; the username is trimmed and lowercased.

- `200 { "v": 1, "signedIn": true, "username": "moonkid" }`, with session cookies set.
- `400 { "v": 1, "error": { "code": "INVALID_CREDENTIALS" } }` covers a wrong password, an
  unknown username, and Supabase Auth's own sign-in rate limit, all with the same response.

### POST `/api/xtal/sign-out`

Body `{}`. Returns `200 { "v": 1, "signedOut": true }` and clears the cookies.

## Session behavior (tested)

- **Cookies:**
  - The session is held in HttpOnly cookies, `SameSite=Lax`, and `Secure` in production.
  - Browser JavaScript cannot read them.
  - The browser never talks to Supabase directly.
- **Expiry:**
  - Access tokens refresh automatically on any authenticated route.
  - Any route can answer `401 SESSION_EXPIRED`; send the player to `/sign-in`.
- **Authorization:**
  - Signed-out and forged cookies get `401` from `/profile` and `/snapshot`.
  - Every read and trade is authorized in Postgres from the session's user id, never from a client-supplied id.
- **Sign-out:** after sign-out, reusing the old cookies returns `401`; local test result: `401`.
- **Internal email:** the internal `username@xtal.local` address is never returned by any route.
  Never display it.

## What the existing join form should do

The integration branch (`integration/v1`) already has a connected form: `components/auth-form.tsx`
and `lib/api.ts`. In Codex's `codex/frontend-v1` checkout, the form still shows "unavailable".
Port the following:

1. **Before submitting, check format only:**
   - username format;
   - password at least 8 characters;
   - a code of 8 characters.

   Specific messages are fine here, because they reveal nothing. **Never check whether a code
   is valid or unused in the browser.**
2. **Submit** `{ username, password, code }` to `/api/xtal/join`. Disable the button while the
   request is pending; one click should send one request.
3. **Handle the result:**
   - `200` with `signedIn: true`: replace the page with `/`.
   - `200` with `signedIn: false`: go to `/sign-in`.
   - `400`: show one generic message. Suggested copy:
     "That didn't work. Check your invite code, or try a different username. Already joined?
     Sign in instead."
     Telling them to try a different username is safe and important: if the name is taken,
     the code is **not** used up, and the same code works again with another name.
   - A network error or `5xx`: "Couldn't reach XTAL. Try again." The code is used up only if the
     account was created. If that happened, the player can already sign in.
4. **Read the code from the URL fragment (decided):** cards use
   `https://<final address>/join#c=CODE`. The fragment is never sent to any server, so the code
   can't appear in Vercel, Next.js or proxy request logs.
   - `app/join/page.tsx` must stop reading `searchParams.c`. Read it in the client instead, from
     `new URLSearchParams(location.hash.slice(1)).get("c")`.
   - Prefill the field, then call `history.replaceState(null, "", "/join")`, so the code doesn't
     stay in the address bar, history, or screenshots.
   - Optional: still accept `?c=` if someone types it by hand, and clean it the same way. Never
     generate or print `?c=` links.
   - Add `Referrer-Policy: no-referrer` for `/join`.
5. **Don't log** the code, the full join URL, or the password, including in analytics or error reporting.
   POST bodies (code and password) are not logged by the server; checked locally.

## Atomicity and recovery

The Supabase Auth Admin API (`auth.admin.createUser`) creates the user in its own database
transaction. XTAL's triggers on `auth.users` run **inside that same transaction**:

- **`xtal_strip_invite_code` (BEFORE INSERT / UPDATE):** moves the code into a transaction-local
  setting and removes it from user metadata.
- **`xtal_on_auth_user_created` (AFTER INSERT):** in order, it
  - checks the username and code;
  - claims the code with `update … where used_by is null`, so only one transaction can win;
  - creates the profile, the season wallet and the grant.

If any step fails, the whole user creation rolls back: no user exists and the code stays unused.

**Tested:**

- **Concurrency:**
  - 12 concurrent Auth calls on one code create exactly 1 account.
  - 8 concurrent route calls on one code create exactly 1.
  - 12 concurrent joins with one username create 1.
- **Failure injection:** a failure after the code is claimed leaves 0 users, 0 profiles,
  0 wallets and the code unused. The same request then succeeds.

**The one step that is not atomic** is the sign-in after creation, a separate Auth call. If it
fails, or the response is lost after the account was committed:

- the account exists and is usable, and the code is used up;
- retrying the join gets the generic failure;
- signing in with the same username and password works (tested).

Nothing ends up in a state where a code is used up without a usable account, or an account
exists without a claimed code.

**Option for a decision (not built):** make join retries idempotent. When `createUser` fails, the
route would try signing in with the submitted username and password. If that works and the
account's claimed code matches the submitted one, it returns `joined: true`. This needs the
password, so it reveals nothing new, but it adds Auth sign-in calls on failed joins.

## Rate limiting

- **How it works:**
  - The limit is per client IP. The IP is hashed with `JOIN_IP_HMAC_SECRET` before storage,
    so raw IPs are never stored.
  - `JOIN_RATE_LIMIT` attempts are allowed per `JOIN_RATE_WINDOW_SECONDS`, currently **10 per
    15 minutes**. Every attempt counts, successes included.
  - The check is serialized per IP, so concurrent requests can't get past it.
  - Once the limit is hit, even a valid code is refused, and the code stays unused (tested).
  - On Vercel, the client IP comes from `x-forwarded-for`, which the platform sets.
- **Launch risk:** players joining together on one school or home network share one public IP.
  With 22 players, that limit blocks the 11th join for 15 minutes. **Decide before launch:**
  either raise `JOIN_RATE_LIMIT` for launch day (for example to 60), or count only failed
  attempts (a code change).

## Admin: registering and exporting launch codes

```bash
cd backend
# XTAL_DATABASE_URL must point at the confirmed XTAL production database.
npx tsx scripts/admin.ts invites --batch wave-1 --count 22 --target nabjcpynsvmafijknawd --yes
npx tsx scripts/admin.ts invites-status --batch wave-1 --yes
```

- **Target guard:**
  - `--target` must match the project in `XTAL_DATABASE_URL`, or the command creates nothing.
  - A batch name can only be used once.
- **Code generation:**
  - Codes come from `crypto.randomInt`, 8 characters from a 32-character alphabet, about 40 bits each.
  - The database enforces the format and uniqueness.
- **Output:**
  - The command writes `~/XTAL-private/invites-<target>-<batch>.csv` (or `$XTAL_PRIVATE_DIR`):
    folder mode 0700, file mode 0600, never overwritten.
  - It refuses to write inside any Git working tree.
  - The CSV is written before the database commit. If the commit fails, the file is deleted.
  - Columns are `code,batch`. For launch, leave `XTAL_PUBLIC_URL` unset: the CSV then holds
    codes only, and full links never sit in a file next to the codes. (If it is set, a `join_url`
    column is added in the `#c=` form.)
  - There are no names. Nothing secret is printed.
- **Batch names:** neutral only (`wave-1`, `wave-2`). Never a school, class, teacher, date or
  player name; the batch name is stored in the database.
- **Pairing with names:** codes are paired with names only outside the application, by whoever
  makes the cards. Codex builds each card link as `https://<final address>/join#c=<CODE>`.
- **Testing:** never use launch codes for tests. Tests create their own codes on the local stack only.
