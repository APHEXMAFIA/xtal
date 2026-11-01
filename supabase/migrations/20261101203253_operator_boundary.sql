-- Prepared locally only. Default disabled; no identity or factor is provisioned here.
begin;
create table xtal_private.operator_identity (
  singleton boolean primary key default true check(singleton),
  user_id uuid unique references auth.users(id) deferrable initially deferred,
  factor_id uuid,
  enabled boolean not null default false,
  bootstrap_digest text check(bootstrap_digest ~ '^[0-9a-f]{64}$'),
  bootstrap_expires_at timestamptz,
  check(not enabled or (user_id is not null and factor_id is not null)),
  check((bootstrap_digest is null) = (bootstrap_expires_at is null))
);
create table xtal_private.operator_sessions (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  last_seen_at timestamptz not null default clock_timestamp(),
  revoked_at timestamptz,
  reads_at timestamptz not null default clock_timestamp(),
  reads_count integer not null default 0
);
create table xtal_private.operator_audit (
  id bigint generated always as identity primary key,
  operator_id uuid,
  session_id uuid,
  occurred_at timestamptz not null default clock_timestamp(),
  operation_id uuid not null default extensions.gen_random_uuid(),
  action text not null check(action in ('provisioned','inspection','denied','authentication_attempt')),
  outcome text not null check(outcome in ('success','denied','attempted'))
);
create table xtal_private.operator_attempts (
  bucket text primary key check(length(bucket) <= 80),
  started_at timestamptz not null,
  attempts integer not null check(attempts > 0)
);
alter table xtal_private.operator_identity enable row level security;
alter table xtal_private.operator_sessions enable row level security;
alter table xtal_private.operator_audit enable row level security;
alter table xtal_private.operator_attempts enable row level security;
revoke all on xtal_private.operator_identity, xtal_private.operator_sessions,
 xtal_private.operator_audit, xtal_private.operator_attempts from public, anon, authenticated, service_role;

insert into xtal_private.operator_identity(singleton) values(true);

-- A random 256-bit one-use provisioning secret must match an owner-prepared
-- digest. This is a bearer bootstrap capability, not metadata authorization.
create function xtal_private.operator_bootstrap() returns trigger
language plpgsql security definer set search_path = '' as $$
declare token text := new.raw_user_meta_data ->> 'xtal_operator_bootstrap';
begin
  if tg_op = 'UPDATE' then
    new.raw_user_meta_data := new.raw_user_meta_data - 'xtal_operator_bootstrap';
    return new;
  end if;
  if token is null then return new; end if;
  if token !~ '^[0-9a-f]{64}$' then raise exception 'JOIN_REJECTED'; end if;
  update xtal_private.operator_identity set user_id = new.id,
    bootstrap_digest = null, bootstrap_expires_at = null
    where singleton and user_id is null and not enabled
      and bootstrap_expires_at > clock_timestamp()
      and bootstrap_digest = encode(extensions.digest(token, 'sha256'), 'hex');
  if not found then raise exception 'JOIN_REJECTED'; end if;
  new.raw_app_meta_data := new.raw_app_meta_data - 'xtal_operator_bootstrap';
  new.raw_user_meta_data := '{}'::jsonb;
  insert into xtal_private.operator_audit(operator_id,action,outcome) values(new.id,'provisioned','success');
  return new;
end $$;
revoke all on function xtal_private.operator_bootstrap() from public, anon, authenticated, service_role;
create trigger xtal_operator_bootstrap before insert or update of raw_user_meta_data on auth.users
for each row execute function xtal_private.operator_bootstrap();

-- Preserve the current join implementation verbatim except the protected identity bypass.
-- Fail the migration if that implementation has drifted beyond the expected shape.
do $$
declare source text := pg_get_functiondef('xtal_private.on_auth_user_created()'::regprocedure);
begin
  if source not like E'%begin\n%' then raise exception 'OPERATOR_JOIN_REVIEW_REQUIRED'; end if;
  source := regexp_replace(source, E'begin\n', E'begin\n  if exists(select 1 from xtal_private.operator_identity where user_id = new.id) then return new; end if;\n');
  execute source;
end $$;

-- Defense in depth against future profile/queue/grant code enrolling the operator.
create function xtal_private.operator_no_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select 1 from xtal_private.operator_identity where user_id = new.user_id) then
    raise exception 'NOT_A_PLAYER';
  end if;
  return new;
end $$;
revoke all on function xtal_private.operator_no_profile() from public, anon, authenticated, service_role;
create trigger operator_no_profile before insert or update of user_id on public.profiles
for each row execute function xtal_private.operator_no_profile();

-- AAL2 is not freshness. Both the live session and its pinned verified factor
-- must still exist. The live Auth MFA record is used only to open a short session.
create function xtal_private.operator_authorized() returns boolean
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); sid uuid; s auth.sessions%rowtype; o xtal_private.operator_identity%rowtype;
  active xtal_private.operator_sessions%rowtype; t timestamptz := clock_timestamp();
begin
  begin sid := (auth.jwt()->>'session_id')::uuid; exception when invalid_text_representation then return false; end;
  if uid is null or sid is null or auth.jwt()->>'aal' is distinct from 'aal2' then return false; end if;
  select * into o from xtal_private.operator_identity where singleton for share;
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
revoke all on function xtal_private.operator_authorized() from public, anon, authenticated, service_role;

