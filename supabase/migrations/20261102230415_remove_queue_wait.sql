-- Remove timed admission, preserving registered-player/session and season gates.
-- Historical queue records remain for audit; no accounts or financial rows change.
do $$ declare d text; a text; b text;
begin
 select pg_get_functiondef('public.market_access_allowed()'::regprocedure) into d;
 a := 'and exists(select 1 from xtal_private.launch_queue q where q.user_id = auth.uid() and q.admitted_at is not null)';
 b := 'and exists(select 1 from public.profiles p where p.user_id = auth.uid())';
 if position(a in d)=0 then raise exception 'unexpected market access gate; abort'; end if;
 execute replace(d,a,b);
 select pg_get_functiondef('xtal_private.enroll_launch_player(uuid)'::regprocedure) into d;
 a := 'insert into xtal_private.launch_queue(user_id) values(p_user_id) on conflict(user_id) do nothing;';
 b := 'insert into xtal_private.launch_queue(user_id, admitted_at) values(p_user_id, clock_timestamp()) on conflict(user_id) do nothing;';
 if position(a in d)=0 then raise exception 'unexpected enrollment function; abort'; end if;
 execute replace(d,a,b);
 select pg_get_functiondef('public.launch_queue_status()'::regprocedure) into d;
 a := 'v_admitted is not null and public.market_access_allowed()';
 if position(a in d)=0 then raise exception 'unexpected legacy status gate; abort'; end if;
 execute replace(d,a,'public.market_access_allowed()');
end $$;
-- Retire only the queue admission scheduler. Maintenance jobs remain scheduled.
select cron.unschedule(jobid) from cron.job where jobname='xtal_launch_queue_admit';
