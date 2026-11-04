# XTAL Market Engine v2: Build Spec

Status: decided design, ready to build. Nothing in this file has run in Postgres yet.
The numbers come from the simulation (xtal-sim, `v2test.ts`), which uses invented player behavior.
This replaces section 3 (rotation) of XTAL_MARKET_PLAN.md. Everything else in that plan still stands
(currency, fees, trade limits, liquidation scoring, auth, weekly reset).

Put this file in the repo at `docs/ENGINE_SPEC.md`.

---

## 0. What the engine does, in one paragraph

Every 30 seconds while anyone is looking at the market, each ticker has a chance to jump. Jump sizes are
random (mostly 0.15-0.4%, sometimes 1-2%, rarely up to 3.5%). Direction leans slightly toward the recent
trend. The cash for a jump comes out of the other pools, so total pool cash never changes and no money is
created. When nobody has looked for 5+ minutes, the engine does nothing at all. The next time anyone opens
the app, the engine applies ONE bounded "while you were away" move (at most 3% per ticker), then resumes
30-second steps. There is no background loop and no cron job for the engine. The engine runs inside the
calls clients already make.

---

## 1. Decided rules (do not re-decide these)

1. Authoritative money changes happen only in Postgres functions, in one transaction each.
2. All money is integers: cash in hundredths of XT (bigint), coins in internal units (bigint).
   Floating point is allowed only for picking random sizes and directions. It is converted to integer
   basis points (bps) before touching money.
3. The engine only moves pool cash between pools. It never touches coins, wallets or player holdings.
   Price = pool cash / pool coins. Coins are fixed, so moving cash d into a pool raises its price by
   exactly d / cash.
4. Every engine move is zero-sum across pools, recorded in the ledger, and checked.
5. Steps are tied to wall-clock time, not to request count. Polling faster cannot create more steps.
6. A quiet-period catch-up is applied once to shared state, never per player.
7. Trades always bring the engine up to date first, inside the same transaction. Nobody can trade
   against a stale price.
8. If the engine fails, the market freezes and trading and reads keep working. Engine failure must never
   break `get_market` or a trade.
9. The only clock is the database's `now()`.
10. Time zone is `America/Los_Angeles`, using the tz database. DST ends Nov 1, 2026, and the tz database
    handles it.

---

## 2. Config (single row, admin-only)

Table `engine_config`, one row. Values below are the launch defaults.

| key | value | meaning |
|---|---|---|
| engine_enabled | true | kill switch for autonomous movement |
| step_seconds | 30 | length of one step |
| p_jump_bps | 2500 | chance a ticker jumps in an active step (25%) |
| tiers | see below | jump size distribution, active hours |
| p_bias_bps | 5500 | chance a jump follows the trend (55%) |
| edge_pull | 0.35 | pull back toward band centre near the edges |
| ah_start_hour | 22 | after-hours start, local time |
| ah_end_hour | 7 | after-hours end, local time |
| ah_every_steps | 4 | after hours, only every 4th step can fire (every 2 minutes) |
| ah_p_jump_bps | 1250 | chance per after-hours step (12.5%) |
| ah_tiers | see below | smaller sizes after hours |
| ah_p_bias_bps | 5000 | no trend bias after hours |
| quiet_gap_steps | 10 | a gap of more than 10 steps (5 minutes) counts as a quiet period |
| quiet_sigma_bps | 70 | catch-up spread: 0.70% x sqrt(hours away) |
| quiet_cap_bps | 300 | catch-up cap per ticker: 3% |
| quiet_revert | 0.5 | catch-up pull toward band centre |
| max_jump_bps | 400 | hard cap on any single jump (CHECK) |
| band_bps | 3000 | engine net cash per pool must stay within ±30% of seed cash |
| max_replay_steps | 10 | most steps one call may replay (equal to quiet_gap_steps) |

Active tiers (weight, min bps, max bps):
- 60: 15-40
- 28: 40-100
- 10: 100-200
- 2: 200-350

After-hours tiers:
- 75: 10-40
- 25: 40-120

CHECK constraints on `engine_config`:
- `max_jump_bps <= 400`
- every tier max ≤ max_jump_bps
- `quiet_cap_bps <= 500`
- `p_jump_bps` and `ah_p_jump_bps` between 0 and 5000
- `p_bias_bps` between 5000 and 6000. **Never above 0.60.** In the sim, a trend-following bot farmed bias 0.66.
- `band_bps <= 4000`

Store tiers as a small jsonb array validated by a CHECK function, or as a child table. Either is fine.

---

## 3. Schema changes

Add these to the existing schema. Names can match the repo's conventions.

`pools` (existing table, add columns)
- `rot_net bigint not null default 0`: the engine's net cash moved into this pool this season
- `rot_limit bigint not null`: band_bps x seed_cash / 10000, set when the pool is seeded
- `ema_fast double precision`, `ema_slow double precision`, `ema_at timestamptz`: trend state
  (half-life 2h and 6h, price-based). These are not money.
- CHECK `rot_net between -rot_limit and rot_limit`
- CHECK `cash > 0 and coins > 0`

