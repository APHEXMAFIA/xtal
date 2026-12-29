# Market engine: operations

The engine is specified in `docs/ENGINE_SPEC.md` (v2 sections 1-14, v3 section 15, v4 swings section 16, the 3 Nov 2026
retune and comeback floor section 17). It runs in production (`nabjcpynsvmafijknawd`). Admin commands run from
`backend/` with `XTAL_DATABASE_URL` set (and `--yes` for a remote database).

## What runs, and when

- **Engine job:** pg_cron runs `xtal_private.engine_tick()` every 15 seconds (`xtal-engine`,
  `20261228050000_engine_always_on.sql`), so prices move with nobody online. The market also still advances inside calls
  players make:
  - authenticated `get_market` polls (non-blocking try);
  - every trade (`execute_trade`) and comeback claim (`claim_comeback`), which wait up to 1 s for the engine lock so
    they act on an up-to-date price. If the lock isn't free in 1 s the call goes ahead at the current prices and one
    `engine_errors` row records the skipped advance.
- **Steps:** 15-second steps tied to the database clock (`now()`); polling faster can't create more steps. After hours
  (22:00-07:00 Los Angeles) every step is still eligible, with the gentler after-hours odds and sizes.
- **Gaps:** more than 20 missed steps (5 minutes), which now means the job was down, apply one catch-up instead, at
  most `swing_catchup_cap_bps` per coin (500 = 5%).
- **Database size:** with the fast market off, every price change writes ledger rows, which are never deleted (about
  6 MB a day with 4 live coins; the Supabase Free plan stops accepting writes at 500 MB). With it on, routine engine
  moves are summed per coin and hour and a step saves one chart point per coin. Chart points are cleared at the weekly
  reset.
- **Events:** 5-8 a day between 08:00 and 21:00 Los Angeles, at most two per coin in opposite halves of the day, each
  announced 5 minutes ahead with the direction hidden (`get_market.events`, shown on the ticker cards).
- **pg_cron jobs** (`jobs on`): `xtal-engine` every 15 seconds, `xtal-season-clock` at :01 hourly (the Sunday reset), `xtal-invariants` at :31 hourly
  (reconcile), `xtal-cleanup` daily. The leaderboard refreshes lazily, at most once per 60 seconds, on read.

To turn the engine job off and go back to the old behaviour, run `docs/engine_always_on_undo.sql` in the SQL editor.
The job keeps one day of its own `cron.job_run_details` rows.

## Fast market

`docs/fast_market_on.sql` (needs `20261228060000_fast_market_storage.sql`) switches to 5-second steps with more and
bigger moves, 5-second screen updates and summed bookkeeping. `docs/fast_market_off.sql` switches back. Run either in
the SQL editor; both work mid-season. Run the off script before `jobs off` / `jobs on` only if you want 15 seconds
again: `jobs on` uses whatever step length is set. Watch Vercel function and Supabase egress usage in the first week,
since screens update three times as often.

## School hours

XTAL is closed on school days (Monday to Friday) from 07:45 to 14:15 Los Angeles time
(`20261104052054_school_hours.sql`). While closed: every page shows "XTAL is closed during school hours" with the
reopening time, trades and comeback claims are refused with `MARKET_CLOSED`, the engine does not move, and there are no
event warnings. The closure is not market time: the first poll after 14:15 does not catch up the closed hours. On school
days the big moves are scheduled from 14:20 to 21:00; weekends keep 08:00-21:00.

```sql
update public.config set value = 0 where key = 'SCHOOL_HOURS_ENABLED';   -- off (e.g. a holiday week); 1 = on
update public.config set value = 465 where key = 'SCHOOL_CLOSE_START_MIN';   -- minutes after midnight LA (07:45)
update public.config set value = 855 where key = 'SCHOOL_CLOSE_END_MIN';     -- 14:15
update public.config set value = 31 where key = 'SCHOOL_DAYS';               -- bit mask: Mon 1, Tue 2, Wed 4, Thu 8, Fri 16, Sat 32, Sun 64
```

Changing these mid-day reshapes that day's event schedule; change them in the evening, and restart event anchoring in
the same statement batch so the recomputed schedule's earlier events never count as moves:

