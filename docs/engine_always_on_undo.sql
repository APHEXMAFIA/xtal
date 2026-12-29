begin;
select set_config('lock_timeout', '3s', true);
select cron.unschedule(jobname) from cron.job where jobname = 'xtal-engine';
update xtal_private.engine_config set ah_every_steps = 8 where true;
alter table xtal_private.engine_config alter column ah_every_steps set default 8;
create or replace function xtal_private.admin_schedule_jobs(p_on boolean)
returns jsonb
language plpgsql set search_path = '' as $$
begin
  perform cron.unschedule(j.jobname) from cron.job j where j.jobname like 'xtal-%';
  if p_on then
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
drop function xtal_private.engine_tick();
commit;
