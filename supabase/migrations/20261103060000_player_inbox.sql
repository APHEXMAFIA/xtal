-- Player inbox (owner request, 2 Nov 2026): a bell with an unread count and an inbox page. Nothing pops up.
--
-- What lands in the inbox (decided by the owner): friend requests and acceptances, season results, and a receipt for
-- each of the player's own trades. Staff pop-ups are separate and unchanged.
--
-- Trades add nothing to the trade path: receipts are read from public.ledger when the inbox is opened. Friend and
-- season events are recorded by small triggers into xtal_private.inbox_events. Read state is one "read through" time
-- per player. The unread count rides on player_notices(), which the app already checks once a minute.
-- The inbox covers the last 30 days. Only the player's own items are returned; other players appear by username.

create table xtal_private.inbox_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  kind text not null check (kind in ('friend_request', 'friend_accepted', 'season_result')),
  actor uuid references public.profiles (user_id) on delete cascade,
  season_id bigint references public.seasons (id),
  created_at timestamptz not null default clock_timestamp(),
  check ((kind = 'season_result') = (season_id is not null and actor is null))
);
create index inbox_events_recent on xtal_private.inbox_events (user_id, created_at desc);

create table xtal_private.inbox_state (
  user_id uuid primary key references public.profiles (user_id) on delete cascade,
  read_through timestamptz not null
);

do $$
declare t text;
begin
  foreach t in array array['inbox_events', 'inbox_state'] loop
    execute format('alter table xtal_private.%I enable row level security', t);
    execute format('revoke all on xtal_private.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

-- Existing players start with everything before today read, so the bell doesn't open at 99.
insert into xtal_private.inbox_state (user_id, read_through) select user_id, clock_timestamp() from public.profiles;

-- ---------------------------------------------------------------------------------------------------------------
-- Events. Each trigger only inserts or deletes inbox rows, so it cannot block the action that fired it.
-- ---------------------------------------------------------------------------------------------------------------
-- A friend request: one event per sender and recipient a day, so cancel-and-resend can't flood an inbox.
create function xtal_private.inbox_friend_request() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from xtal_private.inbox_events
                  where user_id = new.to_user and actor = new.from_user and kind = 'friend_request'
                    and created_at > clock_timestamp() - interval '1 day') then
    insert into xtal_private.inbox_events (user_id, kind, actor) values (new.to_user, 'friend_request', new.from_user);
  end if;
  return null;
end $$;
revoke all on function xtal_private.inbox_friend_request() from public, anon, authenticated, service_role;
create trigger inbox_friend_request after insert on xtal_private.friend_requests
  for each row execute function xtal_private.inbox_friend_request();

-- A new friendship: the player who accepted (the caller) is the actor; the other player is told.
create function xtal_private.inbox_friend_accepted() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := auth.uid();
begin
  if v_actor = new.user_lo or v_actor = new.user_hi then
    insert into xtal_private.inbox_events (user_id, kind, actor)
    values (case when v_actor = new.user_lo then new.user_hi else new.user_lo end, 'friend_accepted', v_actor);
  end if;
  return null;
end $$;
revoke all on function xtal_private.inbox_friend_accepted() from public, anon, authenticated, service_role;
create trigger inbox_friend_accepted after insert on xtal_private.friendships
  for each row execute function xtal_private.inbox_friend_accepted();

-- Blocking someone also removes their friend events from your inbox.
create function xtal_private.inbox_block() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from xtal_private.inbox_events where user_id = new.blocker and actor = new.blocked;
  return null;
end $$;
revoke all on function xtal_private.inbox_block() from public, anon, authenticated, service_role;
create trigger inbox_block after insert on xtal_private.player_blocks
  for each row execute function xtal_private.inbox_block();

-- Season results: one event per ranked player when the season's final standings are written.
create function xtal_private.inbox_season_results() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into xtal_private.inbox_events (user_id, kind, season_id)
  select n.user_id, 'season_result', n.season_id from new_rows n;
  return null;
end $$;
revoke all on function xtal_private.inbox_season_results() from public, anon, authenticated, service_role;
create trigger inbox_season_results after insert on public.leaderboard_history
  referencing new table as new_rows for each statement execute function xtal_private.inbox_season_results();