`market_state` (one row)
- `season_id`, `version bigint`, `last_step_no bigint`, `last_step_at timestamptz`
- `last_catchup jsonb`: { step_no, gap_minutes, moves: [{ticker_id, bps}] }, for the client banner

`engine_secret`
- `season_id`, `secret bytea` (32 random bytes from `gen_random_bytes(32)`, new each season)
- No grants to `anon` or `authenticated`. Read only by SECURITY DEFINER functions.

`engine_moves` (ledger rows for engine cash moves; or rows in the existing ledger with
kind = 'engine' / 'engine_catchup' if the repo already has one ledger table)
- `id bigserial`, `season_id`, `step_no bigint`, `jump_idx smallint`, `ticker_id`, `kind`
  ('jump' | 'catchup'), `delta_cash bigint`, `created_at`
- UNIQUE (`season_id`, `step_no`, `jump_idx`, `ticker_id`)
- Append-only. Revoke update and delete.

`price_ticks`
- `id bigserial`, `season_id`, `ticker_id`, `cash bigint`, `coins bigint`,
  `source smallint` (1 trade, 2 engine, 3 catchup), `created_at`
- Index (`season_id`, `id`)

`engine_errors` (bounded)
- `id`, `at`, `where_` text, `message` text
- Insert at most one row per 60 seconds (check the last row's time first). Keep only the last 500 rows.

---

## 4. Randomness

Draws are deterministic per (season, step, ticker, purpose) and unpredictable to players:

```
rand_u(season_id, step_no, ticker_id, purpose) -> double in [0,1)
  h = hmac(season_id || ':' || step_no || ':' || ticker_id || ':' || purpose, secret, 'sha256')   -- pgcrypto
  return first 48 bits of h as bigint / 2^48
```

Purposes: `fire`, `tier`, `size`, `dir`, `z1`, `z2`.

Why HMAC instead of `random()`:
- Retries and duplicate calls produce identical results, so the engine is idempotent.
- Tests can fix the secret and get exact expected outputs.
- Players can't predict anything without the secret.

Normal draw for catch-up (Box-Muller):
`z = sqrt(-2 ln(max(u1, 1e-12))) * cos(2 pi u2)`.

---

## 5. Step clock and regimes

- `step_no = floor(extract(epoch from now()) / step_seconds)`
- A step is after-hours if the local hour of `to_timestamp(step_no * step_seconds) at time zone
  'America/Los_Angeles'` is ≥ 22 or < 7.
- An after-hours step can fire only if `step_no % ah_every_steps = 0`.
- Regimes the client sees:
  - **active:** a normal-hours step happened recently
  - **after_hours:** an after-hours step happened recently
  - **quiet:** no step for more than 5 minutes. This is never stored as state. It's just what a gap
    means.

There is no presence table and no heartbeat. "Someone is online" means an authenticated `get_market`
or trade call arrived. Clients only poll while the tab is visible (section 9), so:
- Hidden tabs, closed browsers and crashed devices stop calling, and the market goes quiet after 5 minutes.
- Multiple tabs or devices just mean more reads. Steps are tied to the clock, so they can't create
  extra steps.
- Hysteresis comes for free. Going quiet takes 5 minutes of silence, and coming back is instant and
  costs one catch-up.
- Forged timestamps are impossible because the server uses `now()`.
- Anonymous and unauthenticated calls never advance the engine (XTAL is invite-only anyway).
- One account polling all day keeps the market active. Cost is bounded at 2 small transactions a
  minute, or 0.5 a minute after hours. That's acceptable at this size, so there's no per-user rate
  limit table.

---

## 6. Functions

All functions are `SECURITY DEFINER`, `set search_path = public, pg_temp`, with execute granted only to
`authenticated` unless noted.

### 6.1 `advance_market(p_wait boolean) returns int` (internal; not granted to clients)

1. **Fast path, no lock:** read `last_step_no` from `market_state`.
   Compute `cur = floor(epoch(now()) / step_seconds)`. If `cur <= last_step_no`, return 0.
   This covers clock skew backwards too.
2. **Lock:**
   - If `p_wait`, call `pg_advisory_xact_lock(<XTAL_ENGINE_KEY>)`.
   - Otherwise call `pg_try_advisory_xact_lock(<XTAL_ENGINE_KEY>)`. If it fails, return 0, because
     someone else is advancing right now.
3. Select the `market_state` row `FOR UPDATE` and recheck `cur > last_step_no`.
4. If the season is not open, `engine_enabled` is false, or trading is halted: set
   `last_step_no = cur` and return 0. Moving the baseline means re-enabling never triggers a backlog.
5. Compute `gap = cur - last_step_no`.
   - If `gap > quiet_gap_steps`, run `engine_catchup(cur, gap)`.
   - Otherwise, for each `s` from `last_step_no + 1` to `cur` (at most 10 steps), skip `s` if it's an
     after-hours step that can't fire. Otherwise run `engine_step(s)`.
6. Update `market_state`: `last_step_no = cur`, `last_step_at = now()`. Add 1 to `version` only if
   any pool changed.
7. Return the number of steps that moved cash.

Lock order everywhere: advisory engine lock, then `market_state`, then `pools` rows in ascending
`ticker_id`. Trades and the reset use the same order, so there are no deadlocks.

### 6.2 `engine_step(s bigint)` (internal)

For each live ticker k (launched, not delisted, at least 2 live tickers), in ascending `ticker_id`
order, with `jump_idx` counting from 0 within the step:

1. **Fire?** If `rand_u(s, k, 'fire') * 10000 >= p_jump_bps` (or `ah_p_jump_bps` after hours),
   skip to the next ticker.
2. **Size:** pick a tier by weight using `rand_u(.., 'tier')`. Then
   `g_bps = lo + floor(rand_u(.., 'size') * (hi - lo))`, clamped to `max_jump_bps`.
3. **Direction:**
   - `trend = +1` if `ema_fast > ema_slow`, otherwise `-1`.
   - `pUp = p_bias` if `trend = +1`, otherwise `1 - p_bias`.
   - Pull toward the band centre: `pUp -= edge_pull * clamp(rot_net / rot_limit, -1, 1)^3`.
   - Clamp `pUp` to [0.05, 0.95]. `up = rand_u(.., 'dir') < pUp`.
4. **Amount:** `d = floor(cash_k * g_bps / 10000)`. If `d = 0`, skip.
5. **Funding:** the donors are the other live tickers. Let S = sum of donor cash.
   - Each donor except the last gets `floor(d * cash_x / S)`.
   - The last donor gets the remainder, so the total is exactly d.
   - Every donor drops by the same percentage, d / S.
6. **Band and safety check on every pool touched:**
   - New `rot_net` must stay within ±`rot_limit`.
   - New cash must be > 0.
   - If any check fails, skip this jump and count a skip.
7. **Apply:**
   - If up: k gains d and the donors lose their shares. If down: the reverse.
   - Update each touched pool's `cash` and `rot_net`, and its EMAs.
     Time-weighted update: `alpha = 1 - 2^(-dt / half_life)`.
   - Insert one `engine_moves` row per pool touched. The deltas sum to 0.
   - Insert one `price_ticks` row per pool touched, with source 2.
8. Increment `jump_idx`.

After the loop, assert that for this `(season_id, step_no)` the `engine_moves` deltas sum to 0, and
that total pool cash is unchanged. If not, raise an exception so the transaction rolls back.

### 6.3 `engine_catchup(cur bigint, gap bigint)` (internal)

Applied once, when a call arrives after more than 5 minutes of nobody looking.

1. `hours = least(gap * step_seconds / 3600.0, 168)`
2. `sd = quiet_sigma_bps / 10000 * sqrt(hours)`
3. For each live ticker k:
   - `z = normal(rand_u(cur, k, 'z1'), rand_u(cur, k, 'z2'))`
   - `edge = clamp(rot_net / rot_limit, -1, 1)`
   - `g = clamp(sd * z - quiet_revert * quiet_cap * edge, -quiet_cap, +quiet_cap)`
   - Raw `d_k = g * cash_k`
4. Zero-sum: `d_k -= cash_k * sum(d) / sum(cash)`
5. Scale everything down by one factor `f ≤ 1` so that every `|d_k| ≤ quiet_cap * cash_k` and every
   new `rot_net` is inside its band. Scaling keeps the zero sum.
6. Round each `d_k` toward zero to an integer. Add the integer residual to the largest pool so the sum
   is exactly 0.
7. Apply it the same way as a jump: pools, `rot_net`, EMAs, `engine_moves` rows (kind 'catchup',
   `jump_idx = 0`) and `price_ticks` (source 3).
8. Write `market_state.last_catchup = { step_no: cur, gap_minutes, moves: [{ticker_id, bps}] }`.

Typical results in the sim: median move 0.44%, 90th percentile 1.1%, max 3%. After 1 hour away the
spread is about 0.7%. After a 9-hour night it's about 2.1%, and the 3% cap gets hit sometimes.

The catch-up has no trend bias. Its only lean is back toward the band centre, so nobody can count on
"the trend continues overnight."

### 6.4 `get_market(p_since_version bigint) returns jsonb` (granted to authenticated)

1. Wrap the engine call in a protected block:
   `BEGIN PERFORM advance_market(false); EXCEPTION WHEN others THEN <log to engine_errors, rate-limited>; END;`
   That block is a subtransaction, so a failed advance rolls back cleanly and the read still works.
2. If `market_state.version = p_since_version`, return
   `{ v, changed: false, server_time, regime }`. This is a few bytes.
3. Otherwise, return:
   - `v`, `changed: true`, `server_time`, `regime`
   - `pools`: [{ ticker_id, cash, coins }] for live tickers. Send integers as strings so JS BigInt
     can parse them.
   - `ticks`: `price_ticks` rows with id > the client's last tick id, at most 500. If there are more,
     set `resync: true` and the client reloads history.
   - `catchup`: `last_catchup`, if it happened after the client's version
4. The function must be `VOLATILE` because it can write. Call it via RPC (POST).

### 6.5 `buy(...)` / `sell(...)` (existing trade functions, two additions)

1. First line inside the transaction:
   `BEGIN PERFORM advance_market(true); EXCEPTION WHEN others THEN <log>; END;`
   Catch-up always completes before the trade executes. If the engine is broken, the trade still runs
   at current pool state. That is fair, because the moves just didn't happen.
2. **Add a slippage guard:**
   - New parameter: `p_min_out` (coins for a buy, cash for a sell).
   - Reject with error `PRICE_MOVED` if the output is below it.
   - The client sends its preview output × (1 - 2%) by default. Prices can step between the preview
     and the click, so this protects players.
3. Trades also update the pool's EMAs and insert a `price_ticks` row (source 1). That's the same row
   they already update, so there's no extra write.

### 6.6 Leaderboard: lazy refresh

`get_leaderboard()` returns the cached table. If the cache is older than 60 seconds and
`pg_try_advisory_xact_lock(<XTAL_LB_KEY>)` succeeds, it recomputes first (liquidation value, as in the
plan). This removes the per-minute leaderboard cron.

### 6.7 What stays on pg_cron

Two jobs, each run hourly. Each checks local time inside the function.

1. **`reconcile()`**
   - Check invariants (a) and (b) from the plan.
   - Check that every pool's `rot_net` equals the sum of its `engine_moves` deltas.
   - Check that `|rot_net| ≤ rot_limit` and `cash > 0`.
   - On any failure: set `trading_halted = true` and `engine_enabled = false`, and write the failure.
2. **Sunday reset check** (existing plan). The reset takes the same advisory engine lock (blocking), then:
   - Closes the season.
   - Collapses `price_ticks` into hourly candles and clears the raw ticks.
   - Seeds the new pools with `rot_net = 0`.
   - Creates a new `engine_secret`.
   - Sets `market_state.last_step_no = cur`.

That's 48 cron runs a day. There is no engine cron.

---

## 7. Invariants

These are the existing two, unchanged, plus two new ones.

- **(a)** wallets + pools + burned fees = grants + pool seeds. Engine moves don't change total pool
  cash, so (a) is untouched.
- **(b)** For each ticker, pool coins + player holdings = seed coins. The engine never touches coins.
- **(c), new:** for every `(season_id, step_no)`, the `engine_moves` deltas sum to 0.
- **(d), new:** for every pool, `rot_net` = the sum of its `engine_moves` deltas this season, and
  `|rot_net| ≤ rot_limit`.

**Overflow:**
- Pool cash must stay below 10^12 hundredths. Add a CHECK.
- The largest intermediate is `d * cash_x`, which is at most about 4×10^10 × 10^12. That overflows
  bigint, so compute donor shares in `numeric` and cast back with `floor`.
- `cash * g_bps` is at most 10^12 × 400, which is fine in bigint.

**Rounding:**
- Every engine share rounds down (floor).
- The remainder always goes to one named pool, so sums are exact.

---

## 8. Safety behavior

| situation | what happens |
|---|---|
| engine throws | subtransaction rolls back, error logged (max 1/min), market frozen, trades and reads keep working |
| kill switch off | baseline moves forward each call, no movement, no backlog when turned back on |
| trading halted / season closed | engine no-op, baseline moves forward |
| 20 clients hit a due step at once | one gets the try-lock and applies; others return current state; UNIQUE on engine_moves is the backstop |
| trade races a due step | trade waits on the lock, applies the step first, then trades |
| lost response / client retry | step already applied, last_step_no moved, retry is a no-op |
| DB restart mid-step | transaction never committed, next call reapplies the same deterministic step |
| server down for 3 days | first call after: one catch-up, capped 3% per ticker |
| clock goes backwards | cur ≤ last_step_no, nothing happens until time passes |
| reset while advancing | both take the same lock, so one waits for the other |
| band or cash check fails | that jump is skipped; CHECK constraints are the last line and roll back the transaction |
| reconcile fails | trading halted, engine off, owner fixes, then re-enables |

Recovery and rollback:
- Turn the engine off by setting `engine_enabled = false`. The game keeps working as a pure
  player-to-player market.
- To remove the engine entirely, drop the call from `get_market` and the trade functions. The data
  stays. Ledger rows are history and are never deleted.
- Activate a new engine version at a season boundary (Sunday reset). It can activate mid-week only with
  the kill switch available and reconcile passing.

---

## 9. Client contract (handoff for whoever builds the frontend)

**Polling:**
- Call `get_market(last_v)` every 5 seconds while the tab is visible and focused, and every 10 seconds
  while it's visible but unfocused.
- Stop when the tab is hidden (`visibilitychange`). Call immediately when it becomes visible again.
- Add 0-1 second of random jitter to every interval.
- On a network error, back off: 5s, 10s, 20s, capped at 60s.

**Prices:**
- Derive display prices from pools: `price = cash / coins`, computed with BigInt and formatted to 2
  decimals.
- Never show a price that didn't come from a pool snapshot.

**Previews:** run the exact BigInt copy of the buy/sell formulas in the browser, so quotes cost no
server calls. Send `p_min_out = preview × 0.98`. On `PRICE_MOVED`, show "Price moved, check the new
quote" and refresh.

**Charts:**
- Append new ticks.
- Tween the last point to the new price over 400-700 ms. Under `prefers-reduced-motion`, snap with no
  tween.
- Ticks with source 3 (catch-up) render as one dashed segment labeled "while everyone was away." Never
  draw fake points in between.
- History request: `get_ticks(ticker_id, since)`. The server downsamples to at most 1,000 points.

**Catch-up banner:** when the response includes `catchup`, show it once:
"While everyone was away: DOGE +1.8%, ..." Store the last-shown `step_no` in localStorage, wrapped in
try/catch, so it doesn't repeat.

**Regime chip (optional):** "Live" for active, "After hours" for after_hours.

**Resync:** if `resync` is true, reload pools and history from scratch.

---

## 10. Load (from sim; to be measured for real)

30 players, sim activity curve, humans only:

| | value |
|---|---|
| hours per day with anyone looking | about 8.8 |
| engine transactions that move cash | about 670 a day |
| market_state step updates | about 1,050 a day (2 a minute while anyone looks) |
| catch-ups | about 21 a day |
| engine work while nobody is looking | zero |
| worst case (someone has it open 24/7) | about 1,420 moving transactions + 2,000 step updates a day |
| price_ticks rows | about 2,700 a day (each move changes all 4 pools), under 2 MB a week |
| reads | about 2-3 `get_market` calls a second at a lunch peak of 15 open apps; most return `changed: false` |
| cron | 48 a day |

For comparison, the old rotation plan did 1,440 cron transactions a day whether anyone was there or not.

---

## 11. Sim results that set these numbers

30 players, 4 tickers, 10 seeded weeks each. Exact money checks passed on every run.

| setup | daily range (median) | best player | top 10% | momentum bot 1m | momentum bot 10m | scalp bot | mean-rev bot |
|---|---|---|---|---|---|---|---|
| no engine | 18% | +80% | +23% | **+102%** | **+104%** | - | - |
| old flat rotation | 29% | +76% | +23% | - | - | - | - |
| **v2 (these values)** | 43% | +91% | +33% | -62% | -24% | -67% | -57% |
| v2, bias 0.50 | 42% | +70% | +30% | -74% | -18% | -67% | -47% |

- Jump sizes: median 0.36%, 90th percentile 1.17%, max 3.5%.
- Catch-up sizes: median 0.44%, 90th percentile 1.1%, max 3%.
- Engine share of price variance: about 27%. Players still drive most of the movement.
- Cash leaking from pools to players: +0.13% a week, which is negligible.

**What the sim showed that matters:**
- With no engine, a momentum script wins every week. The engine's noise is what breaks it.
- If a bot could watch prices without the engine running, it would win again (+30%). That can't happen
  here, because every read advances the engine first.
- Trend bias above 0.60 gets farmed. At 0.66, a 10-minute momentum bot made +20%.
- The "best player" number is noisy across 10 seeds (+70% to +91% across nearby configs). Treat it as
  "about the same as no engine," not as a precise increase.

**Limits:**
- Player behavior is invented.
- The sim runs at 1-minute resolution, so a 30-second step is modeled as 2 draws a minute.
- Only real weeks settle whether kids find it fun.

---

## 12. Tests Claude Code must write and run

Write these as SQL tests against a local Supabase (`supabase start`). Use a fixed `engine_secret` so
results are exact.

**Determinism and money**
1. The same (secret, step) gives the same moves on two fresh databases.
2. 100,000 random steps with random trades in between: invariants (a)-(d) hold after every step, and
   cash > 0 and coins > 0 always.
3. Every jump is ≤ `max_jump_bps` and every catch-up is ≤ `quiet_cap_bps`, measured from actual price
   changes.
4. Rounding: the sum of deltas is exactly 0 for 10,000 random pool sizes, including tiny pools.
5. Overflow: a pool at 10^12 - 1 cash does not error. A pool above the cap is rejected by CHECK.

**Time and gaps**
6. Gaps of 30s, 4 min, 5 min 30s, 1 hour and 3 days. The first two replay steps. The rest apply
   exactly one catch-up, capped at 3%.
7. Call `get_market` 50 times in a row after a gap. Exactly one catch-up happens.
8. After-hours selection across the DST change on Nov 1, 2026, including the repeated 1 AM hour.
9. Clock backwards: set `last_step_no` in the future. Nothing happens and nothing errors.

**Concurrency** (parallel psql sessions or a small Node script with 20-50 connections)
10. 50 simultaneous `get_market` calls at a due step. The step is applied exactly once (count the
    `engine_moves` rows).
11. Trades racing steps. Every trade sees the post-step state, with no deadlocks over 10,000 mixed
    operations.
12. Reset during heavy polling. No partial state and no moves in a closed season.

**Controls and failure**
13. Kill switch off for 2 hours, then on. No catch-up burst.
14. Trading halted. The engine is a no-op and trades are rejected.
15. Force an exception inside `engine_step`. `get_market` still returns data, the error is logged
    once, and a trade still executes.
16. Reconcile catches a hand-corrupted `rot_net` and halts trading.

**Exploit checks** (run in the TS sim, which is already built)
17. Momentum, scalp and mean-reversion bots with bias at 0.55. Each must stay below the median player.
18. Polling at 1s vs 10s produces the same number of steps.

**Measure, don't estimate** (local Supabase; label results as local)
19. Simulate 30 and 100 clients on the polling schedule for 10 minutes. Report calls a second, p50 and
    p95 latency of `get_market` and `buy`, engine transactions, and rows written.
20. Catch-up execution time after a 3-day gap.

---

## 13. Where it goes in the build order

The engine depends on pools, the ledger and the trade functions existing. Order:

1. Schema, RLS, ledger (step 1, not run yet)
2. Trade functions and invariant checks
3. **This engine:** one migration, the `advance_market` / `engine_step` / `engine_catchup` /
   `get_market` functions, trade-function additions, tests 1-16
4. Leaderboard (lazy), reconcile and reset cron
5. Frontend against the section 9 contract

Ship a 10-player test week before anything else gets added.

---

## 14. Open decisions (defaults are in place; change via config)

- **D1:** the 3% cap is per quiet period, market-wide, per ticker. A player gone for 3 days sees
  everything that happened while others were playing, plus at most one 3% catch-up for the time nobody
  was on.
- **D2:** after-hours is 22:00-07:00 Los Angeles time, every day including weekends.
- **D3:** the rules page says one general line: "Prices drift a little on their own between trades."


---

## 15. Engine v3: moods, events and tempo (migration `20261030020000_engine_moods_events_tempo.sql`)

Approved by the user on 2026-10-30 ("creep up or down through the day, a few big crashes and spikes, sometimes fast,
sometimes slow"). Section 1's rules all still hold. Changes to the numbers above:

| Setting | v2 | v3 |
|---|---|---|
| step length | 30 s | **15 s** (`step_seconds`) |
| normal odds of a move per step | 30% | **15%** (same moves per hour) |
| after hours | every 4th step | every **8th** step (still one chance per 2 minutes) |
| quiet gap before a catch-up | 10 steps | **20** steps (still 5 minutes) |
| band (engine drift per coin, of seed cash) | +/-30% | **+/-65%** |

**Tempo** (daytime, outside events). Each coin is calm / normal / busy in 10-minute stretches (weights 25/50/25):
odds per step 7% (a move about every 3.5 min) / 15% (about every 100 s) / 60% (about every 25 s). A coin that players
traded 3+ times in the last 5 minutes is busy.

**Mood** (daytime). Each coin gets a mood per Los Angeles day (weights 30/30/40): bull, bear or chop. Bull/bear set
the chance a move goes up to 0.5 +/- s, where s is 25-100% of `mood_bias_bps` (default 500, so at most 0.55/0.45).
Chop uses the v2 trend follower. The edge pull still applies, so a bleeding coin slows near the bottom of its band.

**Events.** 3-6 per day across the market (`events_min`/`events_max`), at most one per coin, starting 08:00-21:00 Los
Angeles time and ending by 21:00 (`event_start_hour`/`event_end_hour`). Kinds (`event_kinds`,
`[weight, min_minutes, max_minutes, min_bps, max_bps]`): spike 4-10 min, 8-18%; run 20-60 min, 15-30%. Direction 50/50.
During an event the coin moves on 80% of steps, 90% of those in the event's direction, sized so the moves compound to
about the planned total. Steps are still capped at `max_jump_bps` (400) and the band; a move the band blocks is skipped.
The schedule is a deterministic function of (season secret, day), so players cannot predict it; `get_market` shows
coins 4 minutes before an event (`phase: warning`, no direction) and during it (`phase: active`).

**Consequences to know:**
- The engine still runs only inside players' calls. An event while nobody is watching does not happen; a long absence
  is still one capped catch-up.
- Cash for a crash goes to the other coins in proportion to their size (and a pump is paid by them): with 8 coins, a
  30% crash in one lifts each other coin by roughly 4%.
- Old 30-second step numbers are about half the size of new ones, so ledger step keys cannot collide; the migration
  re-bases `market_state.last_step_no` so the switch is not treated as a long gap.

**Kill switches** (no code change): `events_enabled`, `moods_enabled`, `tempo_enabled` (each `false` gives v2 behaviour
for that part), `engine off` for everything. `admin.ts engine set events_max 3` etc.

## 16. Engine v4: swings (migration `20261101130000_engine_swings.sql`)

Requested by the user on 2026-11-01: coins were going nowhere ("15% on a 20 dollar coin"); they should travel roughly
0.4x to 2.3x of their start over hours or days, most legs up, variable, with the other coins paying for a coin's run,
and crashes more common than spikes. Section 1's rules all still hold (zero-sum, ledgered, HMAC randomness, engine
failure never breaks reads or trades). Four coins are a closed loop: a coin at 2.25x is paid for by the other three
averaging about 0.58x, so two coins cannot both be high for long. Only player buying adds money to the loop.

| Setting | v3 | v4 |
|---|---|---|
| drift band, down / up (of seed cash) | -65% / +65% | **-65% / +130%** (`band_bps`, new `band_up_bps`; `pools.rot_up_limit`) |
| event ceiling (`event_max_total_bps`) | 3000 | **5000** |
| event kinds | spike 4-10 min 8-18%, run 20-60 min 15-30%, 50/50 | **crash** 8-25 min 30-50% always down (weight 40), **spike** 8-20 min 30-50% always up (12), **run** 20-90 min 10-25% 45% up (48); sixth number = % up |
| direction outside events | daily mood (max 55/45) | **toward the round's target** (swings) |
| catch-up cap | 3% | **20%** (`swing_catchup_cap_bps`), drifting toward the targets |

**Rounds.** Time is cut into blocks of `swing_block_minutes` (240). Each block starts a new round with probability
`swing_new_round_pct` (50) or continues the previous one, so a round lasts 1-8 blocks (4-32 h, mean 8 h), cut at
`swing_max_blocks`. `engine_swing_round(secret, season, step)` is a pure function of the season secret, so players
cannot predict it and restarts do not matter.

**Targets.** `engine_swing_targets(secret, season, round, live)`: each coin draws a lognormal multiple (sigma
`swing_sigma`, 0.55), the multiples are rescaled so the seed-weighted targets add up to the seed cash (the high coins
are paid for by the low ones), then clamped to 0.4x..2.25x (inside the band with a small margin).

**Steps.** Outside an event the chance a move goes up is `0.5 + 0.45 * tanh(gain * ln(target / current))`, with
`swing_gain_up` (1.5) above the target and `swing_gain_down` (3.5) below it: the pull up is gentle and the pull down
steep, so coins spend most of their time creeping up and come down fast. A move toward the target is larger the
further away the coin is (`swing_boost`). The edge pull near the band limits still applies, per side. During an event
nothing changes except the event's direction odds.

**Kill switches** (no code change): `swings_enabled = false` (v3 behaviour: daily moods, 3% catch-up, but the
wider band), `events_enabled`, `tempo_enabled`, `engine_enabled`.

**Known effects.** The player price-band pause (`PRICE_BAND_BPS` 2500 over 5 minutes) triggers readily on a
crash or spike. Events and legs still only play out while someone is making calls; an absence ends in one catch-up
capped at 20%.

## 17. 3 Nov 2026: retune, maintenance and the comeback floor

Migrations `20261104051751_engine_retire_event_wrappers.sql`, `20261104051836_engine_daytime_events.sql`,
`20261104051950_comeback_floor.sql`. Requested by the owner mid-season: more stakes, but safer. Measured in production
after 1.5 days of season 1: 22 ranked players, returns from -79% to +235% (top 10% above +141%), so stakes were already
high; the unsafe parts were the overnight catch-up (one +20% jump on the first poll after a 7-hour gap) and that a
player who went broke had nothing to do until Sunday. So volatility moves to the hours players can see it, and a floor
keeps everyone in the game.

| Setting | v4 | 3 Nov 2026 |
|---|---|---|
| events per day (4 coins) | `events_min`..`events_max` 3-6, at most 1 per coin, so 3.8 on average | **5-8**, `events_per_coin` **2** (opposite halves of the day), 6.5 on average |
| event kinds | crash 8-25 min 30-50% (40), spike 8-20 min 30-50% (12), run 20-90 min 10-25% 45% up (48) | **crash 18-35 min 25-40% (30), spike 18-35 min 25-40% (20), run 30-90 min 15-30% 50% up (50)**; crashes and spikes share a duration range so the end time hides the direction |
| warning | 4 minutes | **5 minutes**, now shown on the ticker cards |
| event-minutes per day | about 133 | **about 275** |
| share of events going up | 35% | **46%** (a warning no longer says "probably a crash") |
| catch-up cap | 2000 bps | **500 bps** |

**Why slower events.** A 50% move in 8 minutes ran about 2% per step, so its 5-minute move was about 35% and the first
player trade tripped the 25%/5-minute price-band pause, freezing trading in the coin at the most interesting moment.
The new kinds keep an event coin's 5-minute move under 25% (tested: at most 5% of events reach it).

**Scheduling.** `engine_day_events` with `events_per_coin = 2`: the first pass gives each coin one event, alternating
morning and afternoon in draw order; the second pass gives coins a second event in the other half. Morning events end
by `14:30 - event_warn_minutes`, afternoon events start at 14:30 or later, so one coin's flags never overlap.
`events_per_coin = 1` reproduces the v4 schedule exactly (tested over 365 days and three secrets).

**Targets around where coins are (`swing_relative`).** The 3 Nov audit measured that a coin's public price against its
start predicted its next hours: every v4 target averages the seed, so coins under 0.6x of their start returned +17% in
the next 2 hours on average and coins above 1.3x returned -6.6%, on every one of 20 secrets, and buying the cheapest coin
turned 50 XT into about 209 XT over 6 days. With `swing_relative`, the first step of each round stores every coin's
position in `xtal_private.engine_round_anchor`, and the round's targets are those positions times the same
left-skewed draws as before, rescaled so the seed-weighted total is unchanged, then clamped to the band margins. Coins
wander from where they are instead of snapping back to their start; only the band edges still push back. A coin with a
glide keeps its absolute glide target. Measured on a 0.5x / 1.8x market: the average log pull is +0.62 / -0.62 with
absolute targets and +0.06 / -0.06 with relative ones.

**Events stick (`swing_event_anchor`).** While an event ran its coin's target stayed put, so the pull undid every crash
and spike within about an hour (correlation between an event and the hour after it about -0.8 to -0.9), which made the
event badge a buy/sell signal (+30% average buying at the end of a crash). With `swing_event_anchor`, every event that
started in the current round and has finished multiplies its coin's target by the event's planned move
(`engine_event_target_factors`), so the move holds for the rest of the round. The catch-up counts only events that
finished before its quiet period began (events that ran), within its 5% cap.

**Switching on mid-round.** Two cutoffs keep the switch from rewriting the round under way. Rounds that began before
`swing_anchor_since_step` keep the v4 targets exactly (it is set once, when the options go on). Only events that start
at or after `swing_event_since_step` move a target; it is set again whenever the event schedule changes (event settings,
school hours), because the schedule is recomputed and its earlier events never ran. `admin.ts engine set` moves it for
every event setting. Absolute-target rounds keep the v4 targets' own total, so without events they are exactly v4.

**Donors.** `max_jump_bps` now caps every pool in a jump, not just the mover: only donors that can pay a full
`max_jump_bps` share inside their band take part, the amount is capped at `max_jump_bps` of the donors' cash, each donor
pays the floor of its share, and the mover receives exactly what the donors pay. A coin sitting at its band edge
therefore no longer blocks every other coin's moves in that direction. Random draws are unchanged.

**Lock waits.** `advance_market` has `lock_timeout = 1s`: a trade or claim that can't get the engine lock in a second
goes ahead at current prices (the error is caught and logged) instead of waiting into a statement timeout.

**LOSI event retired.** `engine_step` / `engine_catchup` / `advance_market` no longer go through the one-time event's
wrappers (the event expired after applying 1 of 60 steps; see docs/LOSI_TIMED_EVENT.md). The event's table, notices and
helper functions remain as inert history.

**Defaults = production.** The `tiers` and `poll_quiet_ms` column defaults now equal production, and every setting
above has a matching default. Test and simulator databases rebuild `engine_config` from defaults; before this they ran
v2's smaller tiers (mean jump about 57 bps instead of about 116 bps), so every simulation used to tune v3 and v4
showed a market about half as jumpy as production.

**Comeback floor.** `COMEBACK_FLOOR_CASH` (1000 = 10 XT; 0 = off). A player whose net worth (cash plus the after-fee sale
value of every full holding, the leaderboard valuation) is below the floor can call `claim_comeback()` once per Los
Angeles day. It credits `floor - net worth` as cash and adds the same amount to `wallets.start_cash`, writes a
`comeback` ledger row and an `xtal_private.comeback_claims` record. Season return stays (net worth - everything given) /
everything given. With the 50 XT start a first claim lands a broke player between about -83% and -80%: it can reorder
players who are all below the floor, but a claimant never passes anyone who stayed at 10 XT or more, and every later
claim lowers the claimant's return further (the given amount grows, the floor doesn't). `check_invariants` counts comeback money
with grants and requires start cash = grant + comebacks and one claim record per comeback row. Known tradeoff: a second
account could farm 10 XT a day; extra accounts are already against the rules.

