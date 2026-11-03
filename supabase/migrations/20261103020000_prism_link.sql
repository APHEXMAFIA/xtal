-- Prism account link. XTAL is the client, Prism (prismchat.vercel.app) the provider; contract in
-- docs/PRISM_LINK.md. XTAL learns only the player's Prism username and an opaque link id. The link key is
-- stored ENCRYPTED by the app server (AES-256-GCM, key in the Vercel environment): the database never holds
-- it in clear. One Prism link per XTAL account and one XTAL account per link.
-- Only the server (service role) touches these tables, through the server_prism_* functions below, after
-- it has verified the player's session. No player-callable function exists, so a player cannot write a
-- link, read the stored key, or read anyone else's Prism username.

create table xtal_private.prism_links (
  user_id uuid primary key references public.profiles (user_id) on delete cascade,
  link_id text not null unique check (link_id ~ '^lnk_[A-Za-z0-9_-]{8,64}$'),
  prism_username text not null check (length(prism_username) between 1 and 64),
  key_enc text not null,
  -- false while Prism answers 401 for the key (unlinked there, Prism account banned or deleted). A lifted
  -- ban makes the same key work again, so the row is kept until the player unlinks.
  active boolean not null default true,
  linked_at timestamptz not null default now(),
  checked_at timestamptz not null default now()
);

-- A link in progress: the PKCE verifier (encrypted) waits here, under the hash of the state, for 10 minutes.
create table xtal_private.prism_link_pending (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  verifier_enc text not null,
  created_at timestamptz not null default now()
);
create index prism_link_pending_user on xtal_private.prism_link_pending (user_id);

