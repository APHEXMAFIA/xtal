# Player query speed (Part A, 4 Nov 2026)

## Production, before

`pg_stat_statements` since 26 Oct (role `authenticated`, 126,217 calls, 8.3 ms average; 61,000 of the calls are
PostgREST's 0.1 ms per-request `set_config`):

| Function | Calls | Min | Mean | Std dev | Max | Share of time |
|---|---|---|---|---|---|---|
| `get_market` (poll) | 28,633 | 3.4 ms | 20.7 ms | 96.9 ms | 5.5 s | 56% |
| `get_chart` | 14,706 | 2.1 | 10.5 | 56.3 | 3.6 s | 15% |
| `get_snapshot` | 2,022 | 6.1 | 37.6 | 131.7 | 4.4 s | 7% |
| `get_leaderboard` | 3,196 | 2.3 | 20-30 | 86-111 | 2.5 s | 8% |
| `execute_trade_once` | 795 | 4.4 | 68.5 | 318.1 | 7.4 s | 5% |
| `player_notices` | 1,790 | 0.5 | 9.3 | 43.6 | 1.5 s | 1.5% |

The mean is driven by rare slow calls, not by the typical call: the standard deviation is 4-5 times the mean, and even
`player_notices` (a few index lookups, 0.5 ms at best) averages 9.3 ms. The database is tiny (ledger 33k rows, 10 MB)
and fully in memory (`shared_blks_read` is about 0).

Where the slow calls come from:
1. **Cold connections.** The first call on a new database connection compiles every plpgsql function it touches and
   plans every statement. Measured locally: poll 30 ms on a new connection (max 134 ms) against 4.8 ms warm; snapshot
   18.8 against 13.3; chart 7.5 against 3.6. PostgREST recycles connections (its youngest was 3 seconds old).
2. **Engine steps.** A poll that runs the due step costs about 5 ms more locally (round targets are recomputed every
   step).
3. **Lock waits.** Trades waited up to 7.4 s for the engine lock; `20261103180000` caps the wait at 1 s.
4. **The Free plan's shared CPU.** Not measurable from inside the database; consistent with every function, even the
   trivial ones, showing the same tail.

## Method

- `backend/scripts/perf-seed.ts`: production's volumes and rules on a local disposable stack (season from 2 Nov
  02:05 UTC, 4 coins at production start prices, 32 players, engine history step by step at the real cadence, about 700
  trades through `execute_trade_once`, production config). Snapshot it as a template database and vacuum it.
- `backend/scripts/perf-profile.ts`: replays every player read the site makes, as signed-in players with live sessions,
  per function: wall time (mean, p50, p95, max) and, with `pg_stat_statements.track = all`, the costliest inner
  statements. Polls are split by whether they ran an engine step.
- `backend/scripts/perf-cold.ts`: first call on a new connection against warm calls.
- **Caveat found the hard way:** `track = all` adds overhead to every nested statement, so it exaggerates code that
  makes many small calls (the event-flag schedule looked like 1.4 ms; it is 0.8 ms). Every finding was re-timed in a
  warm loop without tracking before acting on it.

## What changed

`20261104074109_perf_standings_profile.sql`, exact results (`backend/tests/perf-equivalence.test.ts` runs the old and new
definitions side by side: identical standings, rows and order, across fee values 0 to 9999 and a missing FEE_BPS,
after hundreds of random trades and with suspended players; identical `get_profile` JSON for every player; the test
fails on a one-unit rounding change):
- `season_standings` reads FEE_BPS once and does `calc_sell`'s arithmetic inline with its exact rounding, instead of
  `liquidation_value` -> `cfg` + plpgsql `calc_sell` per holding.
- `get_profile` builds the standings once instead of twice.

Local, production-sized copy, same data before and after:

| Function | Before | After |
|---|---|---|
| `get_profile` | 18.7 ms (p95 25.0) | 5.2 ms (p95 6.0) |
| `get_snapshot` | 10.9 ms (p95 14.9) | 7.0 ms (p95 10.0) |

The leaderboard refresh, the weekly reset's final standings and every other caller of `season_standings` get the same
speed-up. Run-to-run noise on untouched functions was 6-27%; nothing else is claimed.

## Tried and dropped (measured no gain)

| Change | Before | After | Why |
|---|---|---|---|
| Per-day cache of the poll's event schedule | 0.82 ms | 0.90 ms | building a safe cache key costs as much as the 49 HMAC draws |
| Presence: skip the upsert when the row is fresh | 0.11 ms | 0.17 ms | the extra check costs more than the no-op conflict |
| Session lookup by primary key (uuid cast) | 0.69 ms | 0.76 ms | with 65 sessions the scan is cheaper than the regex; only wins at thousands |
| Chart: group by bucket, then fetch the last tick | 6.3 ms | 10.0 ms | the planner flattens it into a full hash join |

## What is left

A warm, quiet poll is about 2.0 ms of server time locally, spread over a dozen pieces of 0.02-0.4 ms (launch readiness
0.20, poll interval 0.41, school-hours check 0.25, event flags 0.79, session/beta/profile 0.05-0.08 each, five
`auth.uid()` parses at 0.02). Trimming them could save perhaps a third of that; it would not touch the slow-call tail.

The levers for production's average are outside the SQL: a larger, less shared database (Pro plan, which also brings
daily backups) and fewer cold connections. Inside the engine, caching each round's targets once per round would cut the
step cost; that is engine core and was left for a separate change.

## Re-running

```bash
cd backend
XTAL_SUPABASE_WORKDIR=<stack> XTAL_DISPOSABLE_DB=<id> npx tsx scripts/perf-seed.ts
# snapshot: create database perf_base template postgres owner postgres (stop rest/auth first); vacuum (full, analyze)
# clone:    create database perf_run template perf_base owner postgres
PERF_DB=perf_run PERF_OUT=/tmp XTAL_SUPABASE_WORKDIR=<stack> XTAL_DISPOSABLE_DB=<id> npx tsx scripts/perf-profile.ts before 150
```

Compare production after a release by snapshotting `pg_stat_statements` (calls, total_exec_time per queryid) at deploy
and diffing a day later; no stats reset needed.
