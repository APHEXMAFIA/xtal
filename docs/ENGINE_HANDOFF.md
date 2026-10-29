# Market engine v2: frontend handoff (backend → Codex)

Backend status: implemented and tested on the **local** stack, on branch `claude/engine-v2`. It's not deployed.
Design: `docs/ENGINE_SPEC.md`. Operations: `docs/ENGINE_OPS.md`. This builds on `docs/CHART_HANDOFF.md`
(`/chart`, in-place updates); everything there still applies.

What changes for the client:
- prices can now move between trades in 30-second steps while anyone is looking;
- after a quiet period, one "while everyone was away" catch-up is applied;
- `/market` carries three new fields: `server_time`, `regime`, `catchup`.

No route or field was removed or renamed.

## GET /api/xtal/market?since=VERSION

Polling `/market` is what moves the market. Every signed-in poll first brings the engine up to date (steps are tied
to the server clock, so polling faster can't create extra steps), then answers.

**Unchanged:**

```json
{
  "v": 1,
  "market": {
    "regime": "active",
    "season": {
      "id": "1",
      "status": "open"
    },
    "changed": false,
    "poll_ms": 15000,
    "version": "30729",
    "server_time": "2026-10-29T01:11:52.000129+00:00"
  }
}
```
*(Real local response, 2026-10-28; lists shortened to 2 entries.)*

**Changed** (pools and new ticks since `since`):

```json
{
  "v": 1,
  "market": {
    "me": {
      "cash": "8800",
      "holdings": [
        {
          "coins": "4925",
          "ticker_id": "1"
        },
        {
          "coins": "6896",
          "ticker_id": "2"
        }
      ],
      "last_receipt_id": "28"
    },
    "pools": [
      {
        "cash": "99814",
        "coins": "995075",
        "ticker_id": "1"
      },
      {
        "cash": "100480",
        "coins": "993104",
        "ticker_id": "2"
      }
    ],
    "ticks": [
      {
        "at": "2026-10-29T01:11:52.002268+00:00",
        "cash": "100480",
        "coins": "993104",
        "catchup": false,
        "version": "30730",
        "ticker_id": "2"
      }
    ],
    "regime": "active",
    "season": {
      "id": "1",
      "status": "open"
    },
    "catchup": null,
    "changed": true,
    "poll_ms": 15000,
    "version": "30730",
    "server_time": "2026-10-29T01:11:52.005088+00:00",
    "ticks_truncated": false
  }
}
```
*(Real local response, 2026-10-28; lists shortened to 2 entries.)*

**After a quiet period:** `catchup` is set once, for clients whose `since` is older than the catch-up:

```json
{
  "v": 1,
  "market": {
    "me": {
      "cash": "10000",
      "holdings": [],
      "last_receipt_id": null
    },
    "pools": [
      {
        "cash": "100425",
        "coins": "1000000",
        "ticker_id": "1"
      },
      {
        "cash": "100234",
        "coins": "1000000",
        "ticker_id": "2"
      }
    ],
    "ticks": [
      {
        "at": "2026-10-29T01:12:23.096181+00:00",
        "cash": "100425",
        "coins": "1000000",
        "catchup": true,
        "version": "30736",
        "ticker_id": "1"
      },
      {
        "at": "2026-10-29T01:12:23.096181+00:00",
        "cash": "100234",
        "coins": "1000000",
        "catchup": true,
        "version": "30737",
        "ticker_id": "2"
      }
    ],
    "regime": "active",
    "season": {
      "id": "1",
      "status": "open"
    },
    "catchup": {
      "at": "2026-10-29T01:12:23.096181+00:00",
      "moves": [
        {
          "bps": 42,
          "ticker_id": "1"
        },
        {
          "bps": 23,
          "ticker_id": "2"
        },
        {
          "bps": -45,
          "ticker_id": "3"
        },
        {
          "bps": -21,
          "ticker_id": "4"
        }
      ],
      "step_no": "59774544",
      "version": "30739",
      "gap_minutes": 450
    },
    "changed": true,
    "poll_ms": 60000,
    "version": "30739",
    "server_time": "2026-10-29T01:12:23.096181+00:00",
    "ticks_truncated": false
  }
}
```
*(Real local response, 2026-10-28; lists shortened to 2 entries.)*

- **`regime`:** `active` | `after_hours` | `quiet`. It's optional to show: a "Live" or "After hours" chip.
  Overnight, 22:00–07:00 Los Angeles time, moves are smaller and rarer.
- **`ticks[].catchup`:** `true` for the catch-up move. Draw it as one dashed segment labeled
  "while everyone was away". Never draw invented points in between.
- **`catchup.moves[].bps`:** the catch-up change per ticker in basis points (−300..+300).
- **`ticks_truncated: true`:** more than 500 new ticks. Refetch `/chart` for the visible tickers.

## GET /api/xtal/chart?ticker=ID&minutes=10|30|60|1440|10080

This is the initial history (at most 242 real points). It's unchanged from `CHART_HANDOFF.md`. Engine moves appear
in it like any other price change.

```json
{
  "v": 1,
  "chart": {
    "to": "2026-10-29T01:11:52.011538+00:00",
    "from": "2026-10-29T00:11:52.011538+00:00",
    "points": [
      {
        "t": "2026-10-29T01:11:51.991048+00:00",
        "version": "30727",
        "price_e8": "10030801"
      }
    ],
    "minutes": 60,
    "ticker_id": "1",
    "bucket_seconds": 15,
    "market_version": "30730"
  }
}
```
*(Real local response, 2026-10-28; lists shortened to 2 entries.)*

## POST /api/xtal/trade `{ tickerId, side, amount, minOut }`

- **The engine runs first:** the trade brings the engine up to date and then executes, so nobody trades against a
  stale price.
- **`minOut` is now important:** a step can move the price between the preview and the click.
  - Send the preview's output × 0.98: 2% tolerance, using BigInt.
  - For a buy, `minOut` is in coins (millionths); for a sell, it's net cash (hundredths of XT).
- **On `409 SLIPPAGE`:** show "Price moved, check the new quote" and re-quote. The spec calls this code
  `PRICE_MOVED`; the live contract keeps `SLIPPAGE`.

```json
{
  "v": 1,
  "execution": {
    "fee": "5",
    "side": "buy",
    "coins": "4884",
    "net_cash": "495",
    "pool_cash": "101335",
    "season_id": "1",
    "ticker_id": "3",
    "gross_cash": "500",
    "pool_coins": "995116",
    "receipt_id": "32",
    "executed_at": "2026-10-29T01:11:52.013356+00:00",
    "wallet_cash": "8300",
    "holding_coins": "4884"
  }
}
```
*(Real local response, 2026-10-28; lists shortened to 2 entries.)*

New error: `403 ACCOUNT_SUSPENDED` (an admin suspended an extra account). Show "This account can't trade. Ask the
season admin." Reading still works.

Other errors are unchanged:
- `SLIPPAGE`, `RATE_LIMITED` (one trade per 2 s), `INSUFFICIENT_CASH`, `INSUFFICIENT_HOLDINGS`;
- `BELOW_MINIMUM`, `ABOVE_MAXIMUM`, `ZERO_OUTPUT`, `TICKER_UNAVAILABLE`;
- `SEASON_CLOSED`, `TRADING_HALTED`, `NOT_A_PLAYER`;
- `SESSION_EXPIRED` (401).

## Client rules

1. **Polling:** `/market?since=<highest version held>`. **Wait `poll_ms` from the last response** before the
   next poll, plus 0–1 s jitter. This is added 2026-10-28 and replaces the spec's fixed 5 s / 10 s. The server
   decides:

   | Market state | `poll_ms` |
   |---|---|
   | Peak: 3+ trades in 5 min | 5 s |
   | Normal | 15 s |
   | After hours (22:00–07:00 LA) | 45 s |
   | Quiet: no trade in 30 min | 60 s |

   - If the tab is visible but unfocused, use at least 2 × `poll_ms`.
   - **Poll immediately** after the player's own trade, and when the tab becomes visible again.
   - **Stop when hidden** (`visibilitychange`).
   - **Pause when idle:** after 5 minutes with no pointer or keyboard input, stop polling and show "Paused, tap to
     resume". Resume on any input with one immediate poll.
   - **One checking tab per browser:** use a `BroadcastChannel('xtal-market')` leader. One visible tab polls and
     broadcasts each response; the other tabs of the same browser apply it and don't poll. If the leader goes away,
     another visible tab takes over within one interval.
   - On network errors, back off: 5 s, 10 s, 20 s, capped at 60 s.
2. **Prices:** derive them only from `pools`: `price_e8 = floor(cash × 10^8 / coins)` in BigInt. Never show a price
   that didn't come from the server.
3. **Previews:** compute in the browser with `lib/economy.ts` (`evaluateTrade`, the exact SQL copy), so quoting
   costs no server call. `/quote` stays available.
4. **Charts:**
   - append ticks with a version above the last point;
   - tween only the newest point to its new price over 400–700 ms; under `prefers-reduced-motion`, snap with no tween;
   - draw catch-up ticks as one dashed segment;
   - never add points between real ones;
   - update the existing chart instance; don't remount it.
5. **Catch-up banner:** when `catchup` is present, show it once: "While everyone was away: MOON +1.8%, …"
   (`moves[].bps / 100`). Store the last shown `catchup.step_no` in `localStorage`, wrapped in try/catch, so it
   doesn't repeat.
6. **Own balances without `/snapshot`:** changed `/market` responses include
   `me: { cash, holdings: [{ ticker_id, coins }], last_receipt_id }`, the caller's own wallet. Use it for cash,
   holdings, and portfolio value computed with `liquidationValue()`. Call `/snapshot` only:
   - on load;
   - on a season id or status change;
   - for rank, at most every 2–5 minutes while visible.
7. **Stale responses:** ignore any response whose version is lower than the one already applied.

## Rules page

- **Drift:** the spec's line is "Prices drift a little on their own between trades." Keep the existing drift
  explanation and replace the old "every minute" wording with this line.
- **Accounts:** add "One account per person. Extra accounts are removed."
- **Privacy note:** "XTAL keeps a random note in this browser to spot shared accounts. It isn't used for anything
  else."

## Leaderboard (user decision D4)

- Season return and trade count are public; wealth stays hidden.
- **Built:** `GET /api/xtal/leaderboard?sort=return|trades`. Rows carry `trades`; the server computes ranks with
  shared ties (1, 2, 2, 4). See `backend-contract.md`. Don't rank in the browser.
- Biggest single-trade gain isn't approved. Don't show it.

## Chart history and catch-ups

`/chart` points now carry `catchup: true|false`. A point marked `true` ends a segment containing a catch-up: draw
that segment dashed, exactly as for live ticks with `catchup: true`.

## Frontend tests to add

- A catch-up banner shows once per `step_no` and survives `localStorage` being unavailable.
- A dashed segment is drawn for catch-up ticks, with no extra points.
- `minOut` is the preview × 0.98, computed in BigInt; `SLIPPAGE` triggers exactly one re-quote.
- Hidden tab: no polls; the backoff sequence on errors is 5, 10, 20, 60 s.
- Reduced motion: no tween timers.
