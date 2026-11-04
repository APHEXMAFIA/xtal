-- Banner and pop-ups from the owner's own Settings page (owner request, 4 Nov 2026: "add banners and notifications to
-- my account so I don't have to open my phone"). Same rules and rows as the admin panel's staff_set_banner,
-- staff_clear_banner and staff_notify (20261103040000_staff_panels.sql), which stay unchanged, limited to the accounts in
-- xtal_private.owner_accounts (20261104162356_owner_settings_pause.sql). Players see them as XTAL's (created_by 'owner',
-- never a username). Every action writes an operator_audit row with via = 'settings'.
-- owner_controls also returns the live banner, so Settings can show what players see.
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

do $$
declare
  v_pins jsonb := '{
    "public.owner_controls()": "2eecf057b4be1d1240a82a6e021af8fc",
    "xtal_private.live_banner()": "20201acfab0ebe4f3b85d73974f3ac82"}';
  k text; v_got text;
begin
  for k in select jsonb_object_keys(v_pins) loop
    select md5(prosrc) into v_got from pg_proc where oid = to_regprocedure(k);
    if v_got is distinct from v_pins->>k then raise exception 'owner_settings_broadcast preflight: % changed (md5 %)', k, v_got; end if;
  end loop;
  if to_regprocedure('xtal_private.owner_caller()') is null or to_regprocedure('xtal_private.staff_audit(text,text,jsonb)') is null then
    raise exception 'owner_settings_broadcast preflight: a function it calls is missing';
  end if;
end $$;

-- More than 20 owner actions from Settings in a minute is a stuck button or a script, not a person.
create function xtal_private.owner_rate_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select (select count(*) from xtal_private.operator_audit
           where occurred_at > now() - interval '1 minute' and detail ->> 'via' = 'settings') < 20
$$;
revoke all on function xtal_private.owner_rate_ok() from public, anon, authenticated, service_role;

create or replace function public.owner_controls() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not xtal_private.owner_caller() then return jsonb_build_object('owner', false); end if;
  return jsonb_build_object('owner', true, 'paused', xtal_private.cfg('TRADING_HALTED') <> 0,
    'banner', xtal_private.live_banner());
end $$;

create function public.owner_set_banner(p_message text, p_style text, p_hours integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_msg text := btrim(coalesce(p_message, ''));
begin
  if not xtal_private.owner_caller() then return jsonb_build_object('error', 'DENIED'); end if;
  if char_length(v_msg) not between 1 and 200 or v_msg ~ '[[:cntrl:]]' or p_style is null
     or p_style not in ('info', 'warning', 'success') or (p_hours is not null and p_hours not between 1 and 168) then
    return jsonb_build_object('error', 'INVALID');
  end if;
  if not xtal_private.owner_rate_ok() then return jsonb_build_object('error', 'RATE_LIMITED'); end if;
  update xtal_private.announcements set cleared_at = clock_timestamp() where cleared_at is null;
  insert into xtal_private.announcements (message, style, created_by, expires_at)
  values (v_msg, p_style, 'owner', case when p_hours is null then null else clock_timestamp() + make_interval(hours => p_hours) end);
  perform xtal_private.staff_audit('owner', 'banner_set',
    jsonb_build_object('message', v_msg, 'style', p_style, 'hours', p_hours, 'via', 'settings'));
  return jsonb_build_object('banner', xtal_private.live_banner());
end $$;
revoke all on function public.owner_set_banner(text, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.owner_set_banner(text, text, integer) to authenticated;

create function public.owner_clear_banner() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not xtal_private.owner_caller() then return jsonb_build_object('error', 'DENIED'); end if;
  if not xtal_private.owner_rate_ok() then return jsonb_build_object('error', 'RATE_LIMITED'); end if;
  update xtal_private.announcements set cleared_at = clock_timestamp() where cleared_at is null;
  perform xtal_private.staff_audit('owner', 'banner_clear', jsonb_build_object('via', 'settings'));
  return jsonb_build_object('banner', null);
end $$;
revoke all on function public.owner_clear_banner() from public, anon, authenticated, service_role;
grant execute on function public.owner_clear_banner() to authenticated;

-- A pop-up for everyone (p_recipient null) or for one player (by username, unsuspended).
create function public.owner_notify(p_title text, p_body text, p_recipient text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_user uuid; v_title text := btrim(coalesce(p_title, '')); v_body text := btrim(coalesce(p_body, ''));
  v_to text := nullif(lower(btrim(coalesce(p_recipient, ''))), '');
begin
  if not xtal_private.owner_caller() then return jsonb_build_object('error', 'DENIED'); end if;
  if char_length(v_title) not between 1 and 80 or char_length(v_body) not between 1 and 280
     or v_title ~ '[[:cntrl:]]' or v_body ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'INVALID');
  end if;
  if not xtal_private.owner_rate_ok() then return jsonb_build_object('error', 'RATE_LIMITED'); end if;
  if v_to is not null then
    select user_id into v_user from public.profiles where username = v_to and suspended_at is null;
    if v_user is null then return jsonb_build_object('error', 'NO_SUCH_PLAYER'); end if;
  end if;
  insert into xtal_private.notices (user_id, title, body) values (v_user, v_title, v_body);
  perform xtal_private.staff_audit('owner', 'notice_sent',
    jsonb_build_object('to', coalesce(v_to, 'everyone'), 'title', v_title, 'via', 'settings'));
  return jsonb_build_object('sent', true, 'to', coalesce(v_to, 'everyone'));
end $$;
revoke all on function public.owner_notify(text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.owner_notify(text, text, text) to authenticated;

notify pgrst, 'reload schema';
commit;
