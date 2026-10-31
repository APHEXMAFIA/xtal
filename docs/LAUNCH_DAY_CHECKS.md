# Launch-day checks (Sunday 1 Nov → Monday 2 Nov 2026)

Times are America/Los_Angeles. US daylight saving ends at 2 AM on Sunday 1 Nov, so from then on Los Angeles is UTC-8:
the beta cutoff, Sunday 6:00 PM, is **2026-11-02 02:00 UTC**, and public opening, Monday 7:00 AM, is **2026-11-02 15:00 UTC**.
Both instants are written into 17 database functions and `lib/prelaunch.ts`; `backend/tests/launch-rehearsal.test.ts`
checks they agree.

Nothing here sends an alert by itself. A person has to run these checks at these times, or an alert has to be set up and
its delivery tested. Every query is read-only; run it in the Supabase SQL editor of the XTAL project.

| When (LA) | What should have happened | Check | Expected |
|---|---|---|---|
| Sun 5:45 PM | Nothing yet | **A** | season ends `2026-11-02 02:00:00+00`; jobs include `xtal-beta-scrub`, `xtal-season-clock`, `xtal_launch_queue_admit`; invariants `[]`; halted `0` |
| Sun 6:05 PM | Beta scrub (every minute from 6:00) and weekly reset (6:01) | **B** | one open season starting at or after 02:00 UTC and ending `2026-11-09 02:00:00+00`; 4 beta rows scrubbed; no beta wallet in the new season; one wallet per real player; last `season_clock` run succeeded; invariants `[]`; halted `0` |
| Sun 7:05 PM | Beta Auth deletion (Vercel cron, sometime 6:00–6:59 PM) | **C** | 4 beta rows with `auth_deleted_at`; if not, it retries the next evening (the database already refuses those accounts) |
| Mon 6:45 AM | Overnight: no access, no admissions | **D** | `launch_season_ready` true; 0 admitted; the real players waiting |
| Mon 7:02 AM | Admission (every minute from 7:00, up to 100 a minute) | **D** | everyone admitted (13 players fit in the first batch); invariants `[]` |
| Mon 7:30 AM, 9 AM, noon | Trading | **E** | invariants `[]`; no new alerts or engine errors; halted `0` |

If **B** shows the old season still open, read section 4 of `docs/PRIVACY_AND_RECOVERY.md` ("A failed or blocked weekly reset").
Do not run `admin_schedule_jobs` before the beta scrub has finished: it removes the scrub job.

```sql
-- A: before the cutoff
select (select json_agg(json_build_object('id', id, 'status', status, 'starts', starts_at, 'ends', ends_at)) from public.seasons where status = 'open') open_season,
       (select string_agg(jobname, ', ' order by jobname) from cron.job where active) jobs,
       xtal_private.check_invariants() invariants,
       (select value from public.config where key = 'TRADING_HALTED') halted;

-- B: after the reset
select (select json_agg(json_build_object('id', id, 'status', status, 'starts', starts_at, 'ends', ends_at) order by id) from public.seasons) seasons,
       (select count(*) from xtal_private.beta_accounts where scrubbed_at is not null) beta_scrubbed,
       (select count(*) from public.wallets w join public.seasons s on s.id = w.season_id and s.status = 'open'
          where w.user_id in (select user_id from xtal_private.beta_accounts where user_id is not null)) beta_wallets_new_season,
       (select count(*) from public.wallets w join public.seasons s on s.id = w.season_id and s.status = 'open') wallets_new_season,
       (select count(*) from xtal_private.launch_queue) queued_players,
       (select last_ok_at from xtal_private.job_heartbeat where job = 'season_clock') season_clock_ok_at,
       (select last_error_at from xtal_private.job_heartbeat where job = 'season_clock') season_clock_error_at,
       (select json_agg(json_build_object('job', j.jobname, 'status', d.status, 'at', d.start_time) order by d.start_time desc)
          from (select * from cron.job_run_details order by start_time desc limit 8) d join cron.job j on j.jobid = d.jobid) recent_runs,
       xtal_private.check_invariants() invariants,
       (select value from public.config where key = 'TRADING_HALTED') halted;

-- C: beta Auth deletion
select count(*) filter (where auth_deleted_at is not null) auth_deleted, count(*) total from xtal_private.beta_accounts;

-- D: opening
select xtal_private.launch_season_ready() season_ready,
       count(*) filter (where admitted_at is null) waiting, count(*) filter (where admitted_at is not null) admitted,
       xtal_private.check_invariants() invariants
  from xtal_private.launch_queue;

-- E: during trading
select xtal_private.check_invariants() invariants,
       (select value from public.config where key = 'TRADING_HALTED') halted,
       (select count(*) from xtal_private.admin_alerts where acknowledged_at is null and created_at > now() - interval '1 day') new_alerts,
       (select count(*) from xtal_private.engine_errors where at > now() - interval '1 day') engine_errors;
```

Wall-clock times of the scheduled jobs are in UTC (`cron.job`): `xtal-season-clock` at minute 1 of every hour,
`xtal_launch_queue_admit` and `xtal-beta-scrub` every minute, `xtal-invariants` at minute 31, Vercel `beta-cleanup` daily
in the 02:00 UTC hour (Hobby plan: any time within that hour).
