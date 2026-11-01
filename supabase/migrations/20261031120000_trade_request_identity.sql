-- Trade request identity (caller-scoped idempotency).
--
-- Problem: if the response to a committed trade is lost, the browser cannot tell "it executed" from "it never
-- arrived", and a blind retry could trade twice. A rate limit does not solve that (it only makes a duplicate
-- less likely). This gives a trade an identity chosen by the caller and a database-side record of its outcome.
--
-- Contract (all three are player functions: the launch gate, then the work):
--   execute_trade_once(request_id, ticker, side, amount, min_out)
--     * first use of a request_id: runs the ordinary trade and stores its receipt in the SAME transaction, so
--       "executed" and "recorded" cannot disagree. Returns {execution, replayed:false}.
--     * same request_id, same intent again: runs nothing, returns the stored receipt, {execution, replayed:true}.
--     * same request_id, different intent: REQUEST_ID_REUSED, nothing runs.
--     * request_id already abandoned (see resolve): REQUEST_ABANDONED, nothing runs.
--     * a rejected trade rolls back with its record, so the same request_id may be sent again.
--   resolve_trade_request(request_id)
--     * executed request: {status:'executed', execution}.
--     * unknown request: marks it abandoned and returns {status:'not_executed'}. A copy of the request that is
--       still in flight can then never execute, so "not executed" is final, not a guess.
--     * already abandoned: {status:'not_executed'}.
--   Calls for one (player, request_id) are serialized by an advisory lock, so a duplicate sent at the same time
--   waits for the first to commit and then replays it.
-- The existing execute_trade(...) is unchanged and still works without a request_id.
--
-- The table holds a random request id, the intent and the receipt: no personal data. Erasure keeps it, like the
-- ledger. It is pruned only by xtal_private.prune_trade_requests (not scheduled; run it by hand if ever needed).
create table xtal_private.trade_requests (
  user_id uuid not null references public.profiles(user_id),
  request_id uuid not null,
  status text not null check (status in ('executed', 'abandoned')),
  ticker_id bigint,
  side text,
  amount bigint,
  min_out bigint,
  receipt_id bigint,
  execution jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, request_id),
  check ((status = 'executed') = (execution is not null))
);
create index trade_requests_user_created_idx on xtal_private.trade_requests (user_id, created_at);
alter table xtal_private.trade_requests enable row level security;
revoke all on xtal_private.trade_requests from public, anon, authenticated, service_role;

create function public.execute_trade_once(
  p_request_id uuid, p_ticker_id bigint, p_side text, p_amount bigint, p_min_out bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_row xtal_private.trade_requests%rowtype;
  v_exec jsonb;
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  if p_request_id is null then perform xtal_private.raise_code('INVALID_REQUEST_ID'); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':' || p_request_id::text, 0));
  select * into v_row from xtal_private.trade_requests where user_id = v_uid and request_id = p_request_id;
  if found then
    if v_row.status = 'abandoned' then perform xtal_private.raise_code('REQUEST_ABANDONED'); end if;
    if v_row.ticker_id is distinct from p_ticker_id or v_row.side is distinct from p_side
       or v_row.amount is distinct from p_amount or v_row.min_out is distinct from p_min_out then
      perform xtal_private.raise_code('REQUEST_ID_REUSED');
    end if;
    return jsonb_build_object('execution', v_row.execution, 'replayed', true);
  end if;
  v_exec := xtal_private.launch_inner_execute_trade(p_ticker_id, p_side, p_amount, p_min_out);
  insert into xtal_private.trade_requests (user_id, request_id, status, ticker_id, side, amount, min_out, receipt_id, execution)
    values (v_uid, p_request_id, 'executed', p_ticker_id, p_side, p_amount, p_min_out, (v_exec ->> 'receipt_id')::bigint, v_exec);
  return jsonb_build_object('execution', v_exec, 'replayed', false);
end $$;

create function public.resolve_trade_request(p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_row xtal_private.trade_requests%rowtype;
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  if p_request_id is null then perform xtal_private.raise_code('INVALID_REQUEST_ID'); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_uid::text || ':' || p_request_id::text, 0));
  select * into v_row from xtal_private.trade_requests where user_id = v_uid and request_id = p_request_id;
  if found then
    if v_row.status = 'executed' then
      return jsonb_build_object('status', 'executed', 'execution', v_row.execution);
    end if;
    return jsonb_build_object('status', 'not_executed');
  end if;
  -- Abandon markers are the only rows a caller can create without trading; bound them.
  if (select count(*) from xtal_private.trade_requests
       where user_id = v_uid and created_at > now() - interval '1 hour') >= 600 then
    perform xtal_private.raise_code('RATE_LIMITED');
  end if;
  insert into xtal_private.trade_requests (user_id, request_id, status) values (v_uid, p_request_id, 'abandoned');
  return jsonb_build_object('status', 'not_executed');
end $$;

create function xtal_private.prune_trade_requests(p_older interval default interval '14 days') returns bigint
language plpgsql set search_path = '' as $$
declare n bigint;
begin
  delete from xtal_private.trade_requests where created_at < now() - p_older;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.execute_trade_once(uuid, bigint, text, bigint, bigint) from public, anon, authenticated, service_role;
revoke all on function public.resolve_trade_request(uuid) from public, anon, authenticated, service_role;
revoke all on function xtal_private.prune_trade_requests(interval) from public, anon, authenticated, service_role;
grant execute on function public.execute_trade_once(uuid, bigint, text, bigint, bigint) to authenticated;
grant execute on function public.resolve_trade_request(uuid) to authenticated;
