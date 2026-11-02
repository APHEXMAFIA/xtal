-- Announcements and in-app notifications.
-- The owner sets the banner through the existing operator prepare/commit path.
-- Players can read the current banner and only their own notification rows.
-- Nothing here is applied to a live database by this change.
begin;

create table public.announcements (
  id bigint generated always as identity primary key,
  message text not null check (char_length(message) between 1 and 160 and message = btrim(message) and message !~ '[[:cntrl:]]'),
  style text not null check (style in ('info', 'warning', 'success')),
  expires_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  cleared_at timestamptz,
  constraint announcement_expiry check (expires_at is null or expires_at > created_at)
);
create unique index announcements_one_live on public.announcements ((true)) where cleared_at is null;
alter table public.announcements enable row level security;
revoke all on public.announcements from public, anon, authenticated, service_role;
grant select on public.announcements to authenticated;
create policy announcements_read_live on public.announcements
  for select to authenticated
  using (cleared_at is null and (expires_at is null or expires_at > clock_timestamp()));

create table public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  kind text not null check (kind in (
    'trade_filled', 'sell_cooldown_ended', 'price_band_paused', 'price_band_resumed',
    'season_started', 'season_ended', 'announcement')),
  title text not null check (char_length(title) between 1 and 80 and title !~ '[[:cntrl:]]'),
  body text not null check (char_length(body) between 1 and 240 and body !~ '[[:cntrl:]]'),
  created_at timestamptz not null default clock_timestamp(),
  visible_at timestamptz not null default clock_timestamp(),
  read_at timestamptz,
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 160),
  unique (user_id, dedupe_key)
);
create index notifications_player_recent on public.notifications (user_id, visible_at desc, id desc);
alter table public.notifications enable row level security;
revoke all on public.notifications from public, anon, authenticated, service_role;
grant select on public.notifications to authenticated;
create policy notifications_read_own on public.notifications
  for select to authenticated
  using (user_id = (select auth.uid()) and visible_at <= clock_timestamp());

