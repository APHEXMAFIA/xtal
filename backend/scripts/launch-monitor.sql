-- READ ONLY. Counts/status only; no credentials, invites, usernames or internal addresses.
-- Save snapshots privately. Never invoke reset/admission/cleanup/scheduler repair as a diagnostic.
begin read only;
select now() checked_at_utc, now() at time zone 'America/Los_Angeles' checked_at_pacific,
       timestamptz '2026-11-02 02:00+00' cutoff_utc,
       timestamptz '2026-11-02 15:00+00' opening_utc;
select id, status, starts_at, ends_at from public.seasons order by id;
select key, value from public.config order by key;
select count(*) designated_beta,
       count(*) filter(where scrubbed_at is not null) scrubbed,
       count(*) filter(where auth_deleted_at is not null) auth_cleanup_recorded,
       count(*) filter(where exists(select 1 from auth.users u where u.id=b.user_id)) auth_users_remaining
  from xtal_private.beta_accounts b;
select count(*) queued, count(*) filter(where admitted_at is not null) admitted,
       min(queue_no) first_position, max(queue_no) last_position from xtal_private.launch_queue;
select t.symbol,t.season_id,t.start_price,p.seed_cash,p.seed_coins,p.cash,p.coins,p.rot_net
  from public.tickers t left join public.pools p on p.ticker_id=t.id
 where t.season_id is null or t.season_id=(select id from public.seasons where status='open') order by t.id;
select count(*) beta_wallets_in_current_season
 from public.wallets w join xtal_private.beta_accounts b on b.user_id=w.user_id
 where w.season_id=(select id from public.seasons where status='open');
select xtal_private.check_invariants() invariants;
select jobname,schedule,active from cron.job order by jobname;
select j.jobname,d.status,d.start_time,d.end_time
  from cron.job j join lateral(select status,start_time,end_time from cron.job_run_details d
    where d.jobid=j.jobid order by start_time desc limit 2)d on true order by j.jobname,d.start_time desc;
select job,last_ok_at,last_error_at,last_result->>'action' action,last_result->>'reason' reason,
       last_error is not null has_error from xtal_private.job_heartbeat order by job;
commit;
