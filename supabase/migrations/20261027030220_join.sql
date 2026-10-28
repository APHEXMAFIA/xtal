-- Invitation-only accounts.
--
-- Atomicity: Supabase Auth inserts into auth.users inside a database transaction; an
-- AFTER INSERT trigger on auth.users runs in that same transaction, and if it raises,
-- the user row is not created ("Database error saving new user"). This trigger
-- consumes the invite, creates the profile, the current-season wallet and the grant,
-- so user creation and invite redemption commit or roll back together.
--
-- The server join route calls auth.admin.createUser with
--   email = <username>@xtal.local, email_confirm = true,
--   user_metadata = { username, invite_code }.
-- Public sign-up is disabled in Auth settings; the trigger also rejects any insert
-- lacking a valid unused code, so direct sign-up cannot bypass invitations.

-- Normalize for the backstop filter: lowercase, common digit substitutions, strip non-letters.
create function xtal_private.normalize_name(p text) returns text
language sql immutable strict set search_path = '' as $$
  select regexp_replace(translate(lower(p), '013457@$', 'oieastas'), '[^a-z0-9]', '', 'g')
$$;

-- Backstop only: a pass does not mean a name is acceptable. Manual review still applies.
create function xtal_private.name_passes_filter(p text) returns boolean
language sql stable strict set search_path = '' as $$
  select not exists (
    select 1 from xtal_private.name_filter_terms f
     where (f.reserved_exact and xtal_private.normalize_name(p) = f.term)
        or (not f.reserved_exact and position(f.term in xtal_private.normalize_name(p)) > 0))
$$;

create function xtal_private.username_valid(p text) returns boolean
language sql stable set search_path = '' as $$
  select p is not null and p ~ '^[a-z0-9_]{3,20}$' and xtal_private.name_passes_filter(p)
$$;

-- Creates the season wallet and START_BALANCE grant if missing (idempotent per season).
create function xtal_private.grant_wallet(p_user_id uuid, p_season_id bigint) returns boolean
language plpgsql set search_path = '' as $$
declare v_start bigint := xtal_private.cfg('START_BALANCE'); v_rows integer;
begin
  insert into public.wallets (user_id, season_id, cash, start_cash)
    values (p_user_id, p_season_id, v_start, v_start)
    on conflict (user_id, season_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return false; end if;
  insert into public.ledger (season_id, user_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta)
    values (p_season_id, p_user_id, 'grant', v_start, 0, 0, 0, 0);
  return true;
end $$;

create function xtal_private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_username text := new.raw_user_meta_data ->> 'username';
  v_code text := upper(coalesce(new.raw_user_meta_data ->> 'invite_code', ''));
  v_season public.seasons%rowtype;
begin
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

create trigger xtal_on_auth_user_created after insert on auth.users
  for each row execute function xtal_private.on_auth_user_created();

-- Server-only pre-check and rate limiting. Called by the join route with an HMAC of the
-- client IP before any Auth call. Returns true if the attempt may proceed.
-- Records the attempt either way. Does NOT reveal whether the code is valid.
create function public.server_join_attempt(p_ip_hash text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_count bigint;
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then return false; end if;
  -- Serialize per IP so concurrent requests cannot all pass the count check.
  perform pg_advisory_xact_lock(hashtextextended('join:' || p_ip_hash, 0));
  delete from xtal_private.join_attempts
   where attempted_at < now() - interval '1 day';
  select count(*) into v_count from xtal_private.join_attempts
   where ip_hash = p_ip_hash
     and attempted_at > now() - make_interval(secs => xtal_private.cfg('JOIN_RATE_WINDOW_SECONDS'));
  insert into xtal_private.join_attempts (ip_hash) values (p_ip_hash);
  return v_count < xtal_private.cfg('JOIN_RATE_LIMIT');
end $$;
