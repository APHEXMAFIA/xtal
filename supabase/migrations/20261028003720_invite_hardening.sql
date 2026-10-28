-- Invite hardening for the first launch.
--
-- The raw invite code no longer stays in auth.users.raw_user_meta_data (which Supabase copies
-- into every access token and session cookie). A BEFORE INSERT trigger moves it into a
-- transaction-local setting and strips it from the row; the existing AFTER INSERT trigger reads
-- it from there. The Auth server writes user metadata again right after the insert (same
-- transaction), so the same trigger also strips it on update. Both triggers run inside the
-- Auth server's user-creation transaction, so the atomicity described in
-- 20261027030220_join.sql is unchanged.

create function xtal_private.strip_invite_code() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform set_config('xtal.join_code', upper(coalesce(new.raw_user_meta_data ->> 'invite_code', '')), true);
  end if;
  new.raw_user_meta_data := coalesce(new.raw_user_meta_data, '{}'::jsonb) - 'invite_code';
  return new;
end $$;

create trigger xtal_strip_invite_code before insert or update of raw_user_meta_data on auth.users
  for each row execute function xtal_private.strip_invite_code();

create or replace function xtal_private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_username text := new.raw_user_meta_data ->> 'username';
  v_code text := coalesce(current_setting('xtal.join_code', true), '');
  v_season public.seasons%rowtype;
begin
  -- One code per inserted row: clear it so a later insert in the same transaction cannot reuse it.
  perform set_config('xtal.join_code', '', true);

  -- Same lock as trades: waits for an in-progress weekly reset to finish so the new
  -- player is granted exactly once, in whichever season is open after it.
  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());

  if not xtal_private.username_valid(v_username)
     or new.email is distinct from v_username || '@xtal.local'
     or v_code !~ '^[A-HJ-NP-Z2-9]{8}$' then
    raise exception 'JOIN_REJECTED' using errcode = 'XT403';
  end if;

  update public.invite_codes set used_by = new.id, used_at = now()
   where code = v_code and used_by is null;
  if not found then raise exception 'JOIN_REJECTED' using errcode = 'XT403'; end if;

  -- Unique violation on username also aborts the whole user creation.
  insert into public.profiles (user_id, username, display_name) values (new.id, v_username, v_username);

  select * into v_season from public.seasons where status = 'open' for share;
  if found then perform xtal_private.grant_wallet(new.id, v_season.id); end if;
  return new;
end $$;

revoke execute on all functions in schema xtal_private from public, anon, authenticated, service_role;

-- Codes already redeemed before this migration: drop the copy kept in user metadata.
update auth.users set raw_user_meta_data = raw_user_meta_data - 'invite_code'
 where raw_user_meta_data ? 'invite_code';
