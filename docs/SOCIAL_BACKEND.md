# Friends, blocking and cash ranking — backend contract

Owner: Claude (backend). Frontend: Codex (`codex/settings-social-ui`). Migration
`supabase/migrations/20261103000000_friends_and_cash_ranking.sql`. Not applied to production.

## Decisions implemented (owner, 2 Nov 2026)

- Another player is shown as `{id, username, rank, returnBps}` only. `rank`/`returnBps` are the current
  season's return rank and return in basis points (decimal strings), or `null` when the player has no
  ranked wallet this season. No cash, holdings, trades, account or auth data.
- Friends: exact username lookup, then a request the other player accepts.
- Blocking: stops new requests both ways (the blocked player gets `PLAYER_UNAVAILABLE`, never "blocked"),
  withdraws pending requests between the two, and hides the blocked player from the blocker's lists. An
  existing friendship is kept and reappears on unblock. Unblock never creates or accepts a request.
- Cash ranking: current season, wallet cash (hundredths of an XT), all eligible players. Nothing else
  financial is shared.

## Routes (all `no-store`, contract v1 envelope `{v: 1, ...}`)

| Route | Body | 200 response |
|---|---|---|
| `GET /api/xtal/friends` | — | `{friends: Overview}` |
| `POST /api/xtal/friends` | `{kind, targetId, requestId?, idempotencyKey}` | `{friends: Overview}` after the command |
| `POST /api/xtal/friends/find` | `{username}` (RPC `find_player(p_name)`) | `{result: Lookup \| null}` |
| `GET /api/xtal/leaderboard/cash` | — | `{seasonId, leaderboard: [{rank, username, cashAtoms, isYou}]}` |

`Overview = {friends: Player[], incoming: {id, player}[], outgoing: {id, player}[], blocked: Player[]}`
(each at most 100, friends and blocked by username, requests newest first).
`Lookup = {player, relationship: none|friend|incoming|outgoing|blocked, requestId?}`; `requestId` is
present for incoming/outgoing. These are exactly the shapes in `lib/social.ts` and `lib/cash-leaderboard.ts`.

`kind` is one of request, accept, decline, cancel, remove, block, unblock. `targetId` is the opaque `id`
from an earlier response (a random UUID per player, not the account id). `requestId` is the request's `id`
(needed for accept, decline, cancel). `idempotencyKey` is a fresh UUID per user action.

POSTs must come from this site (`Origin` check, 403 `FORBIDDEN` otherwise). Bodies over 4 KB are refused.

## Errors

| Status | Code | Meaning | `lib/social-live.ts` maps to |
|---|---|---|---|
| 401 | `SESSION_EXPIRED` | no live session | `session` |
| 400 | `INVALID_REQUEST`, `INVALID_REQUEST_ID` | malformed body, unknown kind, yourself as target | `request` |
| 409 | `PLAYER_UNAVAILABLE` | target missing, suspended, erased, beta, blocking you, or inbox full | `conflict` |
| 409 | `UNBLOCK_FIRST` | you blocked them; unblock before request/accept | `conflict` |
| 409 | `LIMIT_REACHED` | 100 friends, 100 pending sent, or 100 blocks | `conflict` |
| 409 | `REQUEST_ID_REUSED` | same idempotency key, different command | `conflict` |
| 409 | `RATE_LIMITED` | see limits | `rate-limit` |
| 403 | `NOT_A_PLAYER`, `ACCOUNT_SUSPENDED` | caller cannot use social features | `unavailable` (with code) |
| 409 | `SEASON_CLOSED` | cash ranking only: market gate closed (also for a token without a live session, same as `/leaderboard`) | `unavailable` (with code) |
| 503 | `UNAVAILABLE` | database/network failure; the command may or may not have applied | `request`, no code (unknown outcome) |

All 4xx codes are definite: nothing changed. After a 503 on a command, read the overview before retrying;
retrying with the same idempotency key is safe (it replays without acting twice).

`SocialFault.code` carries the server code for definite refusals. The Friends page shows a plain message
for `PLAYER_UNAVAILABLE`, `UNBLOCK_FIRST`, `LIMIT_REACHED`, `RATE_LIMITED` and `INVALID_REQUEST`
(`definiteRefusals` in `lib/social.ts`) and reloads the list; a fault without a code (5xx, network) keeps
the "could not be confirmed, refresh the list" behaviour because the command may have applied. A failed
load without a code shows "Friends could not be loaded. Retry", not "not available yet".

## Semantics

- Stale commands are not errors: accepting a canceled, declined or expired request, declining or canceling
  something already gone, removing a non-friend, blocking twice, unblocking a non-blocked player all change
  nothing and return the current overview. The page reads the outcome from the overview (as
  `friendActionMessage` already does).
- Crossed requests: if B already asked A, A's request to B makes them friends at once.
- Requests expire after 30 days: hidden, cannot be accepted; a new request replaces an expired one (new id).
- Concurrency: one command per player at a time, and commands on the same pair run one at a time. Tested:
  simultaneous crossed requests always end in one friendship and no requests; a double-submitted accept
  with the same key applies once.
- Unavailable players (suspended, erased, beta) disappear from lookups and from everyone's lists. A
  suspension keeps their data hidden; lifting it restores it.
- Erasure (`admin_erase_player`) deletes all of the player's requests, friendships, blocks, opaque id and
  rate-limit/replay rows, in both directions.

## Limits

Lookups: 30 per 10 minutes per player (misses count, so usernames cannot be enumerated quickly).
Commands: 60 per 10 minutes; new requests 20 per hour. Lists cap at 100 entries each.
Rate-limit and replay rows are kept 1 day.

## Security

- Six new tables in `xtal_private`, RLS on, no grants to anon/authenticated. Players reach them only
  through `get_friends`, `find_player`, `friend_action`, `get_cash_leaderboard` (SECURITY DEFINER,
  `search_path = ''`, EXECUTE for `authenticated` only). The actor is `auth.uid()` with a live
  `auth.sessions` row; nothing the client sends can choose who acts.
- Helper functions (`xtal_private.social_*`) are executable by no client role.
- No service-role key is used by these routes; they run as the signed-in player.

## Tests

- `backend/tests/social.test.ts` (15, database; includes "being friends opens nothing private"): access matrix, lookup privacy cases, rate limits, every
  command, duplicates and replay, self, crossed/stale/expired, block/unblock, two-player concurrency,
  suspension and erasure, cash ranking ties/suspension/gate, invariants.
- `backend/tests/social-http.test.ts` (3, real routes and real sessions; needs `XTAL_APP_URL`): signed-out
  401s, cross-site 403s, a full two-player flow validated by the site's own `validateFriends` /
  `validateLookup` / `validateCashRanking`, exact cash atoms against wallets.
- `tests/social-live.test.ts` (4, unit): adapter routes and bodies, every answer → fault mapping, cash season check.

## Not done / open

- Production: nothing applied. Applying needs the owner's approval of this exact migration, then a deploy
  of the routes and adapters.
- Past-season cash ranking: not served. Closed seasons' wallets still exist, but showing them was not
  part of the approval; the adapter reports `history: false`.
- No notifications, chat or activity feed (not approved).