-- ---------------------------------------------------------------------------------------------------------------
-- Reading.
-- ---------------------------------------------------------------------------------------------------------------
create function xtal_private.inbox_read_through(p_me uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select coalesce((select read_through from xtal_private.inbox_state where user_id = p_me), '-infinity'::timestamptz)
$$;
revoke all on function xtal_private.inbox_read_through(uuid) from public, anon, authenticated, service_role;

-- Unread items in the last 30 days, at most 99.
create function xtal_private.inbox_unread(p_me uuid) returns integer
language sql stable security definer set search_path = '' as $$
  with since as (select greatest(xtal_private.inbox_read_through(p_me), clock_timestamp() - interval '30 days') t)
  select least(99, (select count(*) from (select 1 from public.ledger l, since
                                            where l.user_id = p_me and l.type in ('buy', 'sell') and l.created_at > since.t
                                            limit 99) a)
                 + (select count(*) from (select 1 from xtal_private.inbox_events e, since
                                            where e.user_id = p_me and e.created_at > since.t limit 99) b))::integer
$$;
revoke all on function xtal_private.inbox_unread(uuid) from public, anon, authenticated, service_role;

-- Newest first, p_limit items (at most 50) older than p_before. Money and coin amounts are integer strings.
create function public.get_inbox(p_before timestamptz, p_limit integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := xtal_private.social_actor(); v_read timestamptz;
  v_limit integer := least(greatest(coalesce(p_limit, 30), 1), 50);
  v_before timestamptz := coalesce(p_before, 'infinity'::timestamptz);
  v_since timestamptz := clock_timestamp() - interval '30 days';
begin
  v_read := xtal_private.inbox_read_through(v_me);
  return jsonb_build_object('unread', xtal_private.inbox_unread(v_me), 'items', coalesce((
    select jsonb_agg(u.item order by u.at desc, u.k desc) from (
      select l.created_at as at, 'trade:' || l.id as k,
             jsonb_build_object('id', 'trade:' || l.id, 'kind', 'trade', 'at', l.created_at, 'unread', l.created_at > v_read,
               'receipt', l.id::text, 'side', l.type, 'symbol', t.symbol, 'cash', abs(l.cash_delta)::text,
               'coins', abs(l.coin_delta)::text, 'fee', l.fee::text) as item
        from public.ledger l join public.tickers t on t.id = l.ticker_id
       where l.user_id = v_me and l.type in ('buy', 'sell') and l.created_at > v_since and l.created_at < v_before
      union all
      select e.created_at, 'event:' || e.id,
             jsonb_strip_nulls(jsonb_build_object('id', 'event:' || e.id, 'kind', e.kind, 'at', e.created_at,
               'unread', e.created_at > v_read, 'player', p.username,
               'season', case when e.kind = 'season_result' then coalesce(s.number::bigint, s.id)::text end,
               'rank', h.rank::text, 'pct_return_bps', h.pct_return_bps::text,
               'players', case when e.kind = 'season_result'
                               then (select count(*) from public.leaderboard_history o where o.season_id = e.season_id)::text end))
        from xtal_private.inbox_events e
        left join public.profiles p on p.user_id = e.actor
        left join public.seasons s on s.id = e.season_id
        left join public.leaderboard_history h on h.season_id = e.season_id and h.user_id = e.user_id
       where e.user_id = v_me and e.created_at > v_since and e.created_at < v_before
       order by 1 desc, 2 desc
       limit v_limit) u), '[]'::jsonb));
end $$;

-- Marks everything up to p_through (the newest item the player has seen) as read. Never moves backwards or into the
-- future. Returns the new unread count.
create function public.mark_inbox_read(p_through timestamptz) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := xtal_private.social_actor();
begin
  if p_through is null then perform xtal_private.raise_code('INVALID_REQUEST'); end if;
  insert into xtal_private.inbox_state (user_id, read_through) values (v_me, least(p_through, clock_timestamp()))
  on conflict (user_id) do update set read_through = greatest(xtal_private.inbox_state.read_through, excluded.read_through);
  return xtal_private.inbox_unread(v_me);
end $$;

-- The banner check the app already makes once a minute now also carries the inbox's unread count.
create or replace function public.player_notices() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := xtal_private.social_actor();
begin
  return jsonb_build_object('banner', xtal_private.live_banner(), 'notices', coalesce((
    select jsonb_agg(jsonb_build_object('id', n.id::text, 'title', n.title, 'body', n.body, 'at', n.created_at) order by n.created_at desc)
      from (select * from xtal_private.notices n
             where (n.user_id is null or n.user_id = v_actor) and n.expires_at > clock_timestamp()
               and not exists (select 1 from xtal_private.notice_reads r where r.user_id = v_actor and r.notice_id = n.id)
             order by n.created_at desc limit 10) n), '[]'::jsonb),
    'unread', xtal_private.inbox_unread(v_actor));
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.get_inbox(timestamptz, integer)', 'public.mark_inbox_read(timestamptz)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
