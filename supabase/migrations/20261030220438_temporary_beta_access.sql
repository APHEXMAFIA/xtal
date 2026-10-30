-- Work in progress: this migration does not yet provide beta access or cleanup.
-- Do not apply it to the shared project until the complete flow is rehearsed.
create table xtal_private.beta_accounts (
  slot smallint primary key check (slot between 1 and 4),
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  token_digest text not null unique check (token_digest ~ '^[0-9a-f]{64}$'),
  user_id uuid unique,
  season_id bigint references public.seasons(id),
  scrubbed_at timestamptz,
  auth_deleted_at timestamptz,
  created_at timestamptz not null default now()
);
alter table xtal_private.beta_accounts enable row level security;
revoke all on xtal_private.beta_accounts from public, anon, authenticated, service_role;

-- The provisioner holds the service key and prepares exactly four named slots;
-- it never puts the temporary registration tokens in the database or logs.
create function public.server_prepare_beta_slot(p_slot smallint, p_username text, p_token_digest text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if clock_timestamp() >= timestamptz '2026-11-02 02:00:00+00' then
    raise exception 'BETA_CLOSED';
  end if;
  if p_slot not between 1 and 4 or not xtal_private.username_valid(p_username)
     or p_token_digest !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_BETA_SLOT'; end if;
  perform pg_advisory_xact_lock(820243776014);
  if exists (select 1 from xtal_private.beta_accounts where slot = p_slot
             and username = p_username and token_digest = p_token_digest) then return; end if;
  insert into xtal_private.beta_accounts(slot, username, token_digest)
  values (p_slot, p_username, p_token_digest);
end $$;

-- Financial records retain the pseudonymous profile after an Auth account is
-- removed. Preserve the former restrict behavior for all non-beta accounts.
alter table public.profiles drop constraint profiles_user_id_fkey;
create function xtal_private.profile_requires_auth_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from auth.users where id = new.user_id for key share;
  if not found then
    raise exception 'PROFILE_USER_MISSING' using errcode = '23503';
  end if;
  return new;
end $$;
revoke all on function xtal_private.profile_requires_auth_user() from public, anon, authenticated, service_role;
create constraint trigger profile_requires_auth_user after insert or update of user_id on public.profiles
  deferrable initially immediate for each row execute function xtal_private.profile_requires_auth_user();

create function xtal_private.auth_delete_restrict() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from public.profiles where user_id = old.id)
    and not exists(select 1 from xtal_private.beta_accounts where user_id = old.id
      and scrubbed_at is not null and clock_timestamp() >= timestamptz '2026-11-02 02:00:00+00') then
    raise exception 'PROFILE_USER_REFERENCED' using errcode = '23503';
  end if;
  return old;
end $$;
revoke all on function xtal_private.auth_delete_restrict() from public, anon, authenticated, service_role;
create trigger xtal_auth_delete_restrict before delete on auth.users
  for each row execute function xtal_private.auth_delete_restrict();

-- This is database-only scrubbing. A separate worker uses Auth's admin API to
-- delete each eligible account and retries failures; no JWT remains authorized.
create function xtal_private.scrub_expired_beta() returns integer
language plpgsql security definer set search_path = '' as $$
declare b record; n integer := 0;
begin
  if clock_timestamp() < timestamptz '2026-11-02 02:00:00+00' then return 0; end if;
  perform pg_advisory_xact_lock(820243776015);
  for b in select user_id, username from xtal_private.beta_accounts where user_id is not null and scrubbed_at is null for update loop
    perform xtal_private.admin_erase_player(b.username);
    -- Auth's API cannot decode PostgreSQL infinity timestamps; keep the ban
    -- finite so the supported deletion API can load and remove the account.
    update auth.users set banned_until = clock_timestamp() + interval '100 years' where id = b.user_id;
    update xtal_private.beta_accounts set scrubbed_at = clock_timestamp(),
      username = 'retired_' || slot::text,
      token_digest = encode(extensions.digest(extensions.gen_random_bytes(32), 'sha256'), 'hex')
      where user_id = b.user_id;
    n := n + 1;
  end loop;
  if exists(select 1 from cron.job where jobname = 'xtal-beta-scrub') then
    perform cron.unschedule('xtal-beta-scrub');
  end if;
  return n;
end $$;
revoke all on function xtal_private.scrub_expired_beta() from public, anon, authenticated, service_role;
select cron.schedule('xtal-beta-scrub', '* * * * *', 'select xtal_private.scrub_expired_beta()');