**Not changed mid-season:** `band_bps` / `band_up_bps` (pools keep their season-open limits), `POOL_SEED_CASH`,
`START_BALANCE`, `step_seconds`.

**Rollback.** Swings: `swing_relative = false, swing_event_anchor = false` (exactly the v4 targets again). Events and
catch-up: `events_per_coin = 1, events_min = 3, events_max = 6, event_warn_minutes = 4,
event_kinds = [[40,8,25,3000,5000,0],[12,8,20,3000,5000,100],[48,20,90,1000,2500,45]], swing_catchup_cap_bps = 2000`
(at night), or `events_enabled = false`. Floor: `COMEBACK_FLOOR_CASH = 0`.

**School hours** (`20261104052054_school_hours.sql`, owner request after teachers raised XTAL being played in class).
Closed on school days 07:45-14:15 Los Angeles time (`SCHOOL_HOURS_ENABLED`, `SCHOOL_CLOSE_START_MIN`,
`SCHOOL_CLOSE_END_MIN`, `SCHOOL_DAYS`). `market_closed_at(ts)` gates `advance_market` (no movement; the baseline moves to
now), trades and comeback claims (`MARKET_CLOSED`), event flags and `server_site_paused` / `server_site_status` (closed
screen). When a quiet period spans today's closure, `advance_market` starts it at the closure's end, so 14:15 never
brings a catch-up of the school day. `engine_day_events` starts school-day windows at the closure end plus the warning
time (14:20) and centres the two halves on the remaining window; the draws are unchanged, so with the closure off the
schedule is exactly the section 17 one.
