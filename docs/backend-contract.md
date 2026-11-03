# XTAL backend wire contract — v1 (proposed by backend, awaiting Codex acceptance)

All routes are same-origin under `/api/xtal/`. Every JSON response carries `"v": 1`.
Errors are `{ "v": 1, "error": { "code": "<CODE>" } }` and never include internal detail.

## Units and representation

| Quantity | Unit | Wire form |
| --- | --- | --- |
| Cash | hundredths of XT (scale 2; 50.00 XT = `"5000"`) — since the live-market migration | decimal string |
| Coins | millionths of a coin (scale 6; 1 coin = `"1000000"`) | decimal string |
| Price | derived from `pool_cash / pool_coins` | `price_e8` = floor(cash × 10^8 / coins) as string = **XT per coin × 10^4** (show at scale 4). Display only. |
| Market version | bigint, increases on every pool change in commit order | decimal string |
| Percent return | basis points (1 bps = 0.01%) | signed decimal string, e.g. `"-125"` = −1.25% |
| Ids (ticker, season, receipt) | bigint | decimal string |
| Times | ISO-8601 with offset | string |

Never convert these strings to JavaScript `Number`. Requests send amounts as strings too:
`amount` must match `^[1-9][0-9]{0,18}$` (a JSON number is rejected with `INVALID_AMOUNT`).

**Amount meaning:** `buy` amount = cash spent (fee included). `sell` amount = coins sold.

## Session

- Cookie session (HttpOnly, SameSite=Lax, Secure in production) set by `join` and `sign-in`.
- Access tokens refresh transparently on any authenticated route. Any route may return
  `401 SESSION_EXPIRED`; the UI should send the player to `/sign-in`.
- POST routes reject cross-origin requests (`403 FORBIDDEN`; `join` and `sign-in` use their generic failures).
- Read routes (2026-10-28) don't call the Auth server. They need a session cookie, and PostgREST verifies the
  token: forged or expired tokens get `401`. After sign-out, a copied access token can still read its own
  player's data until it expires (at most the JWT lifetime). `/trade` still checks with the Auth server.

## Routes

### POST /join `{ username, password, code }`
- `username`: trimmed and lowercased by the server, then `^[a-z0-9_]{3,20}$`. `password`: 8–72 bytes.
  `code`: 8 chars from `A-H J-N P-Z 2-9` (case-insensitive). See `docs/JOIN_HANDOFF.md`.
- 200 `{ joined: true, signedIn: boolean, username }`. If `signedIn` is false, send the player to sign in.
- **Every** failure (bad/used code, taken or filtered username, malformed input, rate limit,
  cross-site request, database or Auth failure):
  400 `INVALID_OR_USED_CODE`. The UI may pre-validate username/password format client-side
  for friendlier messages, but must not claim to know why the server refused.

### POST /sign-in `{ username, password }` → 200 `{ signedIn: true, username }` | 400 `INVALID_CREDENTIALS`
### POST /sign-out → 200 `{ signedOut: true }`

### GET /snapshot
```jsonc
{
  "v": 1,
  "snapshot": {
    "server_time": "…",
    "season": { "id": "1", "starts_at": "…", "ends_at": "…",
                "status": "open" | "closed" | "halted" | "pending" | "none" } | null,
    "rules": { "fee_bps": "100", "min_trade_cash": "100", "max_trade_pct_bps": "500" },
    "player": { "username", "display_name", "in_season": true,
                "cash", "start_cash", "net_worth", "pct_return_bps", "rank",
                "last_receipt_id": "42" | null },
    "tickers": [ { "id", "symbol", "name", "pool_cash", "pool_coins", "price_e8", "max_trade_cash",
                   "seed_cash", "seed_coins", "change_bps" } ],
    "holdings": [ { "ticker_id", "coins", "liquidation_value" } ]
  },
  "leaderboard": [ { "rank": "1", "username": "…", "pct_return_bps": "0", "is_you": false } ],
  "seasons": [ { "id", "starts_at", "ends_at", "status": "open" | "closed", "number": 1 | null } ]
}
```

**Ticker season change (authoritative, computed in Postgres):**
- `seed_cash` (hundredths of XT) and `seed_coins` (millionths) are the pool's state when the season opened.
- `change_bps` = floor((price now / price at season start - 1) x 10^4), as a string in basis points, so
  `"-125"` = -1.25% and `"0"` = unchanged. Computed exactly from integers:
  floor((pool_cash x seed_coins - pool_coins x seed_cash) x 10^4 / (pool_coins x seed_cash)).