-- Keys whose unlink call to Prism has not succeeded yet (Prism down during Unlink, or an erased account).
-- Retried by the daily cleanup cron. Holds no XTAL account reference.
create table xtal_private.prism_unlink_queue (
  id bigint generated always as identity primary key,
  key_enc text not null,
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['prism_links', 'prism_link_pending', 'prism_unlink_queue'] loop
    execute format('alter table xtal_private.%I enable row level security', t);
    execute format('revoke all on xtal_private.%I from public, anon, authenticated', t);
  end loop;
end $$;

-- Linking is offered to registered, active, non-beta accounts only.
create function public.server_prism_eligible(p_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.user_id = p_user_id and p.suspended_at is null)
     and not exists (select 1 from xtal_private.beta_accounts b where b.user_id = p_user_id)
$$;

-- Records a link in progress. Refused when the account is not eligible or already linked.
-- At most 10 starts per hour per account; one pending link per account (a new start replaces the old).
create function public.server_prism_start(p_user_id uuid, p_state_hash text, p_verifier_enc text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not public.server_prism_eligible(p_user_id) then return 'UNAVAILABLE'; end if;
  if exists (select 1 from xtal_private.prism_links where user_id = p_user_id) then return 'ALREADY_LINKED'; end if;
  perform xtal_private.social_limit(p_user_id, 'prism_start', 10, interval '1 hour');
  delete from xtal_private.prism_link_pending where user_id = p_user_id or created_at < now() - interval '10 minutes';
  insert into xtal_private.prism_link_pending (state_hash, user_id, verifier_enc) values (p_state_hash, p_user_id, p_verifier_enc);
  return 'STARTED';
end $$;

-- Takes (and removes) the pending link for this state, only for the same account and within 10 minutes.
create function public.server_prism_finish(p_user_id uuid, p_state_hash text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_enc text;
begin
  delete from xtal_private.prism_link_pending
   where state_hash = p_state_hash and user_id = p_user_id and created_at > now() - interval '10 minutes'
  returning verifier_enc into v_enc;
  return v_enc;
end $$;

create function public.server_prism_save(p_user_id uuid, p_link_id text, p_username text, p_key_enc text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not public.server_prism_eligible(p_user_id) then return 'UNAVAILABLE'; end if;
  perform pg_advisory_xact_lock(hashtextextended('xtal-prism:' || p_user_id::text, 0));
  if exists (select 1 from xtal_private.prism_links where user_id = p_user_id) then return 'ALREADY_LINKED'; end if;
  if exists (select 1 from xtal_private.prism_links where link_id = p_link_id) then return 'LINK_TAKEN'; end if;
  insert into xtal_private.prism_links (user_id, link_id, prism_username, key_enc)
    values (p_user_id, p_link_id, p_username, p_key_enc);
  return 'LINKED';
end $$;

-- The account's own link, for the server. key_enc never leaves the server.
create function public.server_prism_status(p_user_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('eligible', public.server_prism_eligible(p_user_id), 'link',
    (select jsonb_build_object('linkId', l.link_id, 'username', l.prism_username, 'active', l.active,
                               'checkedAt', l.checked_at, 'keyEnc', l.key_enc)
       from xtal_private.prism_links l where l.user_id = p_user_id))
$$;

-- Result of asking Prism about the key: still valid (and the current username) or 401.
create function public.server_prism_mark(p_user_id uuid, p_link_id text, p_active boolean, p_username text) returns void
language sql security definer set search_path = '' as $$
  update xtal_private.prism_links
     set active = p_active, checked_at = now(),
         prism_username = case when p_username is not null and length(p_username) between 1 and 64
                               then p_username else prism_username end
   where user_id = p_user_id and link_id = p_link_id
$$;

-- Removes the account's link and returns its encrypted key, so the server can tell Prism.
create function public.server_prism_unlink(p_user_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_enc text;
begin
  delete from xtal_private.prism_links where user_id = p_user_id returning key_enc into v_enc;
  return v_enc;
end $$;

create function public.server_prism_queue_add(p_key_enc text) returns void
language sql security definer set search_path = '' as $$
  insert into xtal_private.prism_unlink_queue (key_enc) values (p_key_enc)
$$;

create function public.server_prism_queue_take(p_limit integer) returns table (id bigint, key_enc text)
language sql security definer set search_path = '' as $$
  select q.id, q.key_enc from xtal_private.prism_unlink_queue q order by q.id limit least(greatest(p_limit, 1), 100)
$$;

-- Done (Prism confirmed, or the key is already gone there) deletes the entry; otherwise count the attempt.
-- After 30 failed daily attempts the entry is dropped: the key is useless to anyone without XTAL's server.
create function public.server_prism_queue_done(p_id bigint, p_ok boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_ok then
    delete from xtal_private.prism_unlink_queue where id = p_id;
  else
    update xtal_private.prism_unlink_queue set attempts = attempts + 1 where id = p_id;
    delete from xtal_private.prism_unlink_queue where id = p_id and attempts >= 30;
  end if;
end $$;

-- Erasure (admin_erase_player renames the profile) queues the Prism unlink and removes the link here.
create function xtal_private.prism_forget() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into xtal_private.prism_unlink_queue (key_enc)
    select key_enc from xtal_private.prism_links where user_id = new.user_id;
  delete from xtal_private.prism_links where user_id = new.user_id;
  delete from xtal_private.prism_link_pending where user_id = new.user_id;
  return null;
end $$;
create trigger profiles_prism_forget after update of username on public.profiles
  for each row when (old.username is distinct from new.username) execute function xtal_private.prism_forget();

do $$
declare f text;
begin
  foreach f in array array[
    'public.server_prism_eligible(uuid)', 'public.server_prism_start(uuid, text, text)',
    'public.server_prism_finish(uuid, text)', 'public.server_prism_save(uuid, text, text, text)',
    'public.server_prism_status(uuid)', 'public.server_prism_mark(uuid, text, boolean, text)',
    'public.server_prism_unlink(uuid)', 'public.server_prism_queue_add(text)',
    'public.server_prism_queue_take(integer)', 'public.server_prism_queue_done(bigint, boolean)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  revoke all on function xtal_private.prism_forget() from public, anon, authenticated, service_role;
end $$;
