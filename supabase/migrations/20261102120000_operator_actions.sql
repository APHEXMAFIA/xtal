-- Owner-only operator actions. Off unless the operator identity is enabled.
-- Clients cannot write economy tables; these SECURITY DEFINER functions check
-- the caller and record an audit row. Balance changes are paired transfers.
begin;

alter table public.ledger add column transfer_id uuid;
alter table public.ledger drop constraint ledger_type_check;
alter table public.ledger add constraint ledger_type_check
  check (type in ('grant', 'seed', 'buy', 'sell', 'rotation', 'engine', 'engine_catchup', 'transfer'));
alter table public.ledger drop constraint ledger_shape;
alter table public.ledger add constraint ledger_shape check (case type
  when 'grant' then user_id is not null and ticker_id is null and transfer_id is null and cash_delta > 0
                    and coin_delta = 0 and fee = 0 and pool_cash_delta = 0 and pool_coin_delta = 0
  when 'seed' then user_id is null and ticker_id is not null and transfer_id is null and cash_delta = 0
                    and coin_delta = 0 and fee = 0 and pool_cash_delta > 0 and pool_coin_delta > 0
  when 'buy' then user_id is not null and ticker_id is not null and transfer_id is null and cash_delta < 0
                    and coin_delta > 0 and pool_cash_delta = -cash_delta - fee and pool_coin_delta = -coin_delta
  when 'sell' then user_id is not null and ticker_id is not null and transfer_id is null and cash_delta > 0
                    and coin_delta < 0 and pool_cash_delta = -(cash_delta + fee) and pool_coin_delta = -coin_delta
  when 'rotation' then user_id is null and ticker_id is not null and transfer_id is null and cash_delta = 0
                    and coin_delta = 0 and fee = 0 and pool_cash_delta <> 0 and pool_coin_delta = 0
  when 'transfer' then user_id is not null and ticker_id is null and transfer_id is not null and cash_delta <> 0
                    and coin_delta = 0 and fee = 0 and pool_cash_delta = 0 and pool_coin_delta = 0
                    and step_no is null and jump_idx is null
  else user_id is null and ticker_id is not null and transfer_id is null and cash_delta = 0
       and coin_delta = 0 and fee = 0 and pool_cash_delta <> 0 and pool_coin_delta = 0
       and step_no is not null and jump_idx is not null
end);
create index ledger_transfer_pair on public.ledger (transfer_id) where type = 'transfer';

