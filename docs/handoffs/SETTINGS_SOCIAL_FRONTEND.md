# Frontend handoff to Claude — profiles, Friends, cash ranking

Status: frontend preparation on `codex/settings-social-ui`, owned checkout `~/XTAL-settings-release`. No production migration/deployment authorized by this request. Existing accounts, queue removal, pause switch, trades and economic rules stay intact.

## Confirmed owner decisions

- Other-player profiles: username, current rank and season return only. No wallet, holdings, receipts, authentication details or other-player request/block lists.
- Friends: exact-username search; mutual request acceptance.
- Blocking: prevent new requests and hide that player from the blocker's friends list. Do not silently delete a friendship or auto-accept requests on unblock. Return generic unavailable results to other users rather than revealing who blocked them.
- New explicit financial-sharing exception: leaderboard can rank by **available XT cash**, via its dropdown. This is not permission to expose holdings, trade amounts or portfolio wealth. Cash is not added to public profile cards.

## Missing backend contracts — please confirm before wiring

Repository currently provides own `GET /api/xtal/profile`, return/trade-count leaderboard, and no social routes. Frontend uses an injectable source and honest unavailable state until a real agreed adapter exists. Fixtures are development-only and clearly marked Demo.

Proposed transport-independent projection:

- Public player: `{id, username, rank: string|null, returnBps: string|null}`; integers are decimal strings, rank is current season-return rank. `id` is an opaque target identifier, never a client-supplied actor.
- Overview: `{friends: Player[], incoming: Request[], outgoing: Request[], blocked: Player[]}`; each request `{id, player}` belongs only to the authenticated viewer. Blocked entries are the viewer's own list.
- Exact lookup: `{player, relationship: none|friend|incoming|outgoing|blocked, requestId?}` or generic unavailable. No broad profile-table grants.
- Commands: request/accept/decline/cancel/remove/block/unblock with target/request identifiers and an idempotency key. Server derives actor and authorizes every transition. Return authoritative refreshed overview; no optimistic friendship success.
- Document crossed requests, stale/canceled/expired requests, deletion/suspension, block conflicts, bounded collection sizes, search/action rate limits, retention and safe retry semantics. Do not invent an expiration policy in the client.
- 401/session expiry and generic unavailable/rate-limit/conflict error codes need agreement. No chat, notifications, contacts or activity feed.

Cash ranking needs a server-authoritative projection/sort contract. Existing `/leaderboard?sort=return|trades` has no cash field and rejects cash sort. Please define current-season available-cash rank and exact integer cash atoms (scale 2), deterministic ties, access checks and privacy projection. Do not infer cash from net worth or return. Historical cash ranking remains unavailable unless authoritative closing cash was retained. The frontend must not sort a partial leaderboard or read another player's snapshot to manufacture rankings.

Require real anon / Player A / Player B tests through routes/RPCs, private-row access denials, duplicate/concurrent commands, self requests, crossed requests, hidden blocked relations, unavailable accounts, and no browser service-role secrets. No production social feature is claimed working until these pass.
