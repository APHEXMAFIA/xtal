-- Staff panels (owner request, 2 Nov 2026): a full owner panel and a limited moderator panel.
--
-- Builds on operator_boundary (20261101203253): the owner keeps the protected singleton identity with a pinned
-- TOTP factor, AAL2, one-hour sessions and the ten-minute idle limit. The moderator gets a second identity with the
-- same protections. Neither identity is a player.
--
-- Owner: banner, pop-up notices (everyone or one player), real-time trade feed, who is online, market glides with
--        an optional announcement, pause/resume trading, the existing read-only player inspection.
-- Moderator (decided by the owner): banner only for changes; totals, who is online by name, and the trade feed
--        delayed by five minutes. No balances, holdings, engine settings, glides, prices ahead or market controls.
-- Every staff action and read is audited. Market and trading actions also need an authenticator code entered in
-- the last five minutes. Everything is enforced here, not in the browser.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Moderator identity, provisioned like the operator (one-use bootstrap digest, pinned TOTP factor).
-- ---------------------------------------------------------------------------------------------------------------
create table xtal_private.moderator_identity (
  singleton boolean primary key default true check (singleton),
  user_id uuid unique references auth.users (id) deferrable initially deferred,
  factor_id uuid,
  enabled boolean not null default false,
  bootstrap_digest text check (bootstrap_digest ~ '^[0-9a-f]{64}$'),
  bootstrap_expires_at timestamptz,
  check (not enabled or (user_id is not null and factor_id is not null)),
  check ((bootstrap_digest is null) = (bootstrap_expires_at is null))
);
alter table xtal_private.moderator_identity enable row level security;
revoke all on xtal_private.moderator_identity from public, anon, authenticated, service_role;
insert into xtal_private.moderator_identity (singleton) values (true);

create function xtal_private.moderator_bootstrap() returns trigger
language plpgsql security definer set search_path = '' as $$
declare token text := new.raw_user_meta_data ->> 'xtal_moderator_bootstrap';
begin
  if tg_op = 'UPDATE' then
    new.raw_user_meta_data := new.raw_user_meta_data - 'xtal_moderator_bootstrap';
    return new;
  end if;
  if token is null then return new; end if;
  if token !~ '^[0-9a-f]{64}$' then raise exception 'JOIN_REJECTED'; end if;
  update xtal_private.moderator_identity set user_id = new.id, bootstrap_digest = null, bootstrap_expires_at = null
   where singleton and user_id is null and not enabled and bootstrap_expires_at > clock_timestamp()
     and bootstrap_digest = encode(extensions.digest(token, 'sha256'), 'hex');
  if not found then raise exception 'JOIN_REJECTED'; end if;
  new.raw_app_meta_data := new.raw_app_meta_data - 'xtal_moderator_bootstrap';
  new.raw_user_meta_data := '{}'::jsonb;
  return new;
end $$;
revoke all on function xtal_private.moderator_bootstrap() from public, anon, authenticated, service_role;
create trigger xtal_moderator_bootstrap before insert or update of raw_user_meta_data on auth.users
  for each row execute function xtal_private.moderator_bootstrap();

-- The join trigger already skips the operator; skip the moderator the same way (anchored, fails if drifted).
do $$
declare d text; a text := 'if exists(select 1 from xtal_private.operator_identity where user_id = new.id) then return new; end if;';
begin
  select pg_get_functiondef('xtal_private.on_auth_user_created()'::regprocedure) into d;
  if position(a in d) = 0 or position(a in substr(d, position(a in d) + 1)) > 0 then raise exception 'STAFF_JOIN_REVIEW_REQUIRED'; end if;
  execute replace(d, a, 'if exists(select 1 from xtal_private.operator_identity where user_id = new.id)'
                     || ' or exists(select 1 from xtal_private.moderator_identity where user_id = new.id) then return new; end if;');
end $$;

create function xtal_private.moderator_no_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from xtal_private.moderator_identity where user_id = new.user_id) then raise exception 'NOT_A_PLAYER'; end if;
  return new;
end $$;
revoke all on function xtal_private.moderator_no_profile() from public, anon, authenticated, service_role;
create trigger moderator_no_profile before insert or update of user_id on public.profiles
  for each row execute function xtal_private.moderator_no_profile();