-- Persistent global limiter, shared across server instances. Unknown or spoofed
-- network identifiers cannot allocate unbounded rows; only four fixed buckets.
create function public.server_operator_attempt(p_kind text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare n integer; t timestamptz := clock_timestamp(); lim integer;
begin
  lim := case p_kind when 'signin' then 10 when 'mfa' then 10 else 0 end;
  if lim=0 then return false; end if;
  insert into xtal_private.operator_attempts(bucket,started_at,attempts) values(p_kind,t,1)
  on conflict(bucket) do update set attempts=case when operator_attempts.started_at <= t-interval '5 minutes' then 1 else least(operator_attempts.attempts+1,1000000) end,
    started_at=case when operator_attempts.started_at <= t-interval '5 minutes' then t else operator_attempts.started_at end
  returning attempts into n;
  if n=1 or n=lim+1 then
    insert into xtal_private.operator_audit(action,outcome) values(case when n=1 then 'authentication_attempt' else 'denied' end,case when n=1 then 'attempted' else 'denied' end);
  end if;
  return n <= lim;
end $$;
revoke all on function public.server_operator_attempt(text) from public,anon,authenticated,service_role;
grant execute on function public.server_operator_attempt(text) to service_role;

-- Server uses this only after password verification; it returns no player data.
create function public.server_operator_factor(p_user_id uuid) returns uuid
language sql security definer set search_path = '' as $$
  select o.factor_id from xtal_private.operator_identity o join auth.mfa_factors f on f.id=o.factor_id
  where o.enabled and o.user_id=p_user_id and f.user_id=p_user_id and f.status='verified' and f.factor_type='totp'
$$;
revoke all on function public.server_operator_factor(uuid) from public,anon,authenticated,service_role;
grant execute on function public.server_operator_factor(uuid) to service_role;

-- Read-only, bounded DTO. Monetary values remain integer strings. No tokens,
-- internal authentication addresses, invitation codes or private identifiers.
create function public.operator_inspect(p_search text default '', p_offset integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb; season bigint;
begin
  if not xtal_private.operator_authorized() then
    -- Persist denied attempts at most once a minute per fixed category, even when the
    -- authorization result is denied. Returning a result avoids transaction rollback.
    insert into xtal_private.operator_attempts(bucket,started_at,attempts)
      values(case when exists(select 1 from xtal_private.operator_identity where user_id=auth.uid()) then 'denied-operator' else 'denied-other' end,clock_timestamp(),1)
      on conflict(bucket) do update set started_at=excluded.started_at,attempts=1
        where operator_attempts.started_at < clock_timestamp()-interval '1 minute';
    if found then
      insert into xtal_private.operator_audit(operator_id,action,outcome)
        values(case when exists(select 1 from xtal_private.operator_identity where user_id=auth.uid()) then auth.uid() else null end,'denied','denied');
    end if;
    return jsonb_build_object('error','OPERATOR_DENIED');
  end if;
  if p_search is null or length(p_search)>20 or p_offset is null or p_offset<0 or p_offset>1000 then
    return jsonb_build_object('error','INVALID_REQUEST');
  end if;
  select id into season from public.seasons where status='open';
  select jsonb_build_object('observed_at',clock_timestamp(),'players',coalesce(jsonb_agg(x.row order by x.username),'[]'::jsonb)) into result
  from (
    select pr.username, jsonb_build_object('username',pr.username,
      'status',case when pr.suspended_at is null then 'active' else 'suspended' end,
      'cash',w.cash::text,'net_worth',st.net_worth::text,'rank',st.rank::text,'return_bps',st.pct_return_bps::text,
      'queue',case when q.admitted_at is not null then 'admitted' when q.queue_no is not null then 'queued' else 'not enrolled' end,
      'holdings',coalesce((select jsonb_agg(jsonb_build_object('ticker',t.symbol,'coins',h.coins::text,
        'value',xtal_private.liquidation_value(p.cash,p.coins,h.coins)::text) order by t.symbol)
        from public.holdings h join public.tickers t on t.id=h.ticker_id join public.pools p on p.ticker_id=t.id
        where h.user_id=pr.user_id and p.season_id=season),'[]'::jsonb),
      'trades',coalesce((select jsonb_agg(z.row order by z.id desc) from
        (select l.id,jsonb_build_object('receipt',l.id::text,'ticker',t.symbol,'side',l.type,'time',l.created_at) as row
        from public.ledger l join public.tickers t on t.id=l.ticker_id
        where l.user_id=pr.user_id and l.season_id=season and l.type in ('buy','sell') order by l.id desc limit 20) z),'[]'::jsonb)) as row
    from public.profiles pr left join public.wallets w on w.user_id=pr.user_id and w.season_id=season
    left join xtal_private.launch_queue q on q.user_id=pr.user_id
    left join xtal_private.season_standings(season) st on st.user_id=pr.user_id
    where position(lower(p_search) in pr.username)>0 order by pr.username limit 25 offset p_offset
  ) x;
  result := result || jsonb_build_object('engine',case when (select engine_enabled from xtal_private.engine_config where id) then 'enabled' else 'disabled' end,
    'trading',case when (select value from public.config where key='TRADING_HALTED')=1 then 'halted' else 'enabled' end,
    'admission','See per-player admission state','jobs','Not verified','invariants','Not run','backup','Not verified');
  insert into xtal_private.operator_audit(operator_id,session_id,action,outcome)
    values(auth.uid(),(auth.jwt()->>'session_id')::uuid,'inspection','success');
  return result;
end $$;
revoke all on function public.operator_inspect(text,integer) from public,anon,authenticated,service_role;
grant execute on function public.operator_inspect(text,integer) to authenticated;
commit;