-- A transfer is one pair of equal and opposite cash rows. Anything else is a broken economy.
do $$
declare d text;
  anchor text := $old$  )
  select coalesce(jsonb_agg(v), '[]'::jsonb) from ($old$;
  tail text := $old$union all select v from v_engine_steps union all select v from v_rot_net$old$;
begin
  select pg_get_functiondef('xtal_private.check_invariants()'::regprocedure) into d;
  if position(anchor in d) = 0 or position(anchor in substr(d, position(anchor in d) + char_length(anchor))) > 0
     or position(tail in d) = 0 or position(tail in substr(d, position(tail in d) + char_length(tail))) > 0
     or position('v_transfer_pairs' in d) > 0 then
    raise exception 'unexpected check_invariants body';
  end if;
  d := replace(d, anchor, $new$  ),
  v_transfer_pairs as (
    select jsonb_build_object('check', 'transfer_pair', 'transfer_id', transfer_id::text,
             'sum', sum(cash_delta)::text, 'rows', count(*)::text) as v
      from public.ledger
     where type = 'transfer'
     group by transfer_id
    having sum(cash_delta) <> 0 or count(*) <> 2
  )
  select coalesce(jsonb_agg(v), '[]'::jsonb) from ($new$);
  d := replace(d, tail, tail || $new$
    union all select v from v_transfer_pairs$new$);
  execute d;
end $$;

alter table xtal_private.operator_audit add column detail jsonb not null default '{}'::jsonb;
do $$
declare r record;
begin
  for r in
    select con.conname
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace nsp on nsp.oid = rel.relnamespace
     where nsp.nspname = 'xtal_private' and rel.relname = 'operator_audit' and con.contype = 'c'
  loop
    execute format('alter table xtal_private.operator_audit drop constraint %I', r.conname);
  end loop;
end $$;
alter table xtal_private.operator_audit add constraint operator_audit_action_check
  check (action in ('provisioned','inspection','denied','authentication_attempt',
    'pause_trading','resume_trading','suspend_player','unsuspend_player',
    'revoke_invite','generate_invites','acknowledge_alert','adjust_balance'));
alter table xtal_private.operator_audit add constraint operator_audit_outcome_check
  check (outcome in ('success','denied','attempted','prepared','refused','replayed'));

create table xtal_private.operator_intents (
  operation_id uuid primary key,
  operator_id uuid not null,
  session_id uuid not null,
  action text not null check (action in ('pause_trading','resume_trading','suspend_player','unsuspend_player',
    'revoke_invite','generate_invites','acknowledge_alert','adjust_balance')),
  payload jsonb not null,
  reason text not null check (char_length(reason) between 3 and 200),
  preview jsonb not null,
  result jsonb,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);
alter table xtal_private.operator_intents enable row level security;
revoke all on xtal_private.operator_intents from public, anon, authenticated, service_role;
create index operator_intents_open on xtal_private.operator_intents (session_id) where consumed_at is null;

-- Same session rules as inspection. Mutations do not consume the read budget,
-- so an operator who has been reading can still pause trading.
create function xtal_private.operator_gate(p_count_read boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); sid uuid; s auth.sessions%rowtype; o xtal_private.operator_identity%rowtype;
  active xtal_private.operator_sessions%rowtype; t timestamptz := clock_timestamp();
begin
  begin sid := (auth.jwt()->>'session_id')::uuid; exception when invalid_text_representation then return false; end;
  if uid is null or sid is null or auth.jwt()->>'aal' is distinct from 'aal2' then return false; end if;
  select * into o from xtal_private.operator_identity where singleton for share;
  if not found or not o.enabled or o.user_id is distinct from uid then return false; end if;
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
  if p_count_read then
    if active.reads_at <= t - interval '1 minute' then
      update xtal_private.operator_sessions set reads_at = t, reads_count = 0 where session_id = sid;
    elsif active.reads_count >= 30 then
      return false;
    end if;
    update xtal_private.operator_sessions set last_seen_at = t, reads_count = reads_count + 1 where session_id = sid;
  else
    update xtal_private.operator_sessions set last_seen_at = t where session_id = sid;
  end if;
  return true;
end $$;
revoke all on function xtal_private.operator_gate(boolean) from public, anon, authenticated, service_role;

create or replace function xtal_private.operator_authorized() returns boolean
language sql security definer set search_path = '' as $$
  select xtal_private.operator_gate(true)
$$;

create function xtal_private.operator_reason(p_reason text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_reason is null then null
    when char_length(btrim(p_reason)) < 3 or char_length(btrim(p_reason)) > 200 then null
    when btrim(p_reason) ~ '[[:cntrl:]]' then null
    else btrim(p_reason)
  end
$$;
revoke all on function xtal_private.operator_reason(text) from public, anon, authenticated, service_role;

create function xtal_private.operator_canonical(p_action text, p_payload jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare v_keys text[] := array(select jsonb_object_keys(p_payload) order by 1); v_count numeric; v_amount text;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then return null; end if;
  if p_action in ('pause_trading','resume_trading') then
    if cardinality(v_keys) <> 0 then return null; end if;
    return '{}'::jsonb;
  elsif p_action in ('suspend_player','unsuspend_player') then
    if v_keys <> array['username']::text[] or jsonb_typeof(p_payload->'username') <> 'string'
      or (p_payload->>'username') !~ '^[a-z0-9_]{3,20}$' then return null; end if;
    return jsonb_build_object('username', p_payload->>'username');
  elsif p_action = 'revoke_invite' then
    if v_keys <> array['code']::text[] or jsonb_typeof(p_payload->'code') <> 'string'
      or (p_payload->>'code') !~ '^[A-HJ-NP-Z2-9]{8}$' then return null; end if;
    return jsonb_build_object('code', p_payload->>'code');
  elsif p_action = 'generate_invites' then
    if v_keys <> array['batch','count']::text[] or jsonb_typeof(p_payload->'batch') <> 'string'
      or jsonb_typeof(p_payload->'count') <> 'number' or (p_payload->>'batch') !~ '^[A-Za-z0-9_-]{1,40}$' then return null; end if;
    v_count := (p_payload->>'count')::numeric;
    if v_count <> trunc(v_count) or v_count < 1 or v_count > 20 then return null; end if;
    return jsonb_build_object('batch', p_payload->>'batch', 'count', v_count::int);
  elsif p_action = 'acknowledge_alert' then
    if v_keys <> array['id']::text[] or jsonb_typeof(p_payload->'id') <> 'string'
      or (p_payload->>'id') !~ '^[1-9][0-9]{0,18}$' or (p_payload->>'id')::numeric > 9223372036854775807 then return null; end if;
    return jsonb_build_object('id', p_payload->>'id');
  elsif p_action = 'adjust_balance' then
    if v_keys <> array['amount','from','to']::text[] then return null; end if;
    if jsonb_typeof(p_payload->'amount') <> 'string' or jsonb_typeof(p_payload->'from') <> 'string'
      or jsonb_typeof(p_payload->'to') <> 'string' then return null; end if;
    v_amount := p_payload->>'amount';
    if v_amount !~ '^[1-9][0-9]{0,18}$' or v_amount::numeric > 9223372036854775807 then return null; end if;
    if (p_payload->>'from') !~ '^[a-z0-9_]{3,20}$' or (p_payload->>'to') !~ '^[a-z0-9_]{3,20}$'
      or (p_payload->>'from') = (p_payload->>'to') then return null; end if;
    return jsonb_build_object('amount', v_amount, 'from', p_payload->>'from', 'to', p_payload->>'to');
  end if;
  return null;
end $$;
revoke all on function xtal_private.operator_canonical(text, jsonb) from public, anon, authenticated, service_role;

create function xtal_private.operator_invariant_names() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(distinct item->>'check'), '[]'::jsonb)
    from jsonb_array_elements(xtal_private.check_invariants()) item
$$;
revoke all on function xtal_private.operator_invariant_names() from public, anon, authenticated, service_role;

create function xtal_private.operator_audit_detail(p_action text, p_payload jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_action = 'revoke_invite' then
    return jsonb_build_object('code_fingerprint', left(encode(extensions.digest(p_payload->>'code', 'sha256'), 'hex'), 16));
  elsif p_action = 'generate_invites' then
    return jsonb_build_object('batch', p_payload->>'batch', 'count', p_payload->'count');
  elsif p_action in ('adjust_balance','acknowledge_alert','suspend_player','unsuspend_player') then
    return p_payload;
  end if;
  return '{}'::jsonb;
end $$;
revoke all on function xtal_private.operator_audit_detail(text, jsonb) from public, anon, authenticated, service_role;

create function xtal_private.operator_audit_write(p_action text, p_outcome text, p_detail jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare sid uuid; v_action text := p_action;
begin
  if v_action not in ('provisioned','inspection','denied','authentication_attempt','pause_trading','resume_trading',
    'suspend_player','unsuspend_player','revoke_invite','generate_invites','acknowledge_alert','adjust_balance') then
    v_action := 'denied';
  end if;
  begin sid := nullif(auth.jwt()->>'session_id', '')::uuid; exception when invalid_text_representation then sid := null; end;
  insert into xtal_private.operator_audit(operator_id, session_id, action, outcome, detail)
  values (
    case when exists(select 1 from xtal_private.operator_identity where user_id = auth.uid()) then auth.uid() else null end,
    sid, v_action, p_outcome, coalesce(p_detail, '{}'::jsonb));
end $$;
revoke all on function xtal_private.operator_audit_write(text, text, jsonb) from public, anon, authenticated, service_role;

create function xtal_private.operator_deny(p_action text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_action text := case when p_action in ('pause_trading','resume_trading','suspend_player','unsuspend_player',
  'revoke_invite','generate_invites','acknowledge_alert','adjust_balance') then p_action else 'denied' end;
begin
  if exists(select 1 from xtal_private.operator_identity where user_id = auth.uid()) then
    perform xtal_private.operator_audit_write(v_action, 'denied', jsonb_build_object('stage','authorization'));
  else
    insert into xtal_private.operator_attempts(bucket, started_at, attempts)
      values('denied-action', clock_timestamp(), 1)
      on conflict(bucket) do update set started_at = excluded.started_at, attempts = 1
        where operator_attempts.started_at < clock_timestamp() - interval '1 minute';
    if found then
      perform xtal_private.operator_audit_write(v_action, 'denied', jsonb_build_object('stage','authorization'));
    end if;
  end if;
  return jsonb_build_object('error','OPERATOR_DENIED');
end $$;
revoke all on function xtal_private.operator_deny(text) from public, anon, authenticated, service_role;

create function xtal_private.operator_effect(p_action text, p_payload jsonb, p_reason text, p_commit boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid; v_suspended boolean; v_code text; v_used boolean; v_revoked boolean; v_count integer; v_batch text;
  v_codes jsonb := '[]'::jsonb; v_try integer; v_n integer; v_byte integer; v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_id bigint; v_kind text; v_created timestamptz; v_acked boolean; v_note text;
  v_from text; v_to text; v_amount bigint; v_season bigint; v_from_id uuid; v_to_id uuid;
  v_from_cash bigint; v_to_cash bigint; v_tid uuid; v_checks jsonb; v_message text;
begin
  if not xtal_private.operator_gate(false) then
    return xtal_private.operator_deny(p_action);
  end if;
  if p_action = 'pause_trading' then
    if p_commit then perform pg_advisory_xact_lock(xtal_private.season_lock_key());
    else perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key()); end if;
    if p_commit then
      update public.config set value = 1, updated_at = clock_timestamp() where key = 'TRADING_HALTED';
    end if;
    return jsonb_build_object('trading','halted');
  elsif p_action = 'resume_trading' then
    if p_commit then perform pg_advisory_xact_lock(xtal_private.season_lock_key());
    else perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key()); end if;
    perform 1 from public.config where key = 'TRADING_HALTED' for update;
    v_checks := xtal_private.operator_invariant_names();
    if jsonb_array_length(v_checks) > 0 then
      return jsonb_build_object('error','INVARIANTS_BLOCK','checks', v_checks);
    end if;
    if p_commit then
      begin
        update public.config set value = 0, updated_at = clock_timestamp() where key = 'TRADING_HALTED';
        if jsonb_array_length(xtal_private.operator_invariant_names()) > 0 then
          raise exception 'INVARIANT_BROKEN';
        end if;
      exception when raise_exception then
        if sqlerrm is distinct from 'INVARIANT_BROKEN' then raise; end if;
        return jsonb_build_object('error','INVARIANTS_BLOCK');
      end;
    end if;
    return jsonb_build_object('trading','enabled');
  elsif p_action in ('suspend_player','unsuspend_player') then
    select user_id, suspended_at is not null into v_uid, v_suspended
      from public.profiles where username = p_payload->>'username';
    if not found then return jsonb_build_object('error','PLAYER_NOT_FOUND'); end if;
    if p_action = 'suspend_player' then
      if v_suspended then return jsonb_build_object('error','ALREADY_SUSPENDED'); end if;
      if p_commit then
        update public.profiles set suspended_at = clock_timestamp(), suspended_note = p_reason where user_id = v_uid;
      end if;
      return jsonb_build_object('username', p_payload->>'username', 'status', 'suspended');
    end if;
    if not v_suspended then return jsonb_build_object('error','NOT_SUSPENDED'); end if;
    if p_commit then
      update public.profiles set suspended_at = null, suspended_note = null where user_id = v_uid;
    end if;
    return jsonb_build_object('username', p_payload->>'username', 'status', 'active');
  elsif p_action = 'revoke_invite' then
    v_code := p_payload->>'code';
    select used_by is not null, revoked_at is not null into v_used, v_revoked
      from public.invite_codes where code = v_code for update;
    if not found then return jsonb_build_object('error','CODE_NOT_FOUND'); end if;
    if v_used then return jsonb_build_object('error','CODE_USED'); end if;
    if v_revoked then return jsonb_build_object('error','ALREADY_REVOKED'); end if;
    if p_commit then
      update public.invite_codes set revoked_at = clock_timestamp() where code = v_code;
    end if;
    return jsonb_build_object('code_hint', repeat('*', 4) || right(v_code, 4), 'status', 'revoked');
  elsif p_action = 'generate_invites' then
    v_count := (p_payload->>'count')::integer;
    v_batch := p_payload->>'batch';
    if exists(select 1 from public.invite_codes where batch = v_batch) then
      return jsonb_build_object('error','BATCH_EXISTS');
    end if;
    if not p_commit then
      return jsonb_build_object('count', v_count, 'batch', v_batch);
    end if;
    for v_n in 1..v_count loop
      v_try := 0;
      loop
        v_try := v_try + 1;
        if v_try > 50 then return jsonb_build_object('error','TRY_LATER'); end if;
        v_code := '';
        for v_byte in 1..8 loop
          v_code := v_code || substr(v_alphabet, 1 + (get_byte(extensions.gen_random_bytes(1), 0) % 32), 1);
        end loop;
        exit when not exists(select 1 from public.invite_codes where code = v_code)
          and not exists(select 1 from jsonb_array_elements_text(v_codes) existing where existing = v_code);
      end loop;
      v_codes := v_codes || jsonb_build_array(v_code);
    end loop;
    insert into public.invite_codes(code, batch)
    select existing, v_batch from jsonb_array_elements_text(v_codes) existing;
    return jsonb_build_object('count', v_count, 'batch', v_batch, 'codes', v_codes);
  elsif p_action = 'acknowledge_alert' then
    v_id := (p_payload->>'id')::bigint;
    select kind, created_at, acknowledged_at is not null,
           case
             when detail ? 'message' and jsonb_typeof(detail->'message') = 'string' then left(detail->>'message', 160)
             when detail ? 'job' then left(coalesce(detail->>'job', '') || ' ' || coalesce(detail->>'message', ''), 160)
             when detail ? 'violations' then left((
               select string_agg(distinct item->>'check', ', ') from jsonb_array_elements(detail->'violations') item
             ), 160)
             else null
           end
      into v_kind, v_created, v_acked, v_message
      from xtal_private.admin_alerts where id = v_id for update;
    if not found then return jsonb_build_object('error','ALERT_NOT_FOUND'); end if;
    if v_acked then return jsonb_build_object('error','ALREADY_ACKNOWLEDGED'); end if;
    if p_commit then
      update xtal_private.admin_alerts set acknowledged_at = clock_timestamp() where id = v_id;
    end if;
    return jsonb_build_object('id', v_id::text, 'kind', v_kind, 'detail', coalesce(v_message, v_kind), 'status', 'acknowledged');
  elsif p_action = 'adjust_balance' then
    if p_commit then perform pg_advisory_xact_lock(xtal_private.season_lock_key());
    else perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key()); end if;
    v_from := p_payload->>'from'; v_to := p_payload->>'to'; v_amount := (p_payload->>'amount')::bigint;
    select id into v_season from public.seasons where status = 'open';
    if not found then return jsonb_build_object('error','NO_OPEN_SEASON'); end if;
    if p_commit then
      perform w.user_id from public.wallets w
        join public.profiles p on p.user_id = w.user_id
       where w.season_id = v_season and p.username in (v_from, v_to)
       order by w.user_id for update of w;
    end if;
    select w.user_id, w.cash into v_from_id, v_from_cash
      from public.wallets w join public.profiles p on p.user_id = w.user_id
     where p.username = v_from and w.season_id = v_season;
    if not found then
      if exists(select 1 from public.profiles where username = v_from) then
        return jsonb_build_object('error','NO_WALLET');
      end if;
      return jsonb_build_object('error','PLAYER_NOT_FOUND');
    end if;
    select w.user_id, w.cash into v_to_id, v_to_cash
      from public.wallets w join public.profiles p on p.user_id = w.user_id
     where p.username = v_to and w.season_id = v_season;
    if not found then
      if exists(select 1 from public.profiles where username = v_to) then
        return jsonb_build_object('error','NO_WALLET');
      end if;
      return jsonb_build_object('error','PLAYER_NOT_FOUND');
    end if;
    if v_from_cash < v_amount then return jsonb_build_object('error','INSUFFICIENT_CASH'); end if;
    v_checks := xtal_private.operator_invariant_names();
    if jsonb_array_length(v_checks) > 0 then
      return jsonb_build_object('error','INVARIANTS_BLOCK','checks', v_checks);
    end if;
    if p_commit then
      begin
        v_tid := extensions.gen_random_uuid();
        update public.wallets set cash = cash - v_amount
         where user_id = v_from_id and season_id = v_season and cash >= v_amount;
        if not found then raise exception 'INSUFFICIENT_CASH'; end if;
        update public.wallets set cash = cash + v_amount where user_id = v_to_id and season_id = v_season;
        insert into public.ledger(season_id, user_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta, transfer_id)
        values
          (v_season, v_from_id, 'transfer', -v_amount, 0, 0, 0, 0, v_tid),
          (v_season, v_to_id, 'transfer', v_amount, 0, 0, 0, 0, v_tid);
        if jsonb_array_length(xtal_private.operator_invariant_names()) > 0 then
          raise exception 'INVARIANT_BROKEN';
        end if;
      exception when raise_exception then
        if sqlerrm = 'INVARIANT_BROKEN' then
          return jsonb_build_object('error','INVARIANTS_BLOCK');
        elsif sqlerrm = 'INSUFFICIENT_CASH' then
          return jsonb_build_object('error','INSUFFICIENT_CASH');
        end if;
        raise;
      end;
    end if;
    return jsonb_build_object(
      'from', v_from, 'to', v_to, 'amount', v_amount::text,
      'from_cash', v_from_cash::text, 'to_cash', v_to_cash::text,
      'from_cash_after', (v_from_cash - v_amount)::text, 'to_cash_after', (v_to_cash + v_amount)::text);
  end if;
  return jsonb_build_object('error','INVALID_REQUEST');
end $$;
revoke all on function xtal_private.operator_effect(text, jsonb, text, boolean) from public, anon, authenticated, service_role;

create function public.operator_prepare(p_action text, p_payload jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_reason text; v_payload jsonb; v_preview jsonb; v_id uuid; v_exp timestamptz; sid uuid;
begin
  if not xtal_private.operator_gate(false) then return xtal_private.operator_deny(p_action); end if;
  sid := (auth.jwt()->>'session_id')::uuid;
  v_reason := xtal_private.operator_reason(p_reason);
  v_payload := xtal_private.operator_canonical(p_action, p_payload);
  if v_reason is null or v_payload is null then
    perform xtal_private.operator_audit_write('denied', 'refused', jsonb_build_object('stage','prepare'));
    return jsonb_build_object('error','INVALID_REQUEST');
  end if;
  delete from xtal_private.operator_intents i
   using (
     select operation_id from xtal_private.operator_intents
      where consumed_at < clock_timestamp() - interval '1 day'
         or (consumed_at is null and expires_at < clock_timestamp() - interval '1 day')
      limit 50
   ) old
   where i.operation_id = old.operation_id;
  if (select count(*) from xtal_private.operator_intents
       where session_id = sid and consumed_at is null and expires_at > clock_timestamp()) >= 10 then
    perform xtal_private.operator_audit_write(p_action, 'refused', jsonb_build_object('stage','prepare','cause','too_many'));
    return jsonb_build_object('error','TRY_LATER');
  end if;
  v_preview := xtal_private.operator_effect(p_action, v_payload, v_reason, false);
  if v_preview ? 'error' then
    perform xtal_private.operator_audit_write(p_action, 'refused',
      jsonb_build_object('stage','prepare','error', v_preview->>'error','reason', v_reason));
    return v_preview;
  end if;
  v_id := extensions.gen_random_uuid();
  v_exp := clock_timestamp() + interval '5 minutes';
  insert into xtal_private.operator_intents(operation_id, operator_id, session_id, action, payload, reason, preview, expires_at)
  values(v_id, auth.uid(), sid, p_action, v_payload, v_reason, v_preview, v_exp);
  perform xtal_private.operator_audit_write(p_action, 'prepared',
    jsonb_build_object('operation_id', v_id, 'reason', v_reason) || xtal_private.operator_audit_detail(p_action, v_payload));
  return jsonb_build_object('operation_id', v_id, 'action', p_action, 'payload', v_payload,
    'reason', v_reason, 'preview', v_preview, 'expires_at', v_exp);
end $$;
revoke all on function public.operator_prepare(text, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function public.operator_prepare(text, jsonb, text) to authenticated;

create function public.operator_commit(p_operation_id uuid, p_action text, p_payload jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_reason text; v_payload jsonb; v xtal_private.operator_intents%rowtype; v_result jsonb; sid uuid;
begin
  if not xtal_private.operator_gate(false) then return xtal_private.operator_deny(coalesce(p_action, '')); end if;
  sid := (auth.jwt()->>'session_id')::uuid;
  v_reason := xtal_private.operator_reason(p_reason);
  v_payload := xtal_private.operator_canonical(p_action, p_payload);
  if p_operation_id is null or v_reason is null or v_payload is null then
    perform xtal_private.operator_audit_write(coalesce(p_action, 'denied'), 'refused', jsonb_build_object('stage','commit'));
    return jsonb_build_object('error','INVALID_REQUEST');
  end if;
  select * into v from xtal_private.operator_intents where operation_id = p_operation_id for update;
  if not found then
    perform xtal_private.operator_audit_write(p_action, 'refused', jsonb_build_object('stage','commit','error','NOT_FOUND'));
    return jsonb_build_object('error','NOT_FOUND');
  end if;
  if v.operator_id is distinct from auth.uid() or v.session_id is distinct from sid then
    perform xtal_private.operator_audit_write(p_action, 'denied', jsonb_build_object('stage','commit'));
    return jsonb_build_object('error','OPERATOR_DENIED');
  end if;
  if v.action is distinct from p_action or v.payload is distinct from v_payload or v.reason is distinct from v_reason then
    perform xtal_private.operator_audit_write(p_action, 'refused', jsonb_build_object('stage','commit','error','MISMATCH'));
    return jsonb_build_object('error','MISMATCH');
  end if;
  if v.consumed_at is not null then
    perform xtal_private.operator_audit_write(p_action, 'replayed', jsonb_build_object('operation_id', p_operation_id));
    return coalesce(v.result, '{}'::jsonb) || jsonb_build_object('replayed', true);
  end if;
  if v.expires_at <= clock_timestamp() then
    update xtal_private.operator_intents set consumed_at = clock_timestamp(),
      result = jsonb_build_object('error','EXPIRED') where operation_id = p_operation_id;
    perform xtal_private.operator_audit_write(p_action, 'refused', jsonb_build_object('stage','commit','error','EXPIRED'));
    return jsonb_build_object('error','EXPIRED');
  end if;
  v_result := xtal_private.operator_effect(p_action, v_payload, v_reason, true);
  if v_result ? 'error' then
    update xtal_private.operator_intents set consumed_at = clock_timestamp(), result = v_result
     where operation_id = p_operation_id;
    perform xtal_private.operator_audit_write(p_action, 'refused',
      jsonb_build_object('stage','commit','error', v_result->>'error','reason', v_reason)
      || xtal_private.operator_audit_detail(p_action, v_payload));
    return v_result;
  end if;
  update xtal_private.operator_intents set consumed_at = clock_timestamp(), result = v_result || jsonb_build_object('replayed', false),
    payload = case when action = 'revoke_invite' then payload - 'code' else payload end
   where operation_id = p_operation_id;
  perform xtal_private.operator_audit_write(p_action, 'success',
    jsonb_build_object('operation_id', p_operation_id, 'reason', v_reason)
    || xtal_private.operator_audit_detail(p_action, v_payload));
  return v_result || jsonb_build_object('replayed', false);
end $$;
revoke all on function public.operator_commit(uuid, text, jsonb, text) from public, anon, authenticated, service_role;
grant execute on function public.operator_commit(uuid, text, jsonb, text) to authenticated;

-- Inspection stays read-only and now includes alert headings and invite counts.
-- Invite codes themselves stay out of this response.
create or replace function public.operator_inspect(p_search text default '', p_offset integer default 0) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare result jsonb; season bigint;
begin
  if not xtal_private.operator_authorized() then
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
    'admission','See per-player admission state','jobs','Not verified','invariants','Not run','backup','Not verified',
    'alerts', coalesce((
      select jsonb_agg(a.row order by a.id desc) from (
        select id, jsonb_build_object('id', id::text, 'kind', kind, 'created_at', created_at, 'open', acknowledged_at is null,
          'detail', case
            when detail ? 'message' and jsonb_typeof(detail->'message') = 'string' then left(detail->>'message', 160)
            when detail ? 'job' then left(coalesce(detail->>'job','') || ' ' || coalesce(detail->>'message',''), 160)
            when detail ? 'violations' then left((select string_agg(distinct item->>'check', ', ') from jsonb_array_elements(detail->'violations') item), 160)
            else kind end) as row
          from xtal_private.admin_alerts order by id desc limit 20
      ) a), '[]'::jsonb),
    'invites', (select jsonb_build_object(
      'unused', count(*) filter (where used_by is null and revoked_at is null and (expires_at is null or expires_at > clock_timestamp()))::text,
      'revoked', count(*) filter (where revoked_at is not null)::text,
      'used', count(*) filter (where used_by is not null)::text) from public.invite_codes));
  insert into xtal_private.operator_audit(operator_id,session_id,action,outcome)
    values(auth.uid(),(auth.jwt()->>'session_id')::uuid,'inspection','success');
  return result;
end $$;

notify pgrst, 'reload schema';
commit;