create function public.server_beta_cleanup_targets() returns table(user_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  if clock_timestamp() < timestamptz '2026-11-02 02:00:00+00' then return; end if;
  perform xtal_private.scrub_expired_beta();
  return query select b.user_id from xtal_private.beta_accounts b
    where b.user_id is not null and b.scrubbed_at is not null and b.auth_deleted_at is null;
end $$;
revoke all on function public.server_beta_cleanup_targets() from public, anon, authenticated, service_role;
grant execute on function public.server_beta_cleanup_targets() to service_role;

create function public.server_beta_cleanup_complete(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if clock_timestamp() < timestamptz '2026-11-02 02:00:00+00' then raise exception 'BETA_ACTIVE'; end if;
  if exists(select 1 from auth.users where id = p_user_id) then raise exception 'BETA_AUTH_NOT_DELETED'; end if;
  update xtal_private.beta_accounts set auth_deleted_at = clock_timestamp()
   where user_id = p_user_id and scrubbed_at is not null and auth_deleted_at is null;
end $$;
revoke all on function public.server_beta_cleanup_complete(uuid) from public, anon, authenticated, service_role;
grant execute on function public.server_beta_cleanup_complete(uuid) to service_role;

-- Beta identities may receive their beta wallet, but never a post-cutoff wallet.
do $$ declare d text; old text := $old$  if exists (select 1 from public.profiles where user_id = p_user_id and suspended_at is not null) then$old$;
begin
  select pg_get_functiondef('xtal_private.grant_wallet(uuid,bigint)'::regprocedure) into d;
  if position(old in d) = 0 then raise exception 'unexpected grant_wallet body'; end if;
  execute replace(d, old, $new$  if exists (select 1 from xtal_private.beta_accounts where user_id = p_user_id)
      and clock_timestamp() >= timestamptz '2026-11-02 02:00:00+00' then return false; end if;
  if exists (select 1 from public.profiles where user_id = p_user_id and suspended_at is not null) then$new$);
end $$;

-- Permit the inner trade only for a registered beta account before cutoff.
do $$ declare d text; old text := $old$  if now() < timestamptz '2026-11-02 15:00:00+00' then$old$;
begin
  select pg_get_functiondef('xtal_private.launch_inner_execute_trade(bigint,text,bigint,bigint)'::regprocedure) into d;
  if position(old in d) = 0 then raise exception 'unexpected launch trade guard'; end if;
  execute replace(d, old, $new$  if now() < timestamptz '2026-11-02 15:00:00+00' and not (
    clock_timestamp() < timestamptz '2026-11-02 02:00:00+00'
    and exists (select 1 from xtal_private.beta_accounts where user_id = v_uid)) then$new$);
end $$;

-- A beta transaction begun before cutoff must not commit a trade afterwards.
create function xtal_private.beta_trade_deadline() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.type in ('buy','sell') and exists (select 1 from xtal_private.beta_accounts where user_id = new.user_id)
     and clock_timestamp() >= timestamptz '2026-11-02 02:00:00+00' then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;
  return new;
end $$;
revoke all on function xtal_private.beta_trade_deadline() from public, anon, authenticated, service_role;
create constraint trigger beta_trade_deadline after insert on public.ledger
  deferrable initially deferred for each row execute function xtal_private.beta_trade_deadline();
revoke all on function public.server_prepare_beta_slot(smallint, text, text) from public, anon, authenticated, service_role;
grant execute on function public.server_prepare_beta_slot(smallint, text, text) to service_role;

create function public.server_beta_slot_created(p_slot smallint, p_username text, p_token_digest text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from xtal_private.beta_accounts b where b.slot=p_slot and b.username=p_username
    and b.token_digest=p_token_digest and b.user_id is not null)
$$;
revoke all on function public.server_beta_slot_created(smallint, text, text) from public, anon, authenticated, service_role;
grant execute on function public.server_beta_slot_created(smallint, text, text) to service_role;

-- A short-lived 256-bit operator token permits one resumable bootstrap without
-- exposing the service key. The digest is inserted separately by the operator.
create table xtal_private.beta_bootstrap (
  singleton boolean primary key default true check (singleton),
  token_digest text not null check (token_digest ~ '^[0-9a-f]{64}$'),
  completed_at timestamptz
);
alter table xtal_private.beta_bootstrap enable row level security;
revoke all on xtal_private.beta_bootstrap from public, anon, authenticated, service_role;
create function public.server_beta_bootstrap_allowed(p_digest text) returns boolean
language sql volatile security definer set search_path = '' as $$
  select clock_timestamp() < timestamptz '2026-11-02 02:00:00+00'
    and exists(select 1 from xtal_private.beta_bootstrap b where b.token_digest=p_digest)
$$;
revoke all on function public.server_beta_bootstrap_allowed(text) from public, anon, authenticated, service_role;
grant execute on function public.server_beta_bootstrap_allowed(text) to service_role;
create function public.server_beta_bootstrap_completed(p_digest text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from xtal_private.beta_bootstrap b where b.token_digest=p_digest and b.completed_at is not null)
$$;
revoke all on function public.server_beta_bootstrap_completed(text) from public, anon, authenticated, service_role;
grant execute on function public.server_beta_bootstrap_completed(text) to service_role;
create function public.server_beta_bootstrap_finish(p_digest text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if clock_timestamp() >= timestamptz '2026-11-02 02:00:00+00' then return false; end if;
  if exists(select 1 from xtal_private.beta_bootstrap where token_digest=p_digest and completed_at is not null) then return true; end if;
  if (select count(*) from xtal_private.beta_accounts where user_id is not null) <> 4 then return false; end if;
  update xtal_private.beta_bootstrap set completed_at=clock_timestamp()
    where token_digest=p_digest and completed_at is null;
  return found;
end $$;
revoke all on function public.server_beta_bootstrap_finish(text) from public, anon, authenticated, service_role;
grant execute on function public.server_beta_bootstrap_finish(text) to service_role;

create or replace function xtal_private.enroll_launch_player(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from xtal_private.beta_accounts b where b.user_id = p_user_id) then return; end if;
  perform pg_advisory_xact_lock(820243776011);
  insert into xtal_private.launch_queue(user_id) values(p_user_id) on conflict(user_id) do nothing;
end $$;

create or replace function xtal_private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_username text := new.raw_user_meta_data ->> 'username';
  v_code text := coalesce(current_setting('xtal.join_code', true), '');
  v_season public.seasons%rowtype;
  v_slot smallint;
begin
  perform set_config('xtal.join_code', '', true);
  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());
  if not xtal_private.username_valid(v_username) or new.email is distinct from v_username || '@xtal.local' then
    raise exception 'JOIN_REJECTED' using errcode = 'XT403';
  end if;
  if length(v_code) = 64 and v_code ~ '^[0-9A-F]{64}$' then
    if clock_timestamp() >= timestamptz '2026-11-02 02:00:00+00' then raise exception 'JOIN_REJECTED' using errcode = 'XT403'; end if;
    update xtal_private.beta_accounts set user_id = new.id
     where username = v_username and user_id is null
       and token_digest = encode(extensions.digest(v_code, 'sha256'), 'hex')
     returning slot into v_slot;
    if not found then raise exception 'JOIN_REJECTED' using errcode = 'XT403'; end if;
  else
    if v_code !~ '^[A-HJ-NP-Z2-9]{8}$' then raise exception 'JOIN_REJECTED' using errcode = 'XT403'; end if;
    update public.invite_codes set used_by = new.id, used_at = now()
     where code = v_code and used_by is null and revoked_at is null and (expires_at is null or expires_at > now());
    if not found then raise exception 'JOIN_REJECTED' using errcode = 'XT403'; end if;
  end if;
  insert into public.profiles (user_id, username, display_name) values (new.id, v_username, v_username);
  select * into v_season from public.seasons where status = 'open' for share;
  if v_slot is not null then
    if not found or v_season.ends_at <> timestamptz '2026-11-02 02:00:00+00' then
      raise exception 'BETA_SEASON_UNAVAILABLE';
    end if;
    update xtal_private.beta_accounts set season_id = v_season.id where slot = v_slot;
  end if;
  if found then perform xtal_private.grant_wallet(new.id, v_season.id); end if;
  return new;
end $$;

-- Old beta-season history stays private after the public opening.
create function xtal_private.beta_history_visible(p_season_id bigint) returns boolean
language sql volatile security definer set search_path = '' as $$
  select p_season_id is null or not exists(select 1 from xtal_private.beta_accounts b where b.season_id = p_season_id)
    or (clock_timestamp() < timestamptz '2026-11-02 02:00:00+00'
      and exists(select 1 from xtal_private.beta_accounts b where b.user_id = auth.uid()))
$$;
revoke all on function xtal_private.beta_history_visible(bigint) from public, anon, authenticated, service_role;
create function public.beta_history_visible(p_season_id bigint) returns boolean
language sql volatile security definer set search_path = '' as $$
  select public.market_access_allowed() and xtal_private.beta_history_visible(p_season_id)
$$;
revoke all on function public.beta_history_visible(bigint) from public, anon, authenticated, service_role;
grant execute on function public.beta_history_visible(bigint) to authenticated;
create policy beta_history on public.seasons as restrictive for select to authenticated using ((select public.beta_history_visible(id)));
create policy beta_history on public.tickers as restrictive for select to authenticated using ((select public.beta_history_visible(season_id)));
create policy beta_history on public.leaderboard_history as restrictive for select to authenticated using ((select public.beta_history_visible(season_id)));

create or replace function public.get_seasons()
returns table(id text, starts_at timestamptz, ends_at timestamptz, status text)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  return query select s.id, s.starts_at, s.ends_at, s.status from xtal_private.launch_inner_get_seasons() s
    where xtal_private.beta_history_visible(s.id::bigint);
end $$;

create or replace function public.get_leaderboard(p_season_id bigint default null, p_sort text default 'return')
returns table(rank bigint, username text, pct_return_bps text, trades text, is_you boolean)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.market_access_allowed() or not xtal_private.beta_history_visible(p_season_id) then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  return query select * from xtal_private.launch_inner_get_leaderboard(p_season_id, p_sort);
end $$;

create or replace function public.get_candles(p_season_id bigint, p_ticker_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.market_access_allowed() or not xtal_private.beta_history_visible(p_season_id)
    or exists(select 1 from public.tickers t where t.id=p_ticker_id and not xtal_private.beta_history_visible(t.season_id)) then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;
  return xtal_private.launch_inner_get_candles(p_season_id, p_ticker_id);
end $$;

create or replace function public.get_ticks(p_ticker_id bigint, p_after bigint default 0, p_limit integer default 1000) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.market_access_allowed() or exists(select 1 from public.tickers t where t.id=p_ticker_id and not xtal_private.beta_history_visible(t.season_id)) then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;
  return xtal_private.launch_inner_get_ticks(p_ticker_id, p_after, p_limit);
end $$;

create or replace function public.get_chart(p_ticker_id bigint, p_minutes integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.market_access_allowed() or exists(select 1 from public.tickers t where t.id=p_ticker_id and not xtal_private.beta_history_visible(t.season_id)) then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;
  return xtal_private.launch_inner_get_chart(p_ticker_id, p_minutes);
end $$;

create or replace function public.get_my_trades(p_season_id bigint default null, p_limit integer default 50)
returns table(receipt_id text, ticker_id text, side text, gross_cash text, fee text, net_cash text, coins text, executed_at timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.market_access_allowed() or not xtal_private.beta_history_visible(p_season_id) then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  return query select * from xtal_private.launch_inner_get_my_trades(p_season_id, p_limit);
end $$;

create or replace function public.get_profile() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb; filtered jsonb;
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  result := xtal_private.launch_inner_get_profile();
  select coalesce(jsonb_agg(value), '[]'::jsonb) into filtered
    from jsonb_array_elements(coalesce(result->'history', '[]'::jsonb))
   where xtal_private.beta_history_visible((value->>'season_id')::bigint);
  return jsonb_set(result, '{history}', filtered);
end $$;

-- Market access always checks a live session and server-controlled identities.
create or replace function public.market_access_allowed() returns boolean
language sql volatile security definer set search_path = '' as $$
  select auth.uid() is not null
    and exists(select 1 from auth.sessions s where s.id::text = (auth.jwt()->>'session_id') and s.user_id = auth.uid())
    and (
      (clock_timestamp() < timestamptz '2026-11-02 02:00:00+00'
       and exists(select 1 from xtal_private.beta_accounts b where b.user_id = auth.uid()))
      or
      (clock_timestamp() >= timestamptz '2026-11-02 15:00:00+00'
       and not exists(select 1 from xtal_private.beta_accounts b where b.user_id = auth.uid())
       and xtal_private.launch_season_ready()
       and exists(select 1 from xtal_private.launch_queue q where q.user_id = auth.uid() and q.admitted_at is not null))
    )
$$;

create or replace function public.launch_queue_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_no bigint; v_admitted timestamptz; v_position bigint; v_ahead bigint;
begin
  if v_uid is null or not exists (select 1 from auth.sessions s where s.id::text = (auth.jwt()->>'session_id') and s.user_id = v_uid) then
    perform xtal_private.raise_code('NOT_AUTHENTICATED');
  end if;
  if not exists (select 1 from public.profiles where user_id = v_uid) then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;
  if exists(select 1 from xtal_private.beta_accounts where user_id = v_uid) then
    return jsonb_build_object('beta', true, 'admitted', public.market_access_allowed(),
      'server_time', clock_timestamp(), 'launch_at', timestamptz '2026-11-02 15:00:00+00');
  end if;
  perform xtal_private.enroll_launch_player(v_uid);
  select queue_no, admitted_at into v_no, v_admitted from xtal_private.launch_queue where user_id = v_uid;
  select count(*) into v_position from xtal_private.launch_queue where queue_no <= v_no;
  select count(*) into v_ahead from xtal_private.launch_queue where queue_no < v_no and admitted_at is null;
  return jsonb_build_object('position', v_position, 'ahead', v_ahead,
    'admitted', v_admitted is not null and public.market_access_allowed(),
    'server_time', clock_timestamp(), 'launch_at', timestamptz '2026-11-02 15:00:00+00');
end $$;