- Show it as is. Don't recompute it in the browser. It changes with trades and with price drift.
- `/market` polls return only `pool_cash`/`pool_coins`. To refresh a card's change between snapshots, use
  `lib/economy.ts` `changeBps(cash, coins, seedCash, seedCoins)`, an exact copy tested against the SQL, or
  wait for the next snapshot.
- `season.status` `closed` also covers "past `ends_at`, rollover not yet run" (trading is already refused).
- `net_worth` = cash + Σ full-position liquidation value after fees (see decisions).
- Leaderboard exposes only rank, username, percent return and `is_you` — never other players' cash, holdings or net worth.
- Empty market: `tickers: []`. Not in this season: `player.in_season = false`, numeric fields null.
- **`number` (additive, `20261102022207_season_display_number.sql`):** public display integer on each
  `get_seasons()` row and on `/market`'s `season` object. `null` means unlabeled (the beta season). Older
  payloads omit it. Show `Season ${number ?? id}`. Leaderboard, trades, and quotes still key off `id`.
  `get_profile()` has no display number; the `/profile` route copies it from `get_seasons()` onto
  `current.season` and each `history` row (null when the season is not listed, then labels use the id).

### GET /leaderboard?season=ID&sort=return|trades — `{ seasonId, sort, leaderboard: [...] }` (closed seasons read the final snapshot)
- **Rows:** `{ rank: "1", username, pct_return_bps: "125", trades: "3", is_you }`. `trades` = that player's completed
  buys + sells in that season; rejected trades don't count. Wealth is never included (user decision D4).
- **`sort=return` (default):** ranked by season return, as before. `sort=trades`: ranked by trade count, most first.
- **Ranks:** computed by the server. Equal values share a rank (1, 2, 2, 4). Rows come ordered by rank, then
  username. Suspended accounts never appear.
- **Errors:** a bad `sort` gets `400 INVALID_SORT`. `/snapshot`'s embedded leaderboard is always `sort=return`.
### GET /profile — own profile only (added 2026-10-26; migration `20261027051932_profile.sql`, applied to XTAL)
```json
{ "profile": {
  "username": "moon_trader",
  "current": { "season": { "id": "2", "starts_at": "…", "ends_at": "…", "status": "open" } | null,
               "ranked": true, "rank": "1", "pct_return_bps": "20", "players": "4" },
  "history": [ { "season_id": "1", "starts_at": "…", "ends_at": "…", "rank": "1", "pct_return_bps": "141", "players": "3" } ] } }
```
- Player from the session (`auth.uid()`); no parameters. 401 `SESSION_EXPIRED`; 403 `NOT_A_PLAYER` when the
  account has no profile row (never created on read).
- `current` uses the same `season_standings` calculation as `/leaderboard`; `ranked=false` (rank and return
  null) when the player has no wallet in the open season or there is no open season (`season: null`).
- `history` = the player's own `leaderboard_history` rows for closed seasons, newest first; `players` is the
  field size. No cash, net worth, holdings, other players or the internal auth email.

### GET /trades?season=ID — own receipts, newest first:
`{ trades: [ { receipt_id, ticker_id, side, gross_cash, fee, net_cash, coins, executed_at } ] }`

### POST /quote `{ tickerId, side, amount }`
```jsonc
{ "v": 1, "quote": { "ok": true, "code": "OK", "season_id", "ticker_id", "side", "amount",
  "gross_cash", "fee", "net_cash", "coins", "min_cash", "max_cash", "pool_cash", "pool_coins", "quoted_at" } }
```
- Indicative only; computed by the same function as execution. `ok: false` with a business `code`
  (below) is a normal 200 response so the ticket can show inline validation.
- buy: `gross_cash` = amount spent, `fee` burned, `net_cash` enters the pool, `coins` received.
- sell: `coins` = amount sold, `gross_cash` leaves the pool, `fee` burned, `net_cash` received.

### GET /market?since=VERSION — cheap poll (live market, 2026-10-27)
- Unchanged since `since`: `{ market: { version, changed: false, season: { id, status, number? } | null } }`.
  `number` is the same display integer as `get_seasons()`, or null.