-- Same checks as operator_authorized, against the moderator identity. Sessions share operator_sessions.
create function xtal_private.moderator_authorized() returns boolean
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); sid uuid; s auth.sessions%rowtype; o xtal_private.moderator_identity%rowtype;
  active xtal_private.operator_sessions%rowtype; t timestamptz := clock_timestamp();
begin
  begin sid := (auth.jwt()->>'session_id')::uuid; exception when invalid_text_representation then return false; end;
  if uid is null or sid is null or auth.jwt()->>'aal' is distinct from 'aal2' then return false; end if;
  select * into o from xtal_private.moderator_identity where singleton for share;
  if not o.enabled or o.user_id is distinct from uid then return false; end if;
  select * into s from auth.sessions where id = sid and user_id = uid for share;
  if not found or s.aal is distinct from 'aal2'::auth.aal_level
    or s.created_at is null or s.created_at > t or s.created_at <= t - interval '1 hour'
    or (s.not_after is not null and s.not_after <= t)
    or s.factor_id is distinct from o.factor_id then return false; end if;
  if not exists(select 1 from auth.users where id = uid and (banned_until is null or banned_until <= t))
    or not exists(select 1 from auth.mfa_factors where id = o.factor_id and user_id = uid
      and status = 'verified' and factor_type = 'totp') then return false; end if;
  select * into active from xtal_private.operator_sessions where session_id = sid for update;
  if not found then
    if not exists(select 1 from auth.mfa_amr_claims where session_id = sid
      and authentication_method = 'totp' and updated_at between t - interval '5 minutes' and t) then return false; end if;
    insert into xtal_private.operator_sessions(session_id,user_id) values(sid,uid) on conflict do nothing;
    select * into active from xtal_private.operator_sessions where session_id = sid for update;
  end if;
  if active.revoked_at is not null or active.last_seen_at <= t - interval '10 minutes' then return false; end if;
  if active.reads_at <= t - interval '1 minute' then
    update xtal_private.operator_sessions set reads_at=t,reads_count=0 where session_id=sid;
  elsif active.reads_count >= 30 then return false; end if;
  update xtal_private.operator_sessions set last_seen_at=t,reads_count=reads_count+1 where session_id=sid;
  return true;
end $$;
revoke all on function xtal_private.moderator_authorized() from public, anon, authenticated, service_role;

create function public.server_moderator_factor(p_user_id uuid) returns uuid
language sql security definer set search_path = '' as $$
  select o.factor_id from xtal_private.moderator_identity o join auth.mfa_factors f on f.id = o.factor_id
   where o.enabled and o.user_id = p_user_id and f.user_id = p_user_id and f.status = 'verified' and f.factor_type = 'totp'
$$;
revoke all on function public.server_moderator_factor(uuid) from public, anon, authenticated, service_role;
grant execute on function public.server_moderator_factor(uuid) to service_role;

-- 'owner', 'moderator' or null for the current request. Each call counts against the session's read limit.
create function xtal_private.staff_role() returns text
language plpgsql security definer set search_path = '' as $$
begin
  if xtal_private.operator_authorized() then return 'owner'; end if;
  if xtal_private.moderator_authorized() then return 'moderator'; end if;
  return null;
end $$;
revoke all on function xtal_private.staff_role() from public, anon, authenticated, service_role;

-- An authenticator code entered on this session within five minutes (asked again before market actions).
create function xtal_private.staff_fresh_code() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from auth.mfa_amr_claims
                  where session_id = nullif(auth.jwt()->>'session_id', '')::uuid and authentication_method = 'totp'
                    and updated_at > clock_timestamp() - interval '5 minutes')
$$;
revoke all on function xtal_private.staff_fresh_code() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Audit: who (role) did what, with the parameters.
-- ---------------------------------------------------------------------------------------------------------------
alter table xtal_private.operator_audit add column role text check (role in ('owner', 'moderator')),
                                        add column detail jsonb;
alter table xtal_private.operator_audit drop constraint operator_audit_action_check;
alter table xtal_private.operator_audit add constraint operator_audit_action_check check (action in (
  'provisioned', 'inspection', 'denied', 'authentication_attempt',
  'overview', 'banner_set', 'banner_clear', 'notice_sent', 'trades_read', 'online_read', 'market_read',
  'glide_start', 'glide_stop', 'trading_pause', 'trading_resume', 'player_suspend', 'player_unsuspend'));

