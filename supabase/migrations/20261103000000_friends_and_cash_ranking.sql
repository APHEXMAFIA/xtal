-- Friends, blocking and the available-cash leaderboard. Owner decisions (2 Nov 2026, recorded in
-- docs/handoffs/SETTINGS_SOCIAL_FRONTEND.md):
--   * another player's profile shows username, current-season rank and season return only;
--   * friends are made by exact username and mutual acceptance;
--   * blocking stops new requests and hides the player from the blocker's friends list. An existing
--     friendship is kept (it reappears on unblock); pending requests between the two are withdrawn;
--   * the leaderboard may rank by available cash (wallet cash). Nothing else financial is shared.
-- All tables are private (RLS on, no grants). Players reach them only through get_friends, find_player,
-- friend_action and get_cash_leaderboard, which take the actor from the session, never from the caller.
-- Contract: docs/SOCIAL_BACKEND.md.

create table xtal_private.player_refs (
  user_id uuid primary key references public.profiles (user_id) on delete cascade,
  ref uuid not null unique default gen_random_uuid()
);

create table xtal_private.friend_requests (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references public.profiles (user_id) on delete cascade,
  to_user uuid not null references public.profiles (user_id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (from_user, to_user),
  check (from_user <> to_user)
);
create index friend_requests_to on xtal_private.friend_requests (to_user);

create table xtal_private.friendships (
  user_lo uuid not null references public.profiles (user_id) on delete cascade,
  user_hi uuid not null references public.profiles (user_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_lo, user_hi),
  check (user_lo < user_hi)
);
create index friendships_hi on xtal_private.friendships (user_hi);

create table xtal_private.player_blocks (
  blocker uuid not null references public.profiles (user_id) on delete cascade,
  blocked uuid not null references public.profiles (user_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
create index player_blocks_blocked on xtal_private.player_blocks (blocked);

-- Rate-limit log and replay keys. Rows older than a day are pruned by the functions that write them.
create table xtal_private.social_attempts (
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  kind text not null,
  at timestamptz not null default now()
);
create index social_attempts_user on xtal_private.social_attempts (user_id, kind, at);

create table xtal_private.social_actions (
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  key uuid not null,
  fingerprint text not null,
  at timestamptz not null default now(),
  primary key (user_id, key)
);

do $$
declare t text;
begin
  foreach t in array array['player_refs', 'friend_requests', 'friendships', 'player_blocks', 'social_attempts', 'social_actions'] loop
    execute format('alter table xtal_private.%I enable row level security', t);
    execute format('revoke all on xtal_private.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- A player others can see and interact with: registered, not suspended or erased, not a beta account.
create function xtal_private.social_available(p_user uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.user_id = p_user and p.suspended_at is null)
     and not exists (select 1 from xtal_private.beta_accounts b where b.user_id = p_user)
$$;

-- The signed-in player behind this request: a live session, a profile, not suspended, not beta.
create function xtal_private.social_actor() returns uuid
language plpgsql stable set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null
     or not exists (select 1 from auth.sessions s where s.id::text = (auth.jwt()->>'session_id') and s.user_id = v_uid) then
    perform xtal_private.raise_code('NOT_AUTHENTICATED');
  end if;
  if not exists (select 1 from public.profiles where user_id = v_uid) then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;
  if exists (select 1 from public.profiles where user_id = v_uid and suspended_at is not null) then
    perform xtal_private.raise_code('ACCOUNT_SUSPENDED');
  end if;
  if exists (select 1 from xtal_private.beta_accounts where user_id = v_uid) then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;
  return v_uid;
end $$;

-- Opaque, stable identifier for a player in social responses (never the account id).
create function xtal_private.social_ref(p_user uuid) returns uuid
language plpgsql set search_path = '' as $$
declare v_ref uuid;
begin
  insert into xtal_private.player_refs (user_id) values (p_user) on conflict (user_id) do nothing;
  select ref into v_ref from xtal_private.player_refs where user_id = p_user;
  return v_ref;
end $$;

-- Sliding-window rate limit; records this attempt.
create function xtal_private.social_limit(p_user uuid, p_kind text, p_max integer, p_window interval) returns void
language plpgsql set search_path = '' as $$
begin
  delete from xtal_private.social_attempts where user_id = p_user and at < now() - interval '1 day';
  if (select count(*) from xtal_private.social_attempts
       where user_id = p_user and kind = p_kind and at > now() - p_window) >= p_max then
    perform xtal_private.raise_code('RATE_LIMITED');
  end if;
  insert into xtal_private.social_attempts (user_id, kind) values (p_user, p_kind);
end $$;

-- Keep the current season's return ranking at most a minute old (same rule as get_leaderboard).
create function xtal_private.social_fresh_ranks() returns bigint
language plpgsql set search_path = '' as $$
declare v_season bigint;
begin
  select id into v_season from public.seasons where status = 'open';
  if v_season is not null
     and coalesce((select max(refreshed_at) from xtal_private.leaderboard_cache where season_id = v_season),
                  '-infinity'::timestamptz) < now() - interval '60 seconds'
     and pg_try_advisory_xact_lock(xtal_private.leaderboard_lock_key()) then
    perform xtal_private.refresh_leaderboard();
  end if;
  return v_season;
end $$;

-- The approved projection of another player. Nothing else about a player leaves these functions.
create function xtal_private.social_player(p_user uuid, p_season bigint) returns jsonb
language sql set search_path = '' as $$
  select jsonb_build_object('id', xtal_private.social_ref(p.user_id)::text, 'username', p.username,
                            'rank', lc.rank::text, 'returnBps', lc.pct_return_bps::text)
    from public.profiles p
    left join xtal_private.leaderboard_cache lc on lc.user_id = p.user_id and lc.season_id = p_season
   where p.user_id = p_user
$$;

create function xtal_private.social_overview(p_actor uuid) returns jsonb
language plpgsql set search_path = '' as $$
declare v_season bigint := xtal_private.social_fresh_ranks();
begin
  return jsonb_build_object(
    'friends', coalesce((
      select jsonb_agg(xtal_private.social_player(f.other, v_season) order by p.username)
        from (select case when user_lo = p_actor then user_hi else user_lo end as other
                from xtal_private.friendships where p_actor in (user_lo, user_hi)) f
        join public.profiles p on p.user_id = f.other
       where xtal_private.social_available(f.other)
         and not exists (select 1 from xtal_private.player_blocks b where b.blocker = p_actor and b.blocked = f.other)), '[]'),
    'incoming', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id::text, 'player', xtal_private.social_player(r.from_user, v_season))
                       order by r.created_at desc)
        from xtal_private.friend_requests r
       where r.to_user = p_actor and r.created_at > now() - interval '30 days'
         and xtal_private.social_available(r.from_user)
         and not exists (select 1 from xtal_private.player_blocks b where b.blocker = p_actor and b.blocked = r.from_user)), '[]'),
    'outgoing', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id::text, 'player', xtal_private.social_player(r.to_user, v_season))
                       order by r.created_at desc)
        from xtal_private.friend_requests r
       where r.from_user = p_actor and r.created_at > now() - interval '30 days'
         and xtal_private.social_available(r.to_user)), '[]'),
    'blocked', coalesce((
      select jsonb_agg(xtal_private.social_player(b.blocked, v_season) order by p.username)
        from xtal_private.player_blocks b join public.profiles p on p.user_id = b.blocked
       where b.blocker = p_actor and xtal_private.social_available(b.blocked)), '[]'));
