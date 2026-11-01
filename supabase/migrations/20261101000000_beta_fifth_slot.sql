-- One more temporary beta account (slot 5), provisioned the same supported way as the first four.
-- Nothing about the beta cutoff, the launch schedule, access checks or cleanup changes: every one of those already
-- works per registry row (market_access_allowed, scrub_expired_beta and server_beta_cleanup_targets iterate all
-- rows with a user), so a fifth row is covered by them. This migration only
--   * widens the slot check from 1-4 to 1-5,
--   * lets the existing server_prepare_beta_slot prepare slot 5 (patched in place; the anchor must match once),
--   * adds a one-shot, resumable addition path guarded by a 256-bit operator token (digest only in the database),
--     used by /api/xtal/beta-add, because only a server that holds the Auth secret key can create the Auth user.
-- The new functions contain no launch instants on purpose: the cutoff is enforced by server_prepare_beta_slot and
-- on_auth_user_created, and the test clock shifter's count of 17 launch functions stays true.
do $$ declare n text;
begin
  select conname into n from pg_constraint
   where conrelid = 'xtal_private.beta_accounts'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%slot <= 4%';
  if n is null then raise exception 'unexpected beta_accounts slot check'; end if;
  execute format('alter table xtal_private.beta_accounts drop constraint %I', n);
end $$;
alter table xtal_private.beta_accounts add constraint beta_accounts_slot_check check (slot between 1 and 5);

do $$ declare d text; old text := $o$  if p_slot not between 1 and 4 or not xtal_private.username_valid(p_username)$o$;
begin
  select pg_get_functiondef('public.server_prepare_beta_slot(smallint,text,text)'::regprocedure) into d;
  if position(old in d) = 0 or position(old in substr(d, position(old in d) + 1)) > 0 then
    raise exception 'unexpected server_prepare_beta_slot body';
  end if;
  execute replace(d, old, $n$  if p_slot not between 1 and 5 or not xtal_private.username_valid(p_username)$n$);
end $$;

-- An operator inserts one row (the digest of a fresh 256-bit token, the slot and the username) before the call.
create table xtal_private.beta_additions (
  token_digest text primary key check (token_digest ~ '^[0-9a-f]{64}$'),
  slot smallint not null unique check (slot = 5),
  username text not null check (username ~ '^[a-z0-9_]{3,20}$'),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
alter table xtal_private.beta_additions enable row level security;
revoke all on table xtal_private.beta_additions from public, anon, authenticated, service_role;

create function public.server_beta_add_allowed(p_digest text, p_slot smallint, p_username text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from xtal_private.beta_additions a
                 where a.token_digest = p_digest and a.slot = p_slot and a.username = p_username)
$$;
create function public.server_beta_add_completed(p_digest text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from xtal_private.beta_additions a where a.token_digest = p_digest and a.completed_at is not null)
$$;
-- What the route needs to resume: has the Auth user been created for this registration, and is a login code set.
create function public.server_beta_slot_info(p_slot smallint, p_username text, p_token_digest text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_build_object('user_id', b.user_id, 'login_set', b.login_code_digest is not null)
                     from xtal_private.beta_accounts b
                    where b.slot = p_slot and b.username = p_username and b.token_digest = p_token_digest
                      and b.user_id is not null and b.scrubbed_at is null),
                  jsonb_build_object('user_id', null, 'login_set', false))
$$;
-- Sets the code digest once. The same digest again is fine (a retry); a different one is refused, never overwritten.
create function public.server_beta_set_login_code(p_slot smallint, p_username text, p_digest text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v xtal_private.beta_accounts%rowtype;
begin
  if p_digest !~ '^[0-9a-f]{64}$' then return false; end if;
  select * into v from xtal_private.beta_accounts where slot = p_slot and username = p_username
     and user_id is not null and scrubbed_at is null for update;
  if not found then return false; end if;
  if v.login_code_digest is null then
    update xtal_private.beta_accounts set login_code_digest = p_digest where slot = p_slot;
    return true;
  end if;
  return v.login_code_digest = p_digest;
end $$;
create function public.server_beta_add_finish(p_digest text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare a xtal_private.beta_additions%rowtype;
begin
  select * into a from xtal_private.beta_additions where token_digest = p_digest for update;
  if not found then return false; end if;
  if a.completed_at is not null then return true; end if;
  if not exists (select 1 from xtal_private.beta_accounts b where b.slot = a.slot and b.username = a.username
                  and b.user_id is not null and b.login_code_digest is not null and b.scrubbed_at is null) then
    return false;
  end if;
  update xtal_private.beta_additions set completed_at = clock_timestamp() where token_digest = p_digest;
  return true;
end $$;
revoke all on function public.server_beta_add_allowed(text, smallint, text) from public, anon, authenticated, service_role;
revoke all on function public.server_beta_add_completed(text) from public, anon, authenticated, service_role;
revoke all on function public.server_beta_slot_info(smallint, text, text) from public, anon, authenticated, service_role;
revoke all on function public.server_beta_set_login_code(smallint, text, text) from public, anon, authenticated, service_role;
revoke all on function public.server_beta_add_finish(text) from public, anon, authenticated, service_role;
grant execute on function public.server_beta_add_allowed(text, smallint, text) to service_role;
grant execute on function public.server_beta_add_completed(text) to service_role;
grant execute on function public.server_beta_slot_info(smallint, text, text) to service_role;
grant execute on function public.server_beta_set_login_code(smallint, text, text) to service_role;
grant execute on function public.server_beta_add_finish(text) to service_role;
notify pgrst, 'reload schema';