```sql
update xtal_private.engine_config set swing_event_since_step = floor(extract(epoch from now()) / step_seconds)::bigint where true;
```

A one-off day off is easiest with the owner pause (`admin_set_trading_halted`).

## Kill switches

```bash
npx tsx scripts/admin.ts engine off        # market freezes; trades and reads keep working
npx tsx scripts/admin.ts engine on         # never replays a backlog (the baseline moved while it was off)
npx tsx scripts/admin.ts engine status     # config, regime, last step time, errors in the last day
npx tsx scripts/admin.ts engine set events_enabled false   # no more big moves (takes effect immediately)
```

Comeback floor: `update public.config set value = 0 where key = 'COMEBACK_FLOOR_CASH'` turns claims off. Claims already
made stay in the ledger (append-only) and stay reconciled.

## Halt trading

`season halt` / `season resume`. While trading is halted the engine and comeback claims are no-ops too. Resume runs
the invariant check first and refuses if anything is off.

## Tuning

```bash
npx tsx scripts/admin.ts engine set swing_catchup_cap_bps 500
```

- The table's CHECK constraints refuse unsafe values (jumps above 400 bps, catch-up above 5000 bps, band down above
  8000 bps, bad event kinds).
- **Event settings** (`events_*`, `event_*`) reshape the current day's schedule immediately: change them between 21:05
  and 07:45 Los Angeles time, never while a warning or event is showing, and set `swing_event_since_step` to the
  current step at the same time (School hours above). `swing_anchor_since_step` is set once, when relative targets go on;
  leave it alone.
- **Band settings** (`band_bps`, `band_up_bps`) reach pools only at the next season open (pools keep the limits set when
  the season opened). Change them at the Sunday reset.
- **Never change `step_seconds` mid-season**: nothing rebases the step baseline.
- `admin.ts engine set` warns about the last three cases.

## Failure behavior

| Situation | What happens | What to do |
|---|---|---|
| Engine throws | The move rolls back. One row goes to `xtal_private.engine_errors` (at most 1 per minute, last 500 kept). Reads and trades continue at current prices. | `engine status` shows the error count. Read `select * from xtal_private.engine_errors order by id desc limit 5`. Fix; the next call resumes. |
| Engine lock busy for 1 s | The trade, claim or read goes ahead without advancing; `engine_errors` shows `lock timeout`. | Nothing, unless it repeats: then look for a long-running transaction in `pg_stat_activity`. |
| Reconcile finds a violation | `run_invariant_check` halts trading **and** turns the engine off, and writes an `invariant_violation` alert. | Read the alert (`alerts`). Fix the data with a reviewed SQL change, then `season resume` (which re-checks), then `engine on`. |
| 20+ clients hit a due step | One call gets the lock and applies it; the rest return the current state. The unique key on engine ledger rows is the backstop. | Nothing. |
| Engine job stopped for hours | The first call afterwards applies one catch-up, at most 5% per coin. | Check `xtal-engine` in `cron.job` and `cron.job_run_details`. |
| Clock goes backwards | `cur <= last_step_no`, so nothing happens until time catches up. | Nothing. |
| Reset while advancing | Both take the same locks (season, then engine), so one waits for the other. | Nothing. |

## Bringing one coin back to a price

Use the glide (`admin_engine_glide(symbol, price, glide, hold)`, or Start glide on the owner panel), which steers the
coin's swing target and lets normal steps walk it there over hours. Don't build one-off step-by-step events: the
3 Nov 2026 LOSI event applied 1 of its 60 steps because it ran at night, when polls were more than 5 minutes apart and
every call took the catch-up path (docs/LOSI_TIMED_EVENT.md).

## What reconcile checks

- (a) closed economy: wallets + pools + burned fees = grants + comebacks + seeds;
- (b) coin conservation; wallets, holdings and pools match the ledger;
- start cash = the season grant + the player's comeback top-ups, and every `comeback` ledger row has exactly one claim
  record;
- (c) every engine step and catch-up sums to zero (`engine_step_zero_sum`);
- (d) each pool's `rot_net` equals its engine history (old `rotation` rows included) and stays inside its band.
