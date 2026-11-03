-- Compatibility disclosure for player tabs still running the preceding client build.
-- Inert until the explicitly authorized one-time event is started. No extra polling or controls.
do $guard$ begin
  if (select md5(prosrc) from pg_proc where oid='xtal_private.admin_start_losi_timed_event()'::regprocedure)
      is distinct from 'a97a5f209df9e608efea4582ff394554' then raise exception 'LOSI starter changed; review contract'; end if;
end $guard$;
alter table xtal_private.losi_timed_event add column notice_id bigint references xtal_private.notices(id) on delete set null;
do $notice$ declare d text; needle text; replacement text; begin
  select pg_get_functiondef('xtal_private.admin_start_losi_timed_event()'::regprocedure) into d;
  needle:='  return (select to_jsonb(e) from xtal_private.losi_timed_event e where singleton);';
  if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'Unexpected LOSI starter ending'; end if;
  replacement:=$insert$  with notice as (
    insert into xtal_private.notices(title,body,expires_at)
    values('One-time LOSI market event',format(
      'Administrator-directed LOSI adjustment toward 50 XT over 15 minutes. Starts %s Pacific; ends %s Pacific. Trades and safety limits affect the outcome. Other coin pools can change.',
      to_char(to_timestamp(st*15) at time zone 'America/Los_Angeles','HH12:MI AM'),
      to_char(to_timestamp((st+60)*15) at time zone 'America/Los_Angeles','HH12:MI AM')),
      to_timestamp((st+60)*15)) returning id
  ) update xtal_private.losi_timed_event set notice_id=(select id from notice) where singleton;
$insert$||needle;
  execute replace(d,needle,replacement);
end $notice$;
create or replace function xtal_private.admin_cancel_losi_timed_event() returns boolean
language plpgsql set search_path = '' as $$
declare notice bigint;
begin
  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());
  perform pg_advisory_xact_lock(xtal_private.engine_lock_key());
  update xtal_private.losi_timed_event set status='cancelled',finished_at=now()
    where singleton and status='running' returning notice_id into notice;
  if not found then return false; end if;
  update xtal_private.notices set expires_at=clock_timestamp() where id=notice;
  return true;
end $$;