end $$;

create function public.get_friends() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return xtal_private.social_overview(xtal_private.social_actor());
end $$;

-- Exact username lookup. A missing, unavailable, own or blocking-you player all return null, so a lookup
-- never tells one case from another. 30 lookups per 10 minutes, counted whether or not they match.
create function public.find_player(p_username text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := xtal_private.social_actor();
  v_target uuid;
  v_req uuid;
  v_season bigint;
  v_rel text := 'none';
begin
  perform xtal_private.social_limit(v_actor, 'find', 30, interval '10 minutes');
  if p_username is null or p_username !~ '^[a-z0-9_]{3,20}$' then return null; end if;
  select user_id into v_target from public.profiles where username = p_username;
  if v_target is null or v_target = v_actor or not xtal_private.social_available(v_target)
     or exists (select 1 from xtal_private.player_blocks where blocker = v_target and blocked = v_actor) then
    return null;
  end if;
  v_season := xtal_private.social_fresh_ranks();
  if exists (select 1 from xtal_private.player_blocks where blocker = v_actor and blocked = v_target) then
    v_rel := 'blocked';
  elsif exists (select 1 from xtal_private.friendships
                 where user_lo = least(v_actor, v_target) and user_hi = greatest(v_actor, v_target)) then
    v_rel := 'friend';
  else
    select id into v_req from xtal_private.friend_requests
     where from_user = v_target and to_user = v_actor and created_at > now() - interval '30 days';
    if v_req is not null then
      v_rel := 'incoming';
    else
      select id into v_req from xtal_private.friend_requests
       where from_user = v_actor and to_user = v_target and created_at > now() - interval '30 days';
      if v_req is not null then v_rel := 'outgoing'; end if;
    end if;
  end if;
  return jsonb_build_object('player', xtal_private.social_player(v_target, v_season), 'relationship', v_rel)
         || case when v_req is null then '{}'::jsonb else jsonb_build_object('requestId', v_req::text) end;
end $$;

-- One command. The actor comes from the session; the target is an opaque id from an earlier response.
-- Stale commands (a request already accepted, canceled, declined or expired) change nothing and return
-- the current overview; the caller reads the outcome from it. A repeated idempotency key with the same
-- command replays (returns the overview without acting again); with a different command it is refused.
create function public.friend_action(p_kind text, p_target text, p_request_id text, p_key uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := xtal_private.social_actor();
  v_target uuid;
  v_req uuid;
  v_print text;
  v_prev text;
  c_max_friends constant integer := 100;
  c_max_pending constant integer := 100;
  c_max_blocks constant integer := 100;
  c_ttl constant interval := interval '30 days';
begin
  if p_kind is null or p_kind not in ('request', 'accept', 'decline', 'cancel', 'remove', 'block', 'unblock') then
    perform xtal_private.raise_code('INVALID_REQUEST');
  end if;
  if p_key is null then perform xtal_private.raise_code('INVALID_REQUEST_ID'); end if;
  if p_target is null or p_target !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or (p_request_id is not null and p_request_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
    perform xtal_private.raise_code('INVALID_REQUEST');
  end if;
  v_req := p_request_id::uuid;

  -- One command per player at a time; replay check under that lock.
  perform pg_advisory_xact_lock(hashtextextended('xtal-social:' || v_actor::text, 0));
  v_print := p_kind || ':' || lower(p_target) || ':' || coalesce(v_req::text, '');
  delete from xtal_private.social_actions where user_id = v_actor and at < now() - interval '1 day';
  select fingerprint into v_prev from xtal_private.social_actions where user_id = v_actor and key = p_key;
  if v_prev is not null then
    if v_prev <> v_print then perform xtal_private.raise_code('REQUEST_ID_REUSED'); end if;
    return xtal_private.social_overview(v_actor);
  end if;

  perform xtal_private.social_limit(v_actor, 'act', 60, interval '10 minutes');
  if p_kind = 'request' then perform xtal_private.social_limit(v_actor, 'request', 20, interval '1 hour'); end if;

  select user_id into v_target from xtal_private.player_refs where ref = p_target::uuid;
  if v_target is null then perform xtal_private.raise_code('PLAYER_UNAVAILABLE'); end if;
  if v_target = v_actor then perform xtal_private.raise_code('INVALID_REQUEST'); end if;
  -- Both players' commands on this pair run one at a time (crossed requests, accept vs cancel).
  perform pg_advisory_xact_lock(hashtextextended('xtal-social-pair:' || least(v_actor, v_target)::text
                                                 || greatest(v_actor, v_target)::text, 0));

  if p_kind in ('request', 'accept') then
    if not xtal_private.social_available(v_target)
       or exists (select 1 from xtal_private.player_blocks where blocker = v_target and blocked = v_actor) then
      perform xtal_private.raise_code('PLAYER_UNAVAILABLE');
    end if;
    if exists (select 1 from xtal_private.player_blocks where blocker = v_actor and blocked = v_target) then
      perform xtal_private.raise_code('UNBLOCK_FIRST');
    end if;
  end if;

  if p_kind = 'request' then
    if not exists (select 1 from xtal_private.friendships
                    where user_lo = least(v_actor, v_target) and user_hi = greatest(v_actor, v_target)) then
      if exists (select 1 from xtal_private.friend_requests
                  where from_user = v_target and to_user = v_actor and created_at > now() - c_ttl) then
        -- Crossed requests: both want it, so this is an acceptance.
        if (select count(*) from xtal_private.friendships where v_actor in (user_lo, user_hi)) >= c_max_friends
           or (select count(*) from xtal_private.friendships where v_target in (user_lo, user_hi)) >= c_max_friends then
          perform xtal_private.raise_code('LIMIT_REACHED');
        end if;
        insert into xtal_private.friendships (user_lo, user_hi)
          values (least(v_actor, v_target), greatest(v_actor, v_target)) on conflict do nothing;
        delete from xtal_private.friend_requests
         where (from_user = v_actor and to_user = v_target) or (from_user = v_target and to_user = v_actor);
      elsif not exists (select 1 from xtal_private.friend_requests
                         where from_user = v_actor and to_user = v_target and created_at > now() - c_ttl) then
        if (select count(*) from xtal_private.friend_requests where from_user = v_actor and created_at > now() - c_ttl) >= c_max_pending then
          perform xtal_private.raise_code('LIMIT_REACHED');
        end if;
        -- A full inbox is not disclosed as such.
        if (select count(*) from xtal_private.friend_requests where to_user = v_target and created_at > now() - c_ttl) >= c_max_pending then
          perform xtal_private.raise_code('PLAYER_UNAVAILABLE');
        end if;
        -- An expired request is replaced by a new one (new id).
        delete from xtal_private.friend_requests where from_user = v_actor and to_user = v_target;
        insert into xtal_private.friend_requests (from_user, to_user) values (v_actor, v_target);
      end if;
    end if;

  elsif p_kind = 'accept' then
    if exists (select 1 from xtal_private.friend_requests
                where id = v_req and from_user = v_target and to_user = v_actor and created_at > now() - c_ttl) then
      if (select count(*) from xtal_private.friendships where v_actor in (user_lo, user_hi)) >= c_max_friends
         or (select count(*) from xtal_private.friendships where v_target in (user_lo, user_hi)) >= c_max_friends then
        perform xtal_private.raise_code('LIMIT_REACHED');
      end if;
      insert into xtal_private.friendships (user_lo, user_hi)
        values (least(v_actor, v_target), greatest(v_actor, v_target)) on conflict do nothing;
      delete from xtal_private.friend_requests
       where (from_user = v_actor and to_user = v_target) or (from_user = v_target and to_user = v_actor);
    end if;

  elsif p_kind = 'decline' then
    delete from xtal_private.friend_requests where id = v_req and from_user = v_target and to_user = v_actor;

  elsif p_kind = 'cancel' then
    delete from xtal_private.friend_requests where id = v_req and from_user = v_actor and to_user = v_target;

  elsif p_kind = 'remove' then
    delete from xtal_private.friendships where user_lo = least(v_actor, v_target) and user_hi = greatest(v_actor, v_target);

  elsif p_kind = 'block' then
    if not exists (select 1 from xtal_private.player_blocks where blocker = v_actor and blocked = v_target) then
      if (select count(*) from xtal_private.player_blocks where blocker = v_actor) >= c_max_blocks then
        perform xtal_private.raise_code('LIMIT_REACHED');
      end if;
      insert into xtal_private.player_blocks (blocker, blocked) values (v_actor, v_target);
    end if;
    delete from xtal_private.friend_requests
     where (from_user = v_actor and to_user = v_target) or (from_user = v_target and to_user = v_actor);

  else -- unblock
    delete from xtal_private.player_blocks where blocker = v_actor and blocked = v_target;
  end if;

  insert into xtal_private.social_actions (user_id, key, fingerprint) values (v_actor, p_key, v_print);
  return xtal_private.social_overview(v_actor);
end $$;

-- Current-season ranking by available cash (wallet cash, hundredths of an XT). Same gate as get_leaderboard.
-- Suspended and beta accounts are left out. Ties share a rank; the top 100 rows are returned.
create function public.get_cash_leaderboard()
returns table (season_id text, rank bigint, username text, cash_atoms text, is_you boolean)
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_season bigint;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  select id into v_season from public.seasons where status = 'open';
  if v_season is null then return; end if;
  return query
    with ranked as (
      select w.user_id, p.username, w.cash, rank() over (order by w.cash desc) as r
        from public.wallets w join public.profiles p on p.user_id = w.user_id
       where w.season_id = v_season and p.suspended_at is null
         and not exists (select 1 from xtal_private.beta_accounts b where b.user_id = w.user_id))
    select v_season::text, x.r, x.username, x.cash::text, x.user_id = v_uid
      from ranked x order by x.r, x.username limit 100;
end $$;

-- Erasure (admin_erase_player renames the profile; usernames cannot otherwise change) removes the
-- player's social data in both directions. Suspension alone keeps it, hidden, so it can be lifted.
create function xtal_private.social_forget() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from xtal_private.friend_requests where from_user = new.user_id or to_user = new.user_id;
  delete from xtal_private.friendships where new.user_id in (user_lo, user_hi);
  delete from xtal_private.player_blocks where new.user_id in (blocker, blocked);
  delete from xtal_private.player_refs where user_id = new.user_id;
  delete from xtal_private.social_attempts where user_id = new.user_id;
  delete from xtal_private.social_actions where user_id = new.user_id;
  return null;
end $$;
create trigger profiles_social_forget after update of username on public.profiles
  for each row when (old.username is distinct from new.username) execute function xtal_private.social_forget();

do $$
declare f text;
begin
  foreach f in array array[
    'xtal_private.social_available(uuid)', 'xtal_private.social_actor()', 'xtal_private.social_ref(uuid)',
    'xtal_private.social_limit(uuid, text, integer, interval)', 'xtal_private.social_fresh_ranks()',
    'xtal_private.social_player(uuid, bigint)', 'xtal_private.social_overview(uuid)', 'xtal_private.social_forget()',
    'public.get_friends()', 'public.find_player(text)', 'public.friend_action(text, text, text, uuid)',
    'public.get_cash_leaderboard()'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  grant execute on function public.get_friends(), public.find_player(text),
    public.friend_action(text, text, text, uuid), public.get_cash_leaderboard() to authenticated;
end $$;
