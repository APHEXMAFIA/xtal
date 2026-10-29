# Market engine v2: operations

The engine is described in `docs/ENGINE_SPEC.md` and the migration is `supabase/migrations/20261028200000_engine_v2.sql`.
Admin commands run from `backend/` with `XTAL_DATABASE_URL` set (and `--yes` for a remote database). Status:
**local only**. The engine isn't applied to the XTAL production project.

## What runs, and when

- **No engine cron.** The market advances inside calls players already make:
  - authenticated `get_market` polls (non-blocking try);
  - every trade (`execute_trade`), which waits so it always trades on the up-to-date price.
- **Steps:**
  - 30-second steps, tied to the database clock (`now()`); polling faster can't create more steps;
  - more than 10 missed steps (5 minutes) apply one capped catch-up instead.
- **pg_cron jobs left** (`jobs on`):
  - `xtal-season-clock` at :01 hourly: the Sunday reset;
  - `xtal-invariants` at :31 hourly: reconcile;
  - `xtal-cleanup` daily.
- **Removed jobs:** the old rotation and leaderboard jobs are gone. The leaderboard now refreshes lazily: at most once
  per 60 seconds, on read.

## Kill switch

```bash
npx tsx scripts/admin.ts engine off        # market freezes; trades and reads keep working
npx tsx scripts/admin.ts engine on         # never replays a backlog (the baseline moved while it was off)
npx tsx scripts/admin.ts engine status     # config, regime, last step time, errors in the last day
```

While it's off, the game is a pure player-to-player market. Turning it on applies at most normal 30-second steps
from then on.

## Halt trading

`season halt` / `season resume`. While trading is halted the engine is a no-op too: the baseline moves forward and
nothing moves. Resume runs the invariant check first and refuses if anything is off.

## Tuning

```bash
npx tsx scripts/admin.ts engine set p_jump_bps 2500
```

The table's CHECK constraints refuse unsafe values:
- `p_bias_bps` must stay between 5000 and 6000, so never above 0.60;
- jumps can't exceed 400 bps;
- catch-up can't exceed 500 bps;
- the band can't exceed 4000 bps.

Change settings at the Sunday reset when possible, so a week stays fair.

## Failure behavior

| Situation | What happens | What to do |
|---|---|---|
| Engine throws | The move rolls back. One row goes to `xtal_private.engine_errors` (at most 1 per minute, last 500 kept). The market freezes; reads and trades continue. | `engine status` shows the error count. Read `select * from xtal_private.engine_errors order by id desc limit 5`. Fix, then nothing else is needed: the next call resumes. |
| Reconcile finds a violation | `run_invariant_check` halts trading **and** turns the engine off, and writes an `invariant_violation` alert with the details. | Read the alert (`alerts`). Fix the data with a reviewed SQL change, then `season resume` (which re-checks), then `engine on`. |
| 20+ clients hit a due step | One call gets the lock and applies it; the rest return the current state. The unique key on engine ledger rows is the backstop. | Nothing. |
| Server down for days | The first call afterwards applies one catch-up, capped at 3% per ticker. | Nothing. |
| Clock goes backwards | `cur <= last_step_no`, so nothing happens until time catches up. | Nothing. |
| Reset while advancing | Both take the same locks (season, then engine), so one waits for the other. | Nothing. |

## Checks reconcile adds (spec section 7)

- **(c)** every engine step and catch-up sums to zero (`engine_step_zero_sum`);
- **(d)** each pool's `rot_net` equals its engine history in the ledger, with old `rotation` rows included
  (`rot_net_vs_ledger`), and stays within ±`rot_limit`.

The existing checks (a) closed economy and (b) coin conservation are unchanged, because engine moves never change
total pool cash or coins.

## Rollback

- **Soft:** `engine off`. Reads, trades and the leaderboard keep working.
- **Remove the engine but keep its history:** replace `get_market` and `execute_trade` with versions that don't call
  `advance_market`. Engine ledger rows stay; they're history, and reconcile keeps them consistent.
- **The old per-minute rotation is gone:** its function and `pool_rotation` table are dropped, and its net cash now
  lives in `pools.rot_net`. Bringing it back would mean restoring those from migration `20261028003641`.
- **When to activate:** prefer a season boundary (the Sunday reset). Mid-week activation is acceptable only with the
  kill switch ready and reconcile passing. The migration carries a running season's rotation history over into
  `rot_net`, and its band widens from 20% to 30%.
