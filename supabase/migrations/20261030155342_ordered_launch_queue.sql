-- Persistent ordered entry. All timestamps are database-authoritative.
create table xtal_private.launch_queue (
  queue_no bigint generated always as identity primary key,
  user_id uuid not null unique references public.profiles(user_id),
  enrolled_at timestamptz not null default now(),
  admitted_at timestamptz
);
alter table xtal_private.launch_queue enable row level security;
revoke all on xtal_private.launch_queue from public, anon, authenticated, service_role;
revoke all on sequence xtal_private.launch_queue_queue_no_seq from public, anon, authenticated, service_role;

create function xtal_private.enroll_launch_player(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- Serialize enrollment through commit: no later transaction can overtake an uncommitted signup.
  perform pg_advisory_xact_lock(820243776011);
  insert into xtal_private.launch_queue(user_id) values(p_user_id) on conflict(user_id) do nothing;
end $$;
revoke all on function xtal_private.enroll_launch_player(uuid) from public, anon, authenticated, service_role;

create function xtal_private.enqueue_new_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform xtal_private.enroll_launch_player(new.user_id);
  return new;
end $$;
revoke all on function xtal_private.enqueue_new_profile() from public, anon, authenticated, service_role;
create trigger launch_queue_on_profile after insert on public.profiles
for each row execute function xtal_private.enqueue_new_profile();

create function public.market_access_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and now() >= timestamptz '2026-11-02 15:00:00+00'
    and exists(select 1 from auth.sessions s where s.id::text = (auth.jwt()->>'session_id') and s.user_id = auth.uid())
    and exists(select 1 from xtal_private.launch_queue q where q.user_id = auth.uid() and q.admitted_at is not null)
$$;
revoke all on function public.market_access_allowed() from public, anon, authenticated, service_role;
grant execute on function public.market_access_allowed() to authenticated;

create function public.launch_queue_status() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_no bigint; v_admitted timestamptz; v_position bigint; v_ahead bigint;
begin
  if v_uid is null or not exists (select 1 from auth.sessions s where s.id::text = (auth.jwt()->>'session_id') and s.user_id = v_uid) then
    perform xtal_private.raise_code('NOT_AUTHENTICATED');
  end if;
  if not exists (select 1 from public.profiles where user_id = v_uid) then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;
  perform xtal_private.enroll_launch_player(v_uid);
  select queue_no, admitted_at into v_no, v_admitted from xtal_private.launch_queue where user_id = v_uid;
  select count(*) into v_position from xtal_private.launch_queue where queue_no <= v_no;
  select count(*) into v_ahead from xtal_private.launch_queue where queue_no < v_no and admitted_at is null;
  return jsonb_build_object('position', v_position, 'ahead', v_ahead,
    'admitted', v_admitted is not null and now() >= timestamptz '2026-11-02 15:00:00+00',
    'server_time', now(), 'launch_at', timestamptz '2026-11-02 15:00:00+00');
end $$;
revoke all on function public.launch_queue_status() from public, anon, authenticated, service_role;
grant execute on function public.launch_queue_status() to authenticated;

create function xtal_private.admit_launch_batch() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  if now() < timestamptz '2026-11-02 15:00:00+00' then return 0; end if;
  -- Ensure concurrent or duplicate schedulers cannot exceed a batch per minute.
  perform pg_advisory_xact_lock(820243776012);
  if exists(select 1 from xtal_private.launch_queue where admitted_at >= date_trunc('minute', now())) then return 0; end if;
  with next_batch as (
    select queue_no from xtal_private.launch_queue where admitted_at is null order by queue_no limit 100 for update
  ) update xtal_private.launch_queue q set admitted_at = now() from next_batch b where q.queue_no = b.queue_no;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function xtal_private.admit_launch_batch() from public, anon, authenticated, service_role;
select cron.schedule('xtal_launch_queue_admit', '* * * * *', 'select xtal_private.admit_launch_batch()');

-- Apply the same gate to direct table reads, not just Next.js routes.
do $$ declare t text; begin
  foreach t in array array['wallets','holdings','ledger','leaderboard_history','seasons','tickers'] loop
    execute format('create policy launch_access on public.%I as restrictive for select to authenticated using ((select public.market_access_allowed()))', t);
  end loop;
end $$;

-- Preserve each existing RPC signature while enforcing the gate before its original body.
-- Moving the original to the unexposed private schema preserves its implementation and ACL.
do $$
declare r record; v_params text; v_call text; v_body text; v_wrapper text; v_count integer := 0;
begin
  for r in
    select p.oid, p.proname, p.pronargs, p.proretset,
           pg_get_function_identity_arguments(p.oid) identity_args,
           pg_get_function_arguments(p.oid) args,
           pg_get_function_result(p.oid) result
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = any(array[
       'get_snapshot','get_market','get_chart','get_ticks','get_candles','get_leaderboard',
       'get_seasons','get_profile','get_my_trades','quote_trade','execute_trade'])
       and has_function_privilege('authenticated', p.oid, 'EXECUTE')
  loop
    v_count := v_count + 1;
    select coalesce(string_agg('$' || x::text, ', ' order by x), '') into v_params from generate_series(1,r.pronargs) x;
    execute format('alter function public.%I(%s) set schema xtal_private', r.proname, r.identity_args);
    execute format('alter function xtal_private.%I(%s) rename to %I', r.proname, r.identity_args, 'launch_inner_' || r.proname);
    execute format('revoke all on function xtal_private.%I(%s) from public, anon, authenticated, service_role', 'launch_inner_' || r.proname, r.identity_args);
    v_call := format('xtal_private.%I(%s)', 'launch_inner_' || r.proname, v_params);
    v_body := case when r.proretset then 'return query select * from ' || v_call || ';' else 'return ' || v_call || ';' end;
    v_wrapper := format('create function public.%I(%s) returns %s language plpgsql security definer set search_path = '''' as $body$ begin if not public.market_access_allowed() then perform xtal_private.raise_code(''SEASON_CLOSED''); end if; %s end $body$', r.proname, r.args, r.result, v_body);
    execute v_wrapper;
    execute format('revoke all on function public.%I(%s) from public, anon, authenticated, service_role', r.proname, r.identity_args);
    execute format('grant execute on function public.%I(%s) to authenticated', r.proname, r.identity_args);
  end loop;
  if v_count <> 11 then raise exception 'unexpected player function count: %', v_count; end if;
end $$;

-- Refresh the Data API schema cache after commit.
notify pgrst, 'reload schema';