create function xtal_private.notify_user(
  p_user uuid, p_kind text, p_title text, p_body text, p_visible timestamptz, p_dedupe text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_user is null or p_visible is null or p_dedupe is null then return; end if;
  insert into public.notifications (user_id, kind, title, body, visible_at, dedupe_key)
  values (p_user, p_kind, p_title, p_body, p_visible, p_dedupe)
  on conflict (user_id, dedupe_key) do nothing;
end $$;
revoke all on function xtal_private.notify_user(uuid, text, text, text, timestamptz, text)
  from public, anon, authenticated, service_role;

create function xtal_private.notify_players(
  p_kind text, p_title text, p_body text, p_visible timestamptz, p_dedupe text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications (user_id, kind, title, body, visible_at, dedupe_key)
  select pr.user_id, p_kind, p_title, p_body, p_visible, p_dedupe
    from public.profiles pr
  on conflict (user_id, dedupe_key) do nothing;
end $$;
revoke all on function xtal_private.notify_players(text, text, text, timestamptz, text)
  from public, anon, authenticated, service_role;

create function xtal_private.notify_trade() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_symbol text; v_cool bigint;
begin
  if new.type not in ('buy', 'sell') or new.user_id is null or new.ticker_id is null then
    return new;
  end if;
  select symbol into v_symbol from public.tickers where id = new.ticker_id;
  if v_symbol is null or v_symbol !~ '^[A-Z]{2,6}$' then return new; end if;
  perform xtal_private.notify_user(new.user_id, 'trade_filled', 'Trade filled',
    'Your ' || new.type || ' of ' || v_symbol || ' filled.',
    clock_timestamp(), 'trade:' || new.id::text);
  if new.type = 'buy' then
    v_cool := xtal_private.cfg('SELL_COOLDOWN_SECONDS');
    if v_cool > 0 then
      perform xtal_private.notify_user(new.user_id, 'sell_cooldown_ended', 'Sell cooldown ended',
        'You can sell ' || v_symbol || ' again.',
        coalesce(new.created_at, clock_timestamp()) + make_interval(secs => v_cool),
        'cooldown:' || new.id::text);
    end if;
  end if;
  return new;
end $$;
revoke all on function xtal_private.notify_trade() from public, anon, authenticated, service_role;
create trigger ledger_notify_trade after insert on public.ledger
  for each row execute function xtal_private.notify_trade();

create function xtal_private.notify_pool_pause() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_symbol text;
  v_was boolean := old.paused_until is not null and old.paused_until > clock_timestamp();
  v_active boolean := new.paused_until is not null and new.paused_until > clock_timestamp();
begin
  if v_was = v_active and (not v_active or old.paused_until is not distinct from new.paused_until) then
    return new;
  end if;
  select symbol into v_symbol from public.tickers where id = new.ticker_id;
  if v_symbol is null or v_symbol !~ '^[A-Z]{2,6}$' then return new; end if;
  if v_active and not v_was then
    perform xtal_private.notify_players('price_band_paused', v_symbol || ' paused',
      'Trading in ' || v_symbol || ' is paused after a fast price move.',
      clock_timestamp(), 'band-pause:' || new.ticker_id::text || ':' || new.paused_until::text);
    perform xtal_private.notify_players('price_band_resumed', v_symbol || ' resumed',
      'Trading in ' || v_symbol || ' has resumed.',
      new.paused_until, 'band-resume:' || new.ticker_id::text || ':' || new.paused_until::text);
  elsif v_active and v_was then
    delete from public.notifications
     where kind = 'price_band_resumed'
       and dedupe_key like 'band-resume:' || new.ticker_id::text || ':%'
       and read_at is null
       and visible_at > clock_timestamp();
    perform xtal_private.notify_players('price_band_resumed', v_symbol || ' resumed',
      'Trading in ' || v_symbol || ' has resumed.',
      new.paused_until, 'band-resume:' || new.ticker_id::text || ':' || new.paused_until::text);
  else
    update public.notifications
       set visible_at = clock_timestamp()
     where kind = 'price_band_resumed'
       and dedupe_key like 'band-resume:' || new.ticker_id::text || ':%'
       and visible_at > clock_timestamp();
  end if;
  return new;
end $$;
revoke all on function xtal_private.notify_pool_pause() from public, anon, authenticated, service_role;
create trigger pools_notify_pause after update of paused_until on public.pools
  for each row execute function xtal_private.notify_pool_pause();

create function xtal_private.notify_season() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'open' then
      perform xtal_private.notify_players('season_started', 'Season started', 'A new season is open.',
        clock_timestamp(), 'season-start:' || new.id::text);
    end if;
    return new;
  end if;
  if old.status is not distinct from new.status then return new; end if;
  if new.status = 'open' then
    perform xtal_private.notify_players('season_started', 'Season started', 'A new season is open.',
      clock_timestamp(), 'season-start:' || new.id::text);
  elsif new.status = 'closed' then
    perform xtal_private.notify_players('season_ended', 'Season ended', 'This season has closed.',
      clock_timestamp(), 'season-end:' || new.id::text);
  end if;
  return new;
end $$;
revoke all on function xtal_private.notify_season() from public, anon, authenticated, service_role;
create trigger seasons_notify after insert or update of status on public.seasons
  for each row execute function xtal_private.notify_season();

create function xtal_private.notify_joined_player() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_id bigint; v_message text;
begin
  select id, message into v_id, v_message
    from public.announcements
   where cleared_at is null and (expires_at is null or expires_at > clock_timestamp())
   order by id desc limit 1;
  if found then
    perform xtal_private.notify_user(new.user_id, 'announcement', 'Announcement', v_message,
      clock_timestamp(), 'announcement:' || v_id::text);
  end if;
  return new;
end $$;
revoke all on function xtal_private.notify_joined_player() from public, anon, authenticated, service_role;
create trigger profiles_notify_announcement after insert on public.profiles
  for each row execute function xtal_private.notify_joined_player();

-- Personal activity text is not part of the money record. Erasure removes it.
create or replace function xtal_private.admin_erase_player(p_username text)
returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
  v_alias text;
  v_sessions integer;
  v_browsers integer;
begin
  select user_id into v_id from public.profiles where username = p_username for update;
  if v_id is null then
    raise exception 'no player named %', p_username;
  end if;
  v_alias := 'removed_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);

  update public.profiles
     set username = v_alias, display_name = v_alias,
         suspended_at = coalesce(suspended_at, now()), suspended_note = 'identity removed'
   where user_id = v_id;

  delete from public.notifications where user_id = v_id;
  delete from auth.sessions where user_id = v_id;
  get diagnostics v_sessions = row_count;
  delete from auth.identities where user_id = v_id;
  update auth.users
     set email = v_alias || '@xtal.local', phone = null, encrypted_password = '',
         raw_user_meta_data = '{}'::jsonb, banned_until = 'infinity', updated_at = now(),
         last_sign_in_at = null
   where id = v_id;

  delete from xtal_private.browser_signins where user_id = v_id;
  get diagnostics v_browsers = row_count;

  return jsonb_build_object('action', 'erased', 'sessions_removed', v_sessions, 'browser_rows_removed', v_browsers);
end $$;
revoke all on function xtal_private.admin_erase_player(text) from public, anon, authenticated, service_role;

create function public.player_notices() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  return jsonb_build_object(
    'server_time', clock_timestamp(),
    'trading_halted', coalesce((select value = 1 from public.config where key = 'TRADING_HALTED'), false),
    'announcement', (
      select jsonb_build_object('id', id::text, 'message', message, 'style', style, 'expires_at', expires_at)
        from public.announcements
       where cleared_at is null and (expires_at is null or expires_at > clock_timestamp())
       order by id desc limit 1),
    'season', (
      select jsonb_build_object('id', id::text, 'ends_at', ends_at, 'status', status)
        from public.seasons where status = 'open'),
    'notifications', coalesce((
      select jsonb_agg(n.row order by n.created_at desc) from (
        select created_at, jsonb_build_object(
          'id', id::text, 'user_id', user_id::text, 'kind', kind, 'title', title, 'body', body,
          'created_at', created_at, 'visible_at', visible_at, 'read', read_at is not null) as row
          from public.notifications
         where user_id = v_uid and visible_at <= clock_timestamp()
         order by created_at desc, id desc limit 30) n), '[]'::jsonb));
end $$;
revoke all on function public.player_notices() from public, anon, authenticated, service_role;
grant execute on function public.player_notices() to authenticated;

create function public.mark_notifications_read(p_ids text[] default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer; v_uid uuid := auth.uid();
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if p_ids is not null and (cardinality(p_ids) < 1 or cardinality(p_ids) > 40
    or exists (select 1 from unnest(p_ids) item where item !~ '^[1-9][0-9]{0,18}$')) then
    perform xtal_private.raise_code('INVALID_REQUEST');
  end if;
  update public.notifications
     set read_at = clock_timestamp()
   where user_id = v_uid
     and read_at is null
     and visible_at <= clock_timestamp()
     and (p_ids is null or id = any (select item::bigint from unnest(p_ids) item));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.mark_notifications_read(text[]) from public, anon, authenticated, service_role;
grant execute on function public.mark_notifications_read(text[]) to authenticated;

do $$
declare r record;
begin
  for r in
    select nsp.nspname, rel.relname, con.conname
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
     where nsp.nspname = 'xtal_private' and rel.relname in ('operator_audit', 'operator_intents')
       and con.contype = 'c' and pg_get_constraintdef(con.oid) like '%pause_trading%'
  loop
    execute format('alter table %I.%I drop constraint %I', r.nspname, r.relname, r.conname);
  end loop;
end $$;
alter table xtal_private.operator_audit add constraint operator_audit_action_check
  check (action in ('provisioned','inspection','denied','authentication_attempt',
    'pause_trading','resume_trading','suspend_player','unsuspend_player',
    'revoke_invite','generate_invites','acknowledge_alert','adjust_balance',
    'set_announcement','clear_announcement'));
alter table xtal_private.operator_intents add constraint operator_intents_action_check
  check (action in ('pause_trading','resume_trading','suspend_player','unsuspend_player',
    'revoke_invite','generate_invites','acknowledge_alert','adjust_balance',
    'set_announcement','clear_announcement'));

-- Extend the existing operator functions in place. Each anchor must match once.
do $$
declare
  f text; d text; i integer;
  patches text[][] := array[
    ['xtal_private.operator_canonical(text, jsonb)',
     $o$    return jsonb_build_object('amount', v_amount, 'from', p_payload->>'from', 'to', p_payload->>'to');
  end if;
  return null;$o$,
     $n$    return jsonb_build_object('amount', v_amount, 'from', p_payload->>'from', 'to', p_payload->>'to');
  elsif p_action = 'clear_announcement' then
    if cardinality(v_keys) <> 0 then return null; end if;
    return '{}'::jsonb;
  elsif p_action = 'set_announcement' then
    if jsonb_typeof(p_payload->'message') <> 'string' or jsonb_typeof(p_payload->'style') <> 'string' then return null; end if;
    if (p_payload->>'message') !~ '^[^[:cntrl:]]{1,160}$' or btrim(p_payload->>'message') is distinct from (p_payload->>'message') then return null; end if;
    if (p_payload->>'style') not in ('info','warning','success') then return null; end if;
    if v_keys = array['message','style']::text[] then
      return jsonb_build_object('message', p_payload->>'message', 'style', p_payload->>'style');
    end if;
    if v_keys <> array['expires_at','message','style']::text[] or jsonb_typeof(p_payload->'expires_at') <> 'string' then return null; end if;
    if (p_payload->>'expires_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$' then return null; end if;
    return jsonb_build_object('expires_at', p_payload->>'expires_at', 'message', p_payload->>'message', 'style', p_payload->>'style');
  end if;
  return null;$n$],
    ['xtal_private.operator_audit_detail(text, jsonb)',
     $o$  elsif p_action in ('adjust_balance','acknowledge_alert','suspend_player','unsuspend_player') then
    return p_payload;
  end if;$o$,
     $n$  elsif p_action in ('adjust_balance','acknowledge_alert','suspend_player','unsuspend_player') then
    return p_payload;
  elsif p_action = 'set_announcement' then
    return jsonb_build_object('style', p_payload->>'style', 'expires_at', p_payload->>'expires_at', 'message', left(p_payload->>'message', 160));
  elsif p_action = 'clear_announcement' then
    return jsonb_build_object('status', 'cleared');
  end if;$n$],
    ['xtal_private.operator_audit_write(text, text, jsonb)',
     $o$'suspend_player','unsuspend_player','revoke_invite','generate_invites','acknowledge_alert','adjust_balance') then$o$,
     $n$'suspend_player','unsuspend_player','revoke_invite','generate_invites','acknowledge_alert','adjust_balance',
    'set_announcement','clear_announcement') then$n$],
    ['xtal_private.operator_deny(text)',
     $o$'revoke_invite','generate_invites','acknowledge_alert','adjust_balance') then p_action else 'denied' end;$o$,
     $n$'revoke_invite','generate_invites','acknowledge_alert','adjust_balance',
  'set_announcement','clear_announcement') then p_action else 'denied' end;$n$],
    ['xtal_private.operator_effect(text, jsonb, text, boolean)',
     $o$  v_from_cash bigint; v_to_cash bigint; v_tid uuid; v_checks jsonb; v_message text;
begin$o$,
     $n$  v_from_cash bigint; v_to_cash bigint; v_tid uuid; v_checks jsonb; v_message text; v_style text; v_expires timestamptz;
begin$n$],
    ['xtal_private.operator_effect(text, jsonb, text, boolean)',
     $o$      'from_cash_after', (v_from_cash - v_amount)::text, 'to_cash_after', (v_to_cash + v_amount)::text);
  end if;
  return jsonb_build_object('error','INVALID_REQUEST');$o$,
     $n$      'from_cash_after', (v_from_cash - v_amount)::text, 'to_cash_after', (v_to_cash + v_amount)::text);
  elsif p_action = 'clear_announcement' then
    if p_commit then
      update public.announcements set cleared_at = clock_timestamp() where cleared_at is null;
    end if;
    return jsonb_build_object('status', 'cleared');
  elsif p_action = 'set_announcement' then
    v_message := p_payload->>'message';
    v_style := p_payload->>'style';
    v_expires := null;
    if p_payload ? 'expires_at' then
      begin
        v_expires := (p_payload->>'expires_at')::timestamptz;
      exception when others then
        return jsonb_build_object('error','INVALID_REQUEST');
      end;
      if v_expires <= clock_timestamp() or v_expires > clock_timestamp() + interval '90 days' then
        return jsonb_build_object('error','INVALID_REQUEST');
      end if;
    end if;
    if p_commit then
      lock table public.announcements in exclusive mode;
      update public.announcements set cleared_at = clock_timestamp() where cleared_at is null;
      insert into public.announcements(message, style, expires_at)
      values (v_message, v_style, v_expires)
      returning id into v_id;
      perform xtal_private.notify_players('announcement', 'Announcement', v_message, clock_timestamp(), 'announcement:' || v_id::text);
    end if;
    return jsonb_build_object('message', v_message, 'style', v_style,
      'expires_at', coalesce(p_payload->>'expires_at', 'none'), 'status', 'shown');
  end if;
  return jsonb_build_object('error','INVALID_REQUEST');$n$],
    ['public.operator_inspect(text, integer)',
     $o$      'used', count(*) filter (where used_by is not null)::text) from public.invite_codes));$o$,
     $n$      'used', count(*) filter (where used_by is not null)::text) from public.invite_codes),
    'announcement', (
      select jsonb_build_object('message', message, 'style', style, 'expires_at', expires_at)
        from public.announcements
       where cleared_at is null and (expires_at is null or expires_at > clock_timestamp())
       order by id desc limit 1));$n$]
  ];
begin
  for i in 1 .. array_length(patches, 1) loop
    f := patches[i][1];
    d := pg_get_functiondef(f::regprocedure);
    if (length(d) - length(replace(d, patches[i][2], ''))) / length(patches[i][2]) <> 1 then
      raise exception 'patch % does not match % exactly once', i, f;
    end if;
    execute replace(d, patches[i][2], patches[i][3]);
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