- Changed (or no `since`): adds `pools: [{ ticker_id, cash, coins }]` for the open season and
  `ticks: [{ version, ticker_id, cash, coins, at }]` after `since` (oldest first). More than 500 new
  ticks: `ticks: []`, `ticks_truncated: true` — refetch charts with `/ticks`.
- `/snapshot` now carries `snapshot.version` to start polling from. Suggested cadence: 5 s while the
  player is active, 10 s visible but idle, none while hidden (poll on return), 0–1 s random jitter.
- Price changes between trades come from rotation. Ticks never say why a price moved.
- **`events` (engine v3, 2026-10-30, additive, in both the changed and unchanged answers):**
  `[{ ticker_id, phase: "warning" | "active", until }]`. `warning`: a big move starts on that coin at `until`
  (4 minutes' notice; the direction is never revealed). `active`: it is under way until `until`. Coins not listed
  have no event. Suggested UI: a "Trending" chip during `warning`, "Moving fast" during `active`. Old clients can
  ignore the field.

### GET /chart?ticker=ID&minutes=10|30|60|1440|10080 — one bounded chart window (2026-10-28)
```jsonc
{ "chart": { "ticker_id": "1", "minutes": 60, "bucket_seconds": 15, "from": "…", "to": "…",
             "market_version": "1234",
             "points": [ { "t": "…", "version": "1200", "price_e8": "234500", "catchup": false } ] } }   // oldest first
```
- **`catchup`:** `true` when the point's bucket contains a "while everyone was away" catch-up move. Draw the
  segment leading into that point dashed, like live `/market` ticks with `catchup: true`. The window's starting
  point is always `false`.
- **Points are real prices.** Each is the last price change inside its bucket, at the time it happened.
  Nothing is averaged or made up. The first point may sit exactly at `from`, carrying the price in effect
  when the window opened, so a quiet window draws a flat line at the right level.
- **Size:** at most 242 points per window (up to 241 time buckets that the window overlaps, plus the starting point). Buckets are 5 s (10 min), 10 s (30 min), 15 s (60 min),
  6 min (1 day) and 42 min (7 days). That's about 3 KB for 60 min and about 20 KB for 7 days, versus ~600 KB per
  ticker for the full `/ticks` history.
- **Ordering:** `version` strictly increases across points. The last point equals the live pool price as of
  `market_version`.
- **Errors:** a bad `minutes` gets `400 INVALID_RANGE`; a ticker that isn't in the open season gets
  `409 TICKER_UNAVAILABLE`.

### Keeping prices and charts fresh (recommended client flow, 2026-10-28)
1. **Load:** call `/snapshot`, then `/chart` for each visible ticker at the displayed range.
2. **Poll** `/market?since=<highest version you hold>`:
   - every 5 s while active, 15 s when idle for 60 s, never while hidden;
   - on return to the tab, poll once immediately.
3. **When `changed`:**
   - take prices from `pools`;
   - append `ticks` to charts, keeping only versions above the chart's last version, which dedupes them;
   - recompute each price as `price_e8 = floor(cash × 10^8 / coins)`;
   - don't call `/snapshot` or `/ticks` for this.
   - If `ticks_truncated`, refetch `/chart` for the visible tickers.
4. **Call `/snapshot` only:**
   - right after your own confirmed trade;
   - when the season id or status changes;
   - on returning to the tab;
   - otherwise at most once per 60 s while visible, for cash, holdings and rank.

   Between snapshots, holdings may be shown at `liquidationValue()` from `lib/economy.ts` (exact SQL parity),
   labeled as an estimate.
5. **Ordering:** ignore any response whose version is lower than the one you already show, so a stale response
   can't overwrite newer state.

### GET /ticks?ticker=ID&after=VERSION — full backfill (prefer `/chart`), open season, oldest first, up to 2000:
`{ ticks: [ { version, cash, coins, at } ] }`. Closed seasons keep hourly candles
(`get_candles(season, ticker)`: `hour, open_e8, high_e8, low_e8, close_e8`; no route yet).

### POST /trade `{ tickerId, side, amount, minOut?, requestId? }` → 200 `{ execution: { … }, replayed? }`
`minOut` (optional string): least coins (buy) or net cash (sell) accepted — send the quoted value.
A worse fill is refused with `409 SLIPPAGE`. One trade per player every 2 s (`409 RATE_LIMITED`).
Fields: `receipt_id, season_id, ticker_id, side, gross_cash, fee, net_cash, coins, wallet_cash,
holding_coins, pool_cash, pool_coins, executed_at` — the authoritative post-trade state.

Rejections (definite: nothing executed): 409 with one of the business codes; 401; 403 `NOT_A_PLAYER` /
`ACCOUNT_SUSPENDED`. A database rejection (SQLSTATE `XT400` from `xtal_private.raise_code`) rolls the whole
call back, so it is always definite: a code this list does not know yet comes back as `409 TRADE_REJECTED`,
never as `OUTCOME_UNKNOWN`. After `TICKER_PAUSED` or `SELL_COOLDOWN`, refetch `/snapshot` (or `/market`) for
`paused_until` / `sellable_at` and show when trading is possible again; the order can be placed after that time.

**Launch gate (since 2026-10-30):** every player function first checks `market_access_allowed()`: a live Auth
session, then either a beta account before the beta cutoff, or after public opening an admitted queue member while a
fresh post-cutoff season is open. Any refusal is `409 SEASON_CLOSED`. That covers not admitted yet, before opening, no
fresh season (e.g. a failed weekly reset; then even `/profile` is refused), and a signed-out or revoked session whose
access token has not expired yet. Only a missing or invalid token is `401`. The client cannot tell these apart from the
code alone; `/queue` (`launch_queue_status`) says whether the player is waiting.

**Ticker ids change every season:** the weekly reset copies the coins into new ticker rows. After a season change,
refetch `/snapshot` and never send an id from the previous season (it gets `TICKER_UNAVAILABLE`).

**503 `OUTCOME_UNKNOWN`** — the request may or may not have executed (timeout, lost connection, unexpected
database error). Do not retry automatically.
Reconcile: before submitting, remember `player.last_receipt_id`; after an unknown outcome, refetch
`/snapshot` (or `/trades`) and compare. A newer receipt means a trade executed (show it).

### Request identity (2026-11-01; migration `20261101120000_trade_request_identity.sql`; prepared, not released until approved)

Without it, a lost response after a committed trade can only be reconciled by comparing receipts, and nothing
stops a retry from trading twice. With it, an order has an identity the client chooses, and the database keeps the
outcome. It is optional on the wire: a `/trade` without `requestId` behaves exactly as above.

1. **Per order, make one `requestId`**: a random UUID (v4), stored with the order before it is sent (a retry sends the
   same id and the same `tickerId, side, amount, minOut`). Upper and lower case are the same id. Ids belong to the
   signed-in player; another player using the same id gets an independent order.
2. **`POST /trade { …, requestId }`** returns `{ execution, replayed }`. `replayed:false` is the first and only
   execution. `replayed:true` is the stored receipt of an order that already executed; nothing traded again.
   Sending the same id with a different intent is `409 REQUEST_ID_REUSED` (nothing runs). A definite rejection
   (any business code) is rolled back together with its record, so the same id may be sent again. A malformed id is
   `400 INVALID_REQUEST_ID`.
3. **On `503 OUTCOME_UNKNOWN`** (or a lost response, or a reload): call **`POST /trade/resolve { requestId }`**.
   It answers `{ resolution: { status: 'executed', execution } }` (the order executed: show it) or
   `{ resolution: { status: 'not_executed' } }`. The second answer is final: the id is sealed, so a copy of the order
   still in flight is refused with `409 REQUEST_ABANDONED` and can never execute. A resolve that itself fails
   (503 `UNAVAILABLE`) means ask again, not "not executed". Resolve is safe to repeat.
4. After `not_executed`, a new attempt needs a **new** `requestId`.

Guarantees (tested in `backend/tests/trade-identity.test.ts`): ten identical orders sent at once execute once; an
order racing its own resolve is either executed and reported executed, or sealed and refused; ids are per player and
the table is not readable through the API; replays and resolves pass the same launch gate as every player function
(`SEASON_CLOSED`); at most 600 records per player per hour can be created without trading (`RATE_LIMITED`); erasure
keeps working; records hold only a random id, the intent and the receipt, and `xtal_private.prune_trade_requests()`
(not scheduled) removes old ones.
What it does not do: it does not make a *different* order from another tab or device idempotent (different ids), and
the client must keep the id durable across reloads to resolve it after one.

## Business codes

| Code | Meaning (UI copy is Codex's) |
| --- | --- |
| `INVALID_AMOUNT` | not a positive integer string in range |
| `INVALID_SIDE` | side is not buy/sell |
| `BELOW_MINIMUM` | below `min_trade_cash` (cash basis, see decisions) |
| `ABOVE_MAXIMUM` | above the ticker's `max_trade_cash` (the larger of 5% of pool cash and the starting balance) |
| `ZERO_OUTPUT` | would receive 0 coins / 0 cash |
| `INSUFFICIENT_CASH` / `INSUFFICIENT_HOLDINGS` | not enough cash / coins |
| `TICKER_UNAVAILABLE` | not approved, not in the open season, or unknown |
| `SEASON_CLOSED` | no open season, or past `ends_at` |
| `TRADING_HALTED` | admin or invariant-check halt |
| `NOT_A_PLAYER` | signed in but no wallet this season |
| `RATE_LIMITED` | another trade by this player within 2 s (`TRADE_MIN_INTERVAL_MS`) |
| `SLIPPAGE` | the fill would be worse than `minOut` (price moved since the quote) |
| `TICKER_PAUSED` | price-band pause on this coin (`PRICE_BAND_*` config); 409, definite; see `paused_until` |
| `SELL_COOLDOWN` | sell within `SELL_COOLDOWN_SECONDS` of this player's latest buy of the coin; 409, definite; see `sellable_at` |
| `TRADE_REJECTED` | 409 on `/trade`: a definite database rejection with a code not listed here; nothing executed |
| `INVALID_VERSION` | 400: `since`/`after` is not a non-negative integer |
| `INVALID_RANGE` | 400: `/chart` `minutes` is not one of 10, 30, 60, 1440, 10080 |
| `INVALID_SORT` | 400: `/leaderboard` `sort` is not `return` or `trades` |
| `SESSION_EXPIRED` | 401 |
| `UNAVAILABLE` | 503 on reads; safe to retry reads |
| `INVALID_REQUEST_ID` | 400 on `/trade` and `/trade/resolve`: `requestId` is not a UUID |
| `REQUEST_ID_REUSED` | 409: this `requestId` already executed a different order; nothing ran |
| `REQUEST_ABANDONED` | 409: this `requestId` was resolved as not executed; send a new id |
| `OUTCOME_UNKNOWN` | 503 on `/trade` only; reconcile, never auto-retry (with a `requestId`: call `/trade/resolve`) |

## Differences from the frontend's proposed `lib/contracts.ts`

- Amounts are plain integer strings with fixed, documented units rather than `{atoms, scale, unit}`;
  price is `price_e8`. Codex may wrap them in its own `Amount` type in the adapter.
- `Standing.netWorth` for other players is **not** provided (privacy). Only the caller's own net worth.
- Ticker `description`, `mark`, `change` do not exist in the schema (would be new product features).
- Quote has no `expiresAt`: quotes are indicative; execution re-evaluates under locks and returns actual amounts.
- `SEASON_CHANGED` is not emitted. Ticker ids belong to one season, so after a rollover a stale
  ticker id is refused with `TICKER_UNAVAILABLE` (or `SEASON_CLOSED` before the rollover runs);
  the UI should refetch `/snapshot` on either. A trade can never land in an unintended season.

## Launch queue

`POST /api/xtal/queue` is same-origin and requires a current signed-in session. It enrolls an existing player exactly once and returns `{ v: 1, queue: { position, ahead, admitted, server_time, launch_at } }`. Position is the player's persistent one-based enrollment order; ahead counts earlier players still awaiting admission. Times are ISO timestamps from the database. A new successful signup is enrolled transactionally by the profile trigger. Failed signups create no queue entry.

Before November 2, 2026, 15:00 UTC, authenticated market RPCs reject with the existing `SEASON_CLOSED` code and direct authenticated game-table reads return no rows. After that instant, those surfaces require persistent admission and a live Auth session; existing season and halt checks still apply. A database cron job admits up to 100 waiting accounts per minute in queue order, whether online or offline. Poll at most every 15 seconds while visible, stop while hidden, retry with backoff, and recheck when the page becomes visible or the connection returns. A missing or failed status is not admission.
