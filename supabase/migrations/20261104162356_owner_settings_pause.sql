-- Owner pause from the owner's own Settings page (owner request, 4 Nov 2026: "pause it anytime, not in the admin panel,
-- in my settings, only for my account").
-- The admin panel's staff_trading is unchanged (owner role, fresh authenticator code). This adds a second path for that
-- one control, limited to the player accounts listed in xtal_private.owner_accounts. That table is filled by hand on
-- production (an id, never a username, never in the repository). Tradeoff the owner accepted: whoever holds that player
-- account's password can pause or resume XTAL; there is no authenticator code on this path.
-- Pause and resume both go through admin_set_trading_halted, so resume still refuses while the books don't balance.
-- Resume also moves the engine baseline to now, as the engine does itself when it is polled while halted: a pause is not
-- market time, so the first poll after it never applies a catch-up jump. Every use writes an operator_audit row.
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

do $$
begin
  if to_regprocedure('xtal_private.admin_set_trading_halted(boolean)') is null
     or to_regprocedure('xtal_private.staff_audit(text,text,jsonb)') is null
     or to_regprocedure('xtal_private.season_lock_key()') is null
     or to_regprocedure('xtal_private.engine_lock_key()') is null then
    raise exception 'owner_settings_pause preflight: a function it calls is missing';
  end if;
  if to_regclass('xtal_private.owner_accounts') is not null then
    raise exception 'owner_settings_pause preflight: owner_accounts already exists';
  end if;
end $$;

create table xtal_private.owner_accounts (
  user_id uuid primary key references public.profiles (user_id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table xtal_private.owner_accounts enable row level security;
revoke all on table xtal_private.owner_accounts from public, anon, authenticated, service_role;

-- True only for a listed, unsuspended owner account calling with a live Auth session of its own.
create function xtal_private.owner_caller() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_sid uuid;
begin
  if v_uid is null then return false; end if;
  begin v_sid := (auth.jwt() ->> 'session_id')::uuid;
  exception when invalid_text_representation then return false; end;
  if v_sid is null then return false; end if;
  return exists (select 1 from xtal_private.owner_accounts o where o.user_id = v_uid)
     and exists (select 1 from auth.sessions s where s.id = v_sid and s.user_id = v_uid
                  and (s.not_after is null or s.not_after > now()))
     and exists (select 1 from public.profiles p where p.user_id = v_uid and p.suspended_at is null);
end $$;
revoke all on function xtal_private.owner_caller() from public, anon, authenticated, service_role;

-- {owner: false} for everyone else: the response never says whether an owner account exists or who it is.
create function public.owner_controls() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not xtal_private.owner_caller() then return jsonb_build_object('owner', false); end if;
  return jsonb_build_object('owner', true, 'paused', xtal_private.cfg('TRADING_HALTED') <> 0);
end $$;
revoke all on function public.owner_controls() from public, anon, authenticated, service_role;
grant execute on function public.owner_controls() to authenticated;

create function public.owner_set_paused(p_paused boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_was boolean; v_result jsonb; v_step integer; v_cur bigint;
begin
  if not xtal_private.owner_caller() then return jsonb_build_object('error', 'DENIED'); end if;
  if p_paused is null then return jsonb_build_object('error', 'INVALID'); end if;
  if (select count(*) from xtal_private.operator_audit
       where occurred_at > now() - interval '1 minute' and action in ('trading_pause', 'trading_resume')) >= 10 then
    return jsonb_build_object('error', 'RATE_LIMITED');
  end if;
  -- Same order as the engine: season lock, then engine lock.
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  v_was := xtal_private.cfg('TRADING_HALTED') <> 0;
  if v_was and not p_paused then perform pg_advisory_xact_lock(xtal_private.engine_lock_key()); end if;
  v_result := xtal_private.admin_set_trading_halted(p_paused);
  if v_was and not p_paused and (v_result ->> 'ok')::boolean is true then
    select step_seconds into v_step from xtal_private.engine_config;
    v_cur := floor(extract(epoch from now()) / v_step)::bigint;
    update xtal_private.market_state set last_step_no = greatest(last_step_no, v_cur), last_step_at = now() where true;
  end if;
  perform xtal_private.staff_audit('owner', case when p_paused then 'trading_pause' else 'trading_resume' end,
    v_result || jsonb_build_object('via', 'settings', 'was_paused', v_was));
  return v_result || jsonb_build_object('paused', xtal_private.cfg('TRADING_HALTED') <> 0);
end $$;
revoke all on function public.owner_set_paused(boolean) from public, anon, authenticated, service_role;
grant execute on function public.owner_set_paused(boolean) to authenticated;

notify pgrst, 'reload schema';
commit;
