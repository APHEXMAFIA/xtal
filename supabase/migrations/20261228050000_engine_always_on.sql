-- The market keeps moving with nobody online (owner request, 27 Dec 2026).
-- Until now the engine advanced only inside players' calls, so prices stood still while nobody was looking and jumped
-- once (the catch-up) when someone returned. A pg_cron job now runs it every 15 seconds, one engine step. The same
-- advance_market as before does the work, so it still does nothing while trading is halted (owner pause), during a
-- school closure, outside a season or with the engine off. The catch-up stays for when the job itself has been down.
-- After hours every step is now eligible (was every 8th: one price change in about 5 minutes with 4 coins). The
-- after-hours odds and sizes are unchanged.
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

update xtal_private.engine_config set ah_every_steps = 1 where true;
alter table xtal_private.engine_config alter column ah_every_steps set default 1;

-- The cron entry point: never waits for a busy engine, and records an error instead of failing the job.
create function xtal_private.engine_tick() returns void
language plpgsql set search_path = '' as $$
begin
  begin
    perform xtal_private.advance_market(false);
  exception when others then
    perform xtal_private.engine_log_error('cron', sqlerrm);
  end;
  -- pg_cron logs every run (5,760 rows a day for this job): keep one day of them. Checked about once an hour.
  if extract(epoch from now())::bigint % 3600 < 15 then
    begin
      delete from cron.job_run_details d using cron.job j
       where d.jobid = j.jobid and j.jobname = 'xtal-engine' and d.start_time < now() - interval '1 day';
    exception when others then
      perform xtal_private.engine_log_error('cron', sqlerrm);
    end;
  end if;
end $$;
revoke all on function xtal_private.engine_tick() from public, anon, authenticated;

-- `jobs on` / `jobs off` now include the engine job.
create or replace function xtal_private.admin_schedule_jobs(p_on boolean)
returns jsonb
language plpgsql set search_path = '' as $$
begin
  perform cron.unschedule(j.jobname) from cron.job j where j.jobname like 'xtal-%';
  if p_on then
    perform cron.schedule('xtal-engine', '15 seconds',
      $c$set statement_timeout = '10s'; select xtal_private.engine_tick()$c$);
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

-- Where the jobs are already on (production), start the engine job now. A fresh or test database stays without it.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'xtal-season-clock') then
    perform cron.schedule('xtal-engine', '15 seconds',
      $c$set statement_timeout = '10s'; select xtal_private.engine_tick()$c$);
  end if;
end $$;

commit;
