-- A season_clock error is caught inside run_job's subtransaction, so the reset has
-- already rolled back and the open season is unchanged. Setting TRADING_HALTED here
-- stuck: weekly_reset and admission ignore the flag, and a later successful clock
-- does not clear it, so players could be admitted into a market that rejects every
-- trade. Record the heartbeat error and the hourly job_failed alert, and leave the
-- halt flag alone. A real invariant mismatch still halts and disables the engine
-- inside run_invariant_check, which returns normally. A successful reset does not
-- clear an existing halt.

create or replace function xtal_private.run_job(p_job text)
returns jsonb
language plpgsql set search_path = '' as $$
declare v_result jsonb; v_msg text; v_last_error_at timestamptz;
begin
  begin
    v_result := case p_job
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
    return jsonb_build_object('ok', false, 'job', p_job, 'error', v_msg);
  end;
  insert into xtal_private.job_heartbeat (job, last_ok_at, last_result) values (p_job, now(), v_result)
    on conflict (job) do update set last_ok_at = excluded.last_ok_at, last_result = excluded.last_result;
  return v_result;
end $$;
