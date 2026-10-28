-- Scheduled jobs (pg_cron) for the live market. Installing this migration does NOT schedule
-- anything: an admin turns the jobs on with xtal_private.admin_schedule_jobs(true)
-- (admin CLI: `jobs on`). Jobs run as the migration owner, never as an API role.
--
--   rotation      every minute        xtal_private.rotation_tick()
--   leaderboard   every minute        xtal_private.refresh_leaderboard()
--   season_clock  hourly at :01       weekly reset if due, then invariants
--   invariants    hourly at :31       xtal_private.run_invariant_check()
--   cleanup       daily 04:15 UTC     pg_cron run history older than 7 days

create extension if not exists pg_cron;

create function xtal_private.cleanup_job_history()
returns jsonb
language plpgsql set search_path = '' as $$
declare v_rows integer;
begin
  delete from cron.job_run_details where end_time < now() - interval '7 days';
  get diagnostics v_rows = row_count;
  return jsonb_build_object('action', 'cleaned', 'rows', v_rows);
end $$;

-- Runs one job, records a heartbeat, and turns any error into a heartbeat error plus an alert
-- (at most one alert per job per hour). A failed season clock halts trading: the reset is a
-- single transaction, so it rolled back completely, and the market must not reopen half-reset.
create function xtal_private.run_job(p_job text)
returns jsonb
language plpgsql set search_path = '' as $$
declare v_result jsonb; v_msg text; v_last_error_at timestamptz;
begin
  begin
    v_result := case p_job
      when 'rotation' then xtal_private.rotation_tick()
      when 'leaderboard' then xtal_private.refresh_leaderboard()
      when 'season_clock' then xtal_private.season_clock()
      when 'invariants' then xtal_private.run_invariant_check()
      when 'cleanup' then xtal_private.cleanup_job_history()
    end;
    if v_result is null then raise exception 'unknown job %', p_job; end if;
  exception when others then
    get stacked diagnostics v_msg = message_text;
    select last_error_at into v_last_error_at from xtal_private.job_heartbeat where job = p_job;
    insert into xtal_private.job_heartbeat (job, last_error, last_error_at) values (p_job, v_msg, now())
      on conflict (job) do update set last_error = excluded.last_error, last_error_at = excluded.last_error_at;
    if v_last_error_at is null or v_last_error_at < now() - interval '1 hour' then
      insert into xtal_private.admin_alerts (kind, detail)
        values ('job_failed', jsonb_build_object('job', p_job, 'message', v_msg));
    end if;
    if p_job = 'season_clock' then
      update public.config set value = 1, updated_at = now() where key = 'TRADING_HALTED';
    end if;
    return jsonb_build_object('ok', false, 'job', p_job, 'error', v_msg);
  end;
  insert into xtal_private.job_heartbeat (job, last_ok_at, last_result) values (p_job, now(), v_result)
    on conflict (job) do update set last_ok_at = excluded.last_ok_at, last_result = excluded.last_result;
  return v_result;
end $$;

-- Admin: schedule (true) or remove (false) every XTAL job. Idempotent.
create function xtal_private.admin_schedule_jobs(p_on boolean)
returns jsonb
language plpgsql set search_path = '' as $$
begin
  perform cron.unschedule(j.jobname) from cron.job j where j.jobname like 'xtal-%';
  if p_on then
    perform cron.schedule('xtal-rotation', '* * * * *',
      $c$set statement_timeout = '20s'; select xtal_private.run_job('rotation')$c$);
    perform cron.schedule('xtal-leaderboard', '* * * * *',
      $c$set statement_timeout = '20s'; select xtal_private.run_job('leaderboard')$c$);
    perform cron.schedule('xtal-season-clock', '1 * * * *',
      $c$set statement_timeout = '120s'; select xtal_private.run_job('season_clock')$c$);
    perform cron.schedule('xtal-invariants', '31 * * * *',
      $c$set statement_timeout = '120s'; select xtal_private.run_job('invariants')$c$);
    perform cron.schedule('xtal-cleanup', '15 4 * * *',
      $c$set statement_timeout = '120s'; select xtal_private.run_job('cleanup')$c$);
  end if;
  return jsonb_build_object('scheduled', (select coalesce(jsonb_agg(j.jobname order by j.jobname), '[]'::jsonb)
                                            from cron.job j where j.jobname like 'xtal-%'));
end $$;

-- Admin status: each job's last good run and whether it is late
-- (rotation/leaderboard > 5 minutes, season_clock/invariants > 2 hours, cleanup > 26 hours).
create function xtal_private.admin_status()
returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'trading_halted', xtal_private.cfg('TRADING_HALTED') <> 0,
    'rotation_enabled', xtal_private.cfg('ROTATION_ENABLED') <> 0,
    'rotation_tick_bps', xtal_private.cfg('ROTATION_TICK_BPS')::text,
    'market_version', (select version::text from xtal_private.market_state),
    'scheduled', (select coalesce(jsonb_agg(j.jobname order by j.jobname), '[]'::jsonb)
                    from cron.job j where j.jobname like 'xtal-%'),
    'jobs', (select jsonb_agg(jsonb_build_object(
               'job', e.job, 'last_ok_at', h.last_ok_at, 'last_error', h.last_error,
               'last_error_at', h.last_error_at,
               'late', h.last_ok_at is null or h.last_ok_at < now() - e.allowed) order by e.job)
               from (values ('rotation', interval '5 minutes'), ('leaderboard', interval '5 minutes'),
                            ('season_clock', interval '2 hours'), ('invariants', interval '2 hours'),
                            ('cleanup', interval '26 hours')) e(job, allowed)
               left join xtal_private.job_heartbeat h on h.job = e.job),
    'invariant_violations', xtal_private.check_invariants())
$$;

revoke execute on all functions in schema xtal_private from public, anon, authenticated, service_role;