create function xtal_private.staff_audit(p_role text, p_action text, p_detail jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into xtal_private.operator_audit (operator_id, session_id, action, outcome, role, detail)
  values (auth.uid(), nullif(auth.jwt()->>'session_id', '')::uuid, p_action, 'success', p_role, p_detail)
$$;
revoke all on function xtal_private.staff_audit(text, text, jsonb) from public, anon, authenticated, service_role;

-- Reads are audited at most once a minute per session and action, so a live feed doesn't flood the log.
create function xtal_private.staff_audit_read(p_role text, p_action text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from xtal_private.operator_audit
                  where session_id = nullif(auth.jwt()->>'session_id', '')::uuid and action = p_action
                    and occurred_at > clock_timestamp() - interval '1 minute') then
    perform xtal_private.staff_audit(p_role, p_action, null);
  end if;
end $$;
revoke all on function xtal_private.staff_audit_read(text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Banner and notices.
-- ---------------------------------------------------------------------------------------------------------------
create table xtal_private.announcements (
  id bigint generated always as identity primary key,
  message text not null check (char_length(message) between 1 and 200 and message = btrim(message) and message !~ '[[:cntrl:]]'),
  style text not null check (style in ('info', 'warning', 'success')),
  created_by text not null check (created_by in ('owner', 'moderator')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz,
  cleared_at timestamptz,
  check (expires_at is null or expires_at > created_at)
);
create unique index announcements_one_live on xtal_private.announcements ((true)) where cleared_at is null;

create table xtal_private.notices (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles (user_id) on delete cascade, -- null: everyone
  title text not null check (char_length(title) between 1 and 80 and title = btrim(title) and title !~ '[[:cntrl:]]'),
  body text not null check (char_length(body) between 1 and 280 and body = btrim(body) and body !~ '[[:cntrl:]]'),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp() + interval '7 days'
);
create index notices_recent on xtal_private.notices (created_at desc);
create table xtal_private.notice_reads (
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  notice_id bigint not null references xtal_private.notices (id) on delete cascade,
  read_at timestamptz not null default clock_timestamp(),
  primary key (user_id, notice_id)
);

create table xtal_private.presence (
  user_id uuid primary key references public.profiles (user_id) on delete cascade,
  last_seen timestamptz not null
);

do $$
declare t text;
begin
  foreach t in array array['announcements', 'notices', 'notice_reads', 'presence'] loop
    execute format('alter table xtal_private.%I enable row level security', t);
    execute format('revoke all on xtal_private.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

-- The live banner (expired banners are not live).
create function xtal_private.live_banner() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', a.id::text, 'message', a.message, 'style', a.style)
    from xtal_private.announcements a
   where a.cleared_at is null and (a.expires_at is null or a.expires_at > clock_timestamp())
$$;
revoke all on function xtal_private.live_banner() from public, anon, authenticated, service_role;

-- Player view: the banner and up to 10 unread notices for them (or everyone) from the last 7 days.
create function public.player_notices() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := xtal_private.social_actor();
begin
  return jsonb_build_object('banner', xtal_private.live_banner(), 'notices', coalesce((
    select jsonb_agg(jsonb_build_object('id', n.id::text, 'title', n.title, 'body', n.body, 'at', n.created_at) order by n.created_at desc)
      from (select * from xtal_private.notices n
             where (n.user_id is null or n.user_id = v_actor) and n.expires_at > clock_timestamp()
               and not exists (select 1 from xtal_private.notice_reads r where r.user_id = v_actor and r.notice_id = n.id)
             order by n.created_at desc limit 10) n), '[]'::jsonb));
end $$;

create function public.mark_notices_read(p_ids bigint[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := xtal_private.social_actor(); v_rows integer;
begin
  if p_ids is null or cardinality(p_ids) > 50 then perform xtal_private.raise_code('INVALID_REQUEST'); end if;
  insert into xtal_private.notice_reads (user_id, notice_id)
    select v_actor, n.id from xtal_private.notices n
     where n.id = any (p_ids) and (n.user_id is null or n.user_id = v_actor)
  on conflict do nothing;
  get diagnostics v_rows = row_count;
  return v_rows;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Presence: market polling marks a player as seen (at most every 20 seconds per player).
-- ---------------------------------------------------------------------------------------------------------------
create function xtal_private.touch_presence() returns void
language sql security definer set search_path = '' as $$
  insert into xtal_private.presence (user_id, last_seen)
  select auth.uid(), clock_timestamp() where exists (select 1 from public.profiles where user_id = auth.uid())
  on conflict (user_id) do update set last_seen = excluded.last_seen
   where xtal_private.presence.last_seen < clock_timestamp() - interval '20 seconds'
$$;
revoke all on function xtal_private.touch_presence() from public, anon, authenticated, service_role;

do $$
declare d text; a text := 'return xtal_private.launch_inner_get_market($1);';
begin
  select pg_get_functiondef('public.get_market(bigint)'::regprocedure) into d;
  if position(a in d) = 0 or position(a in substr(d, position(a in d) + 1)) > 0 then raise exception 'STAFF_MARKET_REVIEW_REQUIRED'; end if;
  execute replace(d, a, 'perform xtal_private.touch_presence(); ' || a);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Staff functions. Each checks the role first and returns {error: 'DENIED'} rather than raising, so denied
--    attempts are cheap and leak nothing.
-- ---------------------------------------------------------------------------------------------------------------
create function xtal_private.staff_online() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('username', pr.username, 'lastSeen', p.last_seen) order by p.last_seen desc), '[]'::jsonb)
    from xtal_private.presence p join public.profiles pr on pr.user_id = p.user_id
   where p.last_seen > clock_timestamp() - interval '5 minutes' and pr.suspended_at is null
$$;
revoke all on function xtal_private.staff_online() from public, anon, authenticated, service_role;

create function public.staff_overview() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role(); v_season public.seasons%rowtype; v_day timestamptz;
begin
  if v_role is null then return jsonb_build_object('error', 'DENIED'); end if;
  perform xtal_private.staff_audit_read(v_role, 'overview');
  select * into v_season from public.seasons where status = 'open';
  v_day := date_trunc('day', clock_timestamp() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles';
  return jsonb_build_object(
    'role', v_role,
    'observedAt', clock_timestamp(),
    'onlineNow', (select count(*) from xtal_private.presence p join public.profiles pr using (user_id)
                   where p.last_seen > clock_timestamp() - interval '5 minutes' and pr.suspended_at is null),
    'online', xtal_private.staff_online(),
    'players', (select count(*) from public.wallets w join public.profiles pr using (user_id)
                 where w.season_id = v_season.id and pr.suspended_at is null),
    'tradesToday', (select count(*) from public.ledger l where l.season_id = v_season.id and l.type in ('buy', 'sell') and l.created_at >= v_day),
    'tradingPaused', xtal_private.cfg('TRADING_HALTED') <> 0,
    'seasonEndsAt', v_season.ends_at,
    'banner', xtal_private.live_banner());
end $$;

create function public.staff_set_banner(p_message text, p_style text, p_hours integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role(); v_msg text := btrim(coalesce(p_message, ''));
begin
  if v_role is null then return jsonb_build_object('error', 'DENIED'); end if;
  if char_length(v_msg) not between 1 and 200 or v_msg ~ '[[:cntrl:]]' or p_style not in ('info', 'warning', 'success')
     or (p_hours is not null and p_hours not between 1 and 168) then
    return jsonb_build_object('error', 'INVALID');
  end if;
  update xtal_private.announcements set cleared_at = clock_timestamp() where cleared_at is null;
  insert into xtal_private.announcements (message, style, created_by, expires_at)
  values (v_msg, p_style, v_role, case when p_hours is null then null else clock_timestamp() + make_interval(hours => p_hours) end);
  perform xtal_private.staff_audit(v_role, 'banner_set', jsonb_build_object('message', v_msg, 'style', p_style, 'hours', p_hours));
  return jsonb_build_object('banner', xtal_private.live_banner());
end $$;

create function public.staff_clear_banner() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role();
begin
  if v_role is null then return jsonb_build_object('error', 'DENIED'); end if;
  update xtal_private.announcements set cleared_at = clock_timestamp() where cleared_at is null;
  perform xtal_private.staff_audit(v_role, 'banner_clear', null);
  return jsonb_build_object('banner', null);
end $$;

-- Owner only: a pop-up for everyone (p_recipient null) or for one player.
create function public.staff_notify(p_title text, p_body text, p_recipient text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role(); v_user uuid; v_title text := btrim(coalesce(p_title, ''));
  v_body text := btrim(coalesce(p_body, ''));
begin
  if v_role is distinct from 'owner' then return jsonb_build_object('error', 'DENIED'); end if;
  if char_length(v_title) not between 1 and 80 or char_length(v_body) not between 1 and 280
     or v_title ~ '[[:cntrl:]]' or v_body ~ '[[:cntrl:]]' then
    return jsonb_build_object('error', 'INVALID');
  end if;
  if p_recipient is not null then
    select user_id into v_user from public.profiles where username = p_recipient and suspended_at is null;
    if v_user is null then return jsonb_build_object('error', 'NO_SUCH_PLAYER'); end if;
  end if;
  insert into xtal_private.notices (user_id, title, body) values (v_user, v_title, v_body);
  perform xtal_private.staff_audit(v_role, 'notice_sent', jsonb_build_object('to', coalesce(p_recipient, 'everyone'), 'title', v_title));
  return jsonb_build_object('sent', true, 'to', coalesce(p_recipient, 'everyone'));
end $$;

-- Trades: real time for the owner; five minutes late for the moderator. Newest first, at most 100.
create function public.staff_trades(p_limit integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role(); v_until timestamptz;
begin
  if v_role is null then return jsonb_build_object('error', 'DENIED'); end if;
  perform xtal_private.staff_audit_read(v_role, 'trades_read');
  v_until := case when v_role = 'owner' then clock_timestamp() else clock_timestamp() - interval '5 minutes' end;
  return jsonb_build_object('role', v_role, 'delayedMinutes', case when v_role = 'owner' then 0 else 5 end,
    'trades', coalesce((select jsonb_agg(x order by x.at desc) from (
      select l.created_at at, pr.username, t.symbol, l.type side, abs(l.cash_delta)::text cash, abs(l.coin_delta)::text coins,
             l.id::text receipt
        from public.ledger l join public.profiles pr on pr.user_id = l.user_id join public.tickers t on t.id = l.ticker_id
       where l.type in ('buy', 'sell') and l.created_at <= v_until
         and l.season_id = (select id from public.seasons where status = 'open')
       order by l.created_at desc limit least(greatest(coalesce(p_limit, 50), 1), 100)) x), '[]'::jsonb));
end $$;

-- Owner only: each coin's price against its start, and any active glide.
create function public.staff_market() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role();
begin
  if v_role is distinct from 'owner' then return jsonb_build_object('error', 'DENIED'); end if;
  perform xtal_private.staff_audit_read(v_role, 'market_read');
  return jsonb_build_object('coins', coalesce((select jsonb_agg(jsonb_build_object(
      'symbol', t.symbol, 'name', t.name, 'startPrice', t.start_price::text,
      'price', floor(p.cash::numeric * 1e6 / p.coins)::text,
      'paused', p.paused_until is not null and p.paused_until > clock_timestamp(),
      'glide', (select jsonb_build_object('targetPrice', o.target_price::text, 'glideUntil', o.glide_until, 'holdUntil', o.hold_until)
                  from xtal_private.engine_target_override o where o.ticker_id = t.id and o.hold_until > clock_timestamp()))
      order by t.id)
    from public.tickers t join public.pools p on p.ticker_id = t.id
   where t.season_id = (select id from public.seasons where status = 'open')), '[]'::jsonb),
   'tradingPaused', xtal_private.cfg('TRADING_HALTED') <> 0);
end $$;

-- Owner only, fresh code: glide a coin to a price (down or up), optionally announcing it in the banner.
create function public.staff_glide(p_symbol text, p_target_price bigint, p_glide_hours integer, p_hold_hours integer,
                                   p_announce text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role(); v_result jsonb; v_msg text := nullif(btrim(coalesce(p_announce, '')), '');
begin
  if v_role is distinct from 'owner' then return jsonb_build_object('error', 'DENIED'); end if;
  if not xtal_private.staff_fresh_code() then return jsonb_build_object('error', 'CODE_REQUIRED'); end if;
  if p_target_price is null or p_target_price not between 1 and 1000000 or p_glide_hours not between 1 and 168
     or p_hold_hours not between 0 and 168 or (v_msg is not null and (char_length(v_msg) > 200 or v_msg ~ '[[:cntrl:]]')) then
    return jsonb_build_object('error', 'INVALID');
  end if;
  if not exists (select 1 from public.tickers where symbol = p_symbol and season_id = (select id from public.seasons where status = 'open')) then
    return jsonb_build_object('error', 'NO_SUCH_COIN');
  end if;
  v_result := xtal_private.admin_engine_glide(p_symbol, p_target_price, make_interval(hours => p_glide_hours), make_interval(hours => p_hold_hours));
  if v_msg is not null then
    update xtal_private.announcements set cleared_at = clock_timestamp() where cleared_at is null;
    insert into xtal_private.announcements (message, style, created_by, expires_at)
    values (v_msg, 'info', 'owner', clock_timestamp() + make_interval(hours => p_glide_hours));
  end if;
  perform xtal_private.staff_audit(v_role, 'glide_start', jsonb_build_object('symbol', p_symbol, 'targetPrice', p_target_price,
    'glideHours', p_glide_hours, 'holdHours', p_hold_hours, 'announced', v_msg is not null));
  return jsonb_build_object('glide', v_result, 'announced', v_msg is not null);
end $$;

create function public.staff_glide_stop(p_symbol text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role(); v_stopped boolean;
begin
  if v_role is distinct from 'owner' then return jsonb_build_object('error', 'DENIED'); end if;
  if not xtal_private.staff_fresh_code() then return jsonb_build_object('error', 'CODE_REQUIRED'); end if;
  v_stopped := xtal_private.admin_engine_glide_stop(p_symbol);
  perform xtal_private.staff_audit(v_role, 'glide_stop', jsonb_build_object('symbol', p_symbol, 'stopped', v_stopped));
  return jsonb_build_object('stopped', v_stopped);
end $$;

-- Owner only, fresh code: pause or resume all trading (resume still refuses while the books don't balance).
create function public.staff_trading(p_paused boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role(); v_result jsonb;
begin
  if v_role is distinct from 'owner' then return jsonb_build_object('error', 'DENIED'); end if;
  if not xtal_private.staff_fresh_code() then return jsonb_build_object('error', 'CODE_REQUIRED'); end if;
  if p_paused is null then return jsonb_build_object('error', 'INVALID'); end if;
  v_result := xtal_private.admin_set_trading_halted(p_paused);
  perform xtal_private.staff_audit(v_role, case when p_paused then 'trading_pause' else 'trading_resume' end, v_result);
  return v_result;
end $$;

-- Owner only, fresh code: suspend or restore a player, as `admin.ts players suspend` does. A suspended player can still
-- sign in but can't trade, is ranked last and gets no cash at the next season. Balances and holdings are untouched.
create function public.staff_suspend(p_player text, p_suspended boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_role text := xtal_private.staff_role(); v_note text := nullif(btrim(p_note), ''); v_found boolean;
begin
  if v_role is distinct from 'owner' then return jsonb_build_object('error', 'DENIED'); end if;
  if not xtal_private.staff_fresh_code() then return jsonb_build_object('error', 'CODE_REQUIRED'); end if;
  if p_player is null or p_suspended is null or (p_suspended and v_note is null) or char_length(v_note) > 200 then
    return jsonb_build_object('error', 'INVALID');
  end if;
  update public.profiles
     set suspended_at = case when p_suspended then coalesce(suspended_at, now()) end,
         suspended_note = case when p_suspended then v_note end
   where username = p_player
  returning true into v_found;
  if v_found is null then return jsonb_build_object('error', 'NO_SUCH_PLAYER'); end if;
  perform xtal_private.staff_audit(v_role, case when p_suspended then 'player_suspend' else 'player_unsuspend' end,
    jsonb_build_object('player', p_player, 'note', v_note));
  return jsonb_build_object('player', p_player, 'suspended', p_suspended);
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.player_notices()', 'public.mark_notices_read(bigint[])', 'public.staff_overview()',
    'public.staff_set_banner(text, text, integer)', 'public.staff_clear_banner()', 'public.staff_notify(text, text, text)',
    'public.staff_trades(integer)', 'public.staff_market()', 'public.staff_glide(text, bigint, integer, integer, text)',
    'public.staff_glide_stop(text)', 'public.staff_trading(boolean)', 'public.staff_suspend(text, boolean, text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
