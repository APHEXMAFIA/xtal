# Prism account link — XTAL side

Prism (prismchat.vercel.app, built by Gabe) is the provider; XTAL is the client. XTAL learns only the
player's Prism username and an opaque link id. Prism learns nothing about XTAL. Branch `claude/prism-link`.
**Not live**: needs the migration, three Vercel settings and a deploy, each with the owner's approval.

## Flow

1. Settings → Linked apps → **Link Prism** calls `POST /link/prism/start` (same-site fetch). It answers
   `{location}` and the page opens it; a form redirect would be blocked by the site CSP `form-action 'self'`. The
   server checks the session, refuses suspended/beta/already-linked accounts, makes a 32-byte `state` and a
   PKCE verifier, stores the verifier encrypted under `sha256(state)` for 10 minutes, sets the `state` in an
   HttpOnly `SameSite=Lax` cookie scoped to `/link/prism`, and redirects to
   `https://prismchat.vercel.app/link?client_id&redirect_uri&state&code_challenge&code_challenge_method=S256`.
2. Prism's Allow page redirects to `GET /link/prism?code&state` (or `?error=…&state`).
3. XTAL checks the `state` against the cookie and against a pending link of the **same signed-in account**,
   then swaps the code on the server (`POST /api/link`, action `token`, with the client secret), stores the
   key **encrypted** (AES-256-GCM, app-held key), and redirects to `/settings?prism=<result>` with
   `Referrer-Policy: no-referrer`.
4. `GET /api/xtal/prism` returns `{available, linked, username, active}` for the player's own account,
   rechecking the key with Prism at most every 10 minutes. `POST /api/xtal/prism {action:"unlink"}` removes
   the link here and on Prism.

Results shown in Settings: `linked`, `cancelled`, `prism_already_linked`, `already_linked_here`, `expired`,
`signed_out`, `rate_limited`, `unavailable`, `error`.

## Rules implemented

- One Prism link per XTAL account and one XTAL account per link (`prism_links` primary key and unique `link_id`).
- Only signed-in, active, non-beta accounts. The section is hidden for the others, and the server refuses them.
- The key never reaches the browser or the database in clear. The routes never return it or the link id.
- A key that Prism answers 401 for marks the link "not active on Prism", but keeps it: Prism keeps the link
  through a ban, and the key works again if the ban is lifted. The player can still unlink.
- Unlink always removes the link on XTAL at once. If Prism is unreachable, the unlink waits in
  `prism_unlink_queue` and the daily cleanup cron (`/api/cron/beta-cleanup`) retries it, up to 30 days.
- Account erasure (`admin_erase_player`) queues the Prism unlink and deletes the link.
- Starting is limited to 10 per hour per account. A pending link lasts 10 minutes and one per account.
- If the server lost a race (already linked, or the link id is taken), it unlinks the new key on Prism
  right away, so Prism never keeps a link XTAL doesn't know.

## Database (migration `20261103020000_prism_link.sql`)

Three private tables (`prism_links`, `prism_link_pending`, `prism_unlink_queue`) with RLS on and no grants.
There are ten `public.server_prism_*` functions, EXECUTE for `service_role` only. They are called by the
routes after `auth.getUser()` has verified the session. One trigger, `profiles_prism_forget`, runs on erasure.
No player-callable function exists.

## Configuration (server-only environment variables)

| Variable | Production | Local test (xtal-dev) |
|---|---|---|
| `PRISM_BASE_URL` | `https://prismchat.vercel.app` | same, or a local fake |
| `PRISM_CLIENT_ID` | `xtal` | `xtal-dev` |
| `PRISM_CLIENT_SECRET` | already set (sensitive), fingerprint `c1623278…` | `~/XTAL-private/prism-dev-client-secret` |
| `PRISM_REDIRECT_URI` | `https://xtal-market.vercel.app/link/prism` | `http://127.0.0.1:3620/link/prism` |
| `PRISM_KEY_ENCRYPTION_KEY` | new: 32 random bytes, base64url, sensitive | random per run |

If any of them is missing, the feature is off and the Settings section is hidden.

## Tests

- `backend/tests/prism-link.test.ts` (6, database): grants, eligibility, one-to-one, pending expiry and
  ownership, rate limit, status/mark/unlink, erasure queue and retry limit.
- `backend/tests/prism-link-http.test.ts` (6, real routes and sessions against a local fake Prism that
  enforces the contract): the full link, state cookie flags, encrypted key, no key or link id in responses,
  cancel/already-linked/refused code, tampered, missing and another player's state, cross-site start,
  signed-out start, dead/revived keys and renamed usernames, unlink, Prism down → queue → cron, erasure,
  suspended accounts.
- `tests/prism-server.test.ts` (4, unit): encryption round trip and tamper detection, PKCE S256, Allow URL,
  the off switch. `tests/security-headers.test.ts` covers `no-referrer` on `/link/prism`.

## Release (needs approval of each exact step)

1. Apply `20261103020000_prism_link.sql` to `nabjcpynsvmafijknawd` and verify (tables private, functions
   service-role only, trigger, invariants).
2. Add Vercel production env vars to `prj_A1T7j9FDcS8nIP3oxuzKV9xXo8fj`: `PRISM_BASE_URL`, `PRISM_CLIENT_ID=xtal`,
   `PRISM_REDIRECT_URI`, and a new sensitive `PRISM_KEY_ENCRYPTION_KEY`. `PRISM_CLIENT_SECRET` is already there.
3. Fast-forward `main` and deploy that SHA.
4. Signed-out checks (`/api/xtal/prism` 401, cross-site start 403), then one real link and unlink by the owner.

Rollback: remove `PRISM_CLIENT_ID` from Vercel and redeploy. The feature turns off and the section
disappears. Revoking `service_role` EXECUTE on the `server_prism_*` functions also stops it. Unlink existing
links first if Prism should forget them.
