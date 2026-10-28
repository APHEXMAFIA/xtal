# Profile handoff — backend dependency pending

Updated 2026-10-27. This handoff is recorded locally; it has not been sent to or accepted by Claude.

## Inspection and ownership

The actual application is in the XTAL repository. The static card-market prototype remains unchanged. No Profile route, authenticated-user provider, session subscription, sign-out mechanism, or implemented backend routes existed at inspection. `lib/contracts.ts` and `lib/api.ts` remain earlier proposals. The sign-in form intentionally makes no network requests. Those files and Claude-owned schema, auth, migrations, backend routes, and infrastructure were not changed.

Codex owns the new `/profile` frontend, account navigation, display model, state controller, fixtures, styles, and tests. There is no new wire contract or guessed endpoint. The only previously modified file at inspection was generated `next-env.d.ts`; it was not manually edited (Next.js regenerates it during checks).

## What exists

- `/profile` with username-only identity, current-season rank/percent return, retained personal results, and Sign out.
- A shared header account link opens the route from Market. Sidebar order remains Market, Portfolio, Leaderboard, Trades, Friends.
- Normal mode reports unavailable and can retry its source. It never substitutes sample data.
- Development only: `/profile?preview=1` loads an explicitly fictional identity and results. Its Sign out is disabled, with no mock session success.
- The display/controller handles loading, error with retry, signed-out/expired sessions with the existing `/sign-in` link, missing records, no active season, unranked, empty history, and pending/error/success sign-out states when a real source is supplied.
- No cash/holdings duplication, identity editing, uploads, bios, public profiles, password-reset system, email settings, or social features.

## Required integration from Claude

Provide an agreed server-authorized read of the _current authenticated player_, identified from the session only. Never accept a client user ID to authorize it. Required data: username; active season identity/label or no active season; backend-calculated current rank and return or explicit unranked/unavailable values; retained personal season IDs/labels, final ranks, and returns. Keep absence, expired session, and request failure distinct.

The existing Snapshot proposal does not fully support these cases: ranks are non-null numbers, personal history must be selected from public standings, and no working authenticated source exists. Confirm the actual contract rather than making those assumptions authoritative. Avoid private wallet/holdings fields in the Profile payload.

`lib/profile.ts` defines a **frontend adapter seam**, not an HTTP/RPC schema:

- `read(signal)` returns a validated display result or a typed failure. It takes no user ID. Its implementation must use the real session and uncached authoritative reads.
- `signOut()` is optional until a real session-revocation mechanism is connected. Resolve only after the session has ended; throw on failure. No mock success is permitted. The frontend blocks repeated submissions while pending, hides the profile on confirmed success, and uses full replacement navigation to `/sign-in`. On failure it revalidates the profile instead of assuming the session survived.
- Optional `subscribe(callback)` bridges real auth state changes into a fresh read. The page also revalidates on `pageshow`, including back/forward restoration.

Adapt real data into `PlayerProfile`. This view model uses integer strings for ranks and returns in basis points, preserving values above JS safe integer limits. Return formatting converts the supplied scale to text only; it never recomputes economy performance. Reject malformed data and internal-address identities before rendering. Current validation rejects usernames containing `@` or control characters.

Before enabling live access, backend/server-route session guards must prevent protected results from being served to signed-out users, including refresh and back/forward navigation. Browser state clearing alone is not authorization. Confirm no-cache/session-revocation behavior and test against actual sessions. No successful sign-in/sign-out or protected-content enforcement is claimed by this frontend pass.

## Development-only review states

Add `&state=` to `/profile?preview=1`:

| State                    | Demonstrates                                                 |
| ------------------------ | ------------------------------------------------------------ |
| `default`                | Fictional username and season results                        |
| `loading`                | Delayed loading then sample results                          |
| `error-once`             | First fixture read fails; Try again succeeds                 |
| `missing`                | Missing profile record                                       |
| `no-season`              | No active season, retained history stays visible             |
| `unranked`               | Rank/return not yet available                                |
| `empty`                  | No previous seasons                                          |
| `signed-out` / `expired` | Sign-in access states; no profile data rendered              |
| `long`                   | Long pseudonymous username and integers above JS safe limits |

Production ignores the preview/state query and uses the unavailable source until integration. Fixture code is dynamically loaded only inside development-preview server branches. Fixtures simulate display states only, not real auth, session revocation, or financial results.

## Isolation

XTAL is separate from Scafter. Do not modify, reuse, connect to, or deploy to Scafter resources or inspect secrets. Verify both the connected account and the specific target resource belong to XTAL before any external operation. No external account, database, credentials, migrations, deployment, or Git configuration changes were used in this task.
