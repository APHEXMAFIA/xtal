-- Price lines (owner request, 27 Dec 2026): a player sets a price on a coin and the game trades for them when the
-- coin reaches it. buy_limit buys when price <= line, take_profit sells when price >= line, stop_loss sells when
-- price <= line. price_e8 is the spot price, div(pool_cash * 100000000, pool_coins), as the charts use it.
-- amount is cash (hundredths of XT) for buy_limit and coin units for the two sells.
--
-- A fill is a MARKET order made when the line triggers: the price is not guaranteed. It goes through the same
-- function as a manual trade, so fee, trade cap, trade interval, sell cooldown, price-band pause, halt, school hours,
-- suspension, ledger and invariants apply unchanged.
--
-- Lines are only checked while somebody is polling the market (public.get_market): nothing runs in the background,
-- and a price that crosses a line and comes back between two polls does not fill it.
--
-- Players reach lines only through get_price_lines, place_price_line and cancel_price_line.
-- Config MAX_OPEN_PRICE_LINES: open lines per player; 0 switches the feature off (no new lines, no fills; open lines
-- stay and can be cancelled).
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

do $$
declare v_got text;
begin
  if to_regprocedure('xtal_private.launch_inner_execute_trade(bigint,text,bigint,bigint)') is null
     or to_regprocedure('xtal_private.evaluate_trade(text,bigint,bigint,bigint,bigint,bigint)') is null
     or to_regprocedure('xtal_private.advance_market(boolean)') is null
     or to_regprocedure('xtal_private.market_closed_at(timestamptz)') is null
     or to_regprocedure('xtal_private.engine_log_error(text,text)') is null
     or to_regprocedure('xtal_private.touch_presence()') is null
     or to_regprocedure('public.market_access_allowed()') is null then
    raise exception 'price_lines preflight: a function it calls is missing';
  end if;
  if to_regclass('xtal_private.price_lines') is not null then
    raise exception 'price_lines preflight: price_lines already exists';
  end if;
  -- get_market is replaced below: it must be exactly the definition this was written against.
  select md5(prosrc) into v_got from pg_proc where oid = to_regprocedure('public.get_market(bigint)');
  if v_got is distinct from '58435bc271cf186a49940345f1a0a114' then
    raise exception 'price_lines preflight: public.get_market changed (md5 %)', v_got;
  end if;
end $$;

insert into public.config (key, value) values ('MAX_OPEN_PRICE_LINES', 5);

create table xtal_private.price_lines (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (user_id) on delete cascade,
  season_id bigint not null references public.seasons (id) on delete cascade,
  ticker_id bigint not null references public.tickers (id) on delete cascade,
  kind text not null check (kind in ('buy_limit', 'take_profit', 'stop_loss')),
  price_e8 bigint not null check (price_e8 > 0),
  -- buy_limit: cash to spend. Sells: coins still to sell (a sale above the trade cap is made in parts).
  amount bigint not null check (amount > 0),
  status text not null default 'open' check (status in ('open', 'filled', 'cancelled')),
  reason text check (reason in ('USER', 'NO_COINS', 'NOT_ENOUGH_CASH', 'TOO_SMALL', 'SEASON_ENDED')),
  receipt_id bigint,      -- ledger id of the latest fill (also set on an open line after a partial sale)
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  tried_at timestamptz,   -- last fill attempt: the queue is least recently tried first
  last_error text,        -- set only by an unexpected failure; the line then waits 60 s before the next attempt
  check ((status = 'open') = (closed_at is null)),
  check ((status = 'cancelled') = (reason is not null))
);
create index price_lines_open on xtal_private.price_lines (ticker_id) where status = 'open';
create index price_lines_player on xtal_private.price_lines (user_id, status, closed_at desc);
alter table xtal_private.price_lines enable row level security;
revoke all on table xtal_private.price_lines from public, anon, authenticated, service_role;
revoke all on sequence xtal_private.price_lines_id_seq from public, anon, authenticated, service_role;

create function xtal_private.price_line_json(p_line xtal_private.price_lines) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_line.id::text, 'ticker_id', p_line.ticker_id::text, 'kind', p_line.kind,
    'price_e8', p_line.price_e8::text, 'amount', p_line.amount::text, 'status', p_line.status,
    'reason', p_line.reason, 'receipt_id', p_line.receipt_id::text,
    'created_at', p_line.created_at, 'closed_at', p_line.closed_at)
$$;
revoke all on function xtal_private.price_line_json(xtal_private.price_lines) from public, anon, authenticated, service_role;

-- Open lines of a season that is over are cancelled when somebody next looks (null player = everyone's).
create function xtal_private.expire_price_lines(p_user_id uuid) returns void
language sql set search_path = '' as $$
  update xtal_private.price_lines set status = 'cancelled', reason = 'SEASON_ENDED', closed_at = now()
   where id in (select l.id from xtal_private.price_lines l join public.seasons s on s.id = l.season_id
                 where l.status = 'open' and (p_user_id is null or l.user_id = p_user_id)
                   and (s.status = 'closed' or now() >= s.ends_at)
                   for update of l skip locked)
$$;
revoke all on function xtal_private.expire_price_lines(uuid) from public, anon, authenticated, service_role;

-- Fill the triggered lines, least recently tried first, at most 20 per call. Called by get_market after the market has
-- been advanced. It never waits for a trade or another filler: whatever is busy is left for the next poll.
--
-- IDENTITY: the trade function takes its player from auth.uid(). For each fill the two request.jwt settings are
-- pointed at the line's owner and then put back to the caller's exact values; a failed fill rolls its subtransaction
-- back, which restores them too. The function ends by checking that auth.uid() is the caller again, and raises (which
-- undoes the whole round) if it is not.
create function xtal_private.fill_price_lines() returns integer
language plpgsql set search_path = '' set lock_timeout = '1s' as $$
declare
  v_caller uuid := auth.uid();
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_claims text := current_setting('request.jwt.claims', true);
  v_season public.seasons%rowtype;
  v_line xtal_private.price_lines%rowtype;
  v_pool public.pools%rowtype;
  v_step integer;
  v_ids bigint[]; v_tickers bigint[]; v_users uuid[]; v_free uuid[];
  v_id bigint;
  v_price numeric;
  v_want bigint;       -- what this line should trade now
  v_amount bigint;     -- what one trade may take of it (the cap)
  v_eval record;
  v_exec jsonb;
  v_state text; v_message text; v_reason text; v_retry boolean;
  v_filled integer := 0;
begin
  perform xtal_private.expire_price_lines(null);
  if coalesce(xtal_private.cfg('MAX_OPEN_PRICE_LINES'), 0) <= 0 then return 0; end if;
  select * into v_season from public.seasons where status = 'open';
  if v_season.id is null or now() < v_season.starts_at or now() >= v_season.ends_at
     or xtal_private.cfg('TRADING_HALTED') <> 0 or xtal_private.market_closed_at(now()) then
    return 0;
  end if;

  -- Candidates, without locks. Lines that cannot fill now (suspended owner, paused coin) do not take a place.
  -- Retired beta accounts are left out: their trades are refused only at commit (beta_trade_deadline), which would
  -- fail the whole poll.
  select array_agg(x.id order by x.queued, x.id), array_agg(distinct x.ticker_id), array_agg(distinct x.user_id)
    into v_ids, v_tickers, v_users
    from (select l.id, l.ticker_id, l.user_id, coalesce(l.tried_at, l.created_at) as queued
            from xtal_private.price_lines l
            join public.pools p on p.ticker_id = l.ticker_id
            join public.tickers t on t.id = l.ticker_id
            join public.profiles pr on pr.user_id = l.user_id
           where l.status = 'open' and l.season_id = v_season.id and t.approved and pr.suspended_at is null
             and (p.paused_until is null or p.paused_until <= now())
             and (l.last_error is null or l.tried_at <= now() - interval '60 seconds')
             and case when l.kind = 'take_profit' then div(p.cash::numeric * 100000000, p.coins) >= l.price_e8
                      else div(p.cash::numeric * 100000000, p.coins) <= l.price_e8 end
             and not exists (select 1 from xtal_private.beta_accounts b where b.user_id = l.user_id)
           order by coalesce(l.tried_at, l.created_at), l.id
           limit 20) x;
  if v_ids is null then return 0; end if;

  -- The engine's lock order (season, engine, pools by ticker), never waiting. The engine lock also means there is only
  -- one filler at a time. Pools and wallets are all locked before the first fill: after it this transaction holds the
  -- market_state row, which a running trade needs, so from then on it must not wait for anything a trade can hold.
  begin
    if not pg_try_advisory_xact_lock_shared(xtal_private.season_lock_key()) then return 0; end if;
    if not pg_try_advisory_xact_lock(xtal_private.engine_lock_key()) then return 0; end if;
    -- A market that could not be advanced is stale: no fills against it.
    select step_seconds into v_step from xtal_private.engine_config;
    if (select last_step_no from xtal_private.market_state) < floor(extract(epoch from now()) / v_step) then return 0; end if;
    perform 1 from public.seasons where id = v_season.id and status = 'open' for share nowait;
    if not found then return 0; end if;
    if (select value from public.config where key = 'TRADING_HALTED' for share nowait) <> 0 then return 0; end if;
    perform 1 from public.tickers where id = any (v_tickers) order by id for share nowait;
    perform 1 from public.pools where ticker_id = any (v_tickers) order by ticker_id for update nowait;
    -- A player who is trading right now only holds back their own lines.
    select array_agg(w.user_id) into v_free
      from (select user_id from public.wallets where season_id = v_season.id and user_id = any (v_users)
             order by user_id for update skip locked) w;
    select array_agg(x.user_id) into v_free
      from (select user_id from public.profiles where user_id = any (v_free)
             order by user_id for share skip locked) x;
  exception when lock_not_available then
    return 0;
  end;

  foreach v_id in array v_ids loop
    begin
      select * into v_line from xtal_private.price_lines where id = v_id and status = 'open' for update skip locked;
      if found and v_line.user_id = any (v_free) then
        -- Checked again for every line: earlier fills move the price.
        select * into v_pool from public.pools where ticker_id = v_line.ticker_id;
        v_price := div(v_pool.cash::numeric * 100000000, v_pool.coins);
        if (v_line.kind = 'take_profit' and v_price >= v_line.price_e8)
           or (v_line.kind <> 'take_profit' and v_price <= v_line.price_e8) then
          if v_line.kind = 'buy_limit' then
            -- Above the cap of the moment: buy the cap, and the line is done.
            select least(v_line.amount, e.max_cash) into v_amount
              from xtal_private.evaluate_trade('buy', v_line.amount, v_pool.cash, v_pool.coins, null, null) e;
            v_want := v_amount;
          else
            select least(v_line.amount, coalesce(sum(h.coins), 0))::bigint into v_want
              from public.holdings h where h.user_id = v_line.user_id and h.ticker_id = v_line.ticker_id;
            v_amount := v_want;
            if v_want > 0 then
              select * into v_eval
                from xtal_private.evaluate_trade('sell', v_want, v_pool.cash, v_pool.coins, null, null);
              if v_eval.gross > v_eval.max_cash then
                -- the most coins whose sale value, rounded down, is still within the cap
                v_amount := div((v_eval.max_cash + 1)::numeric * v_pool.coins - 1, v_pool.cash - v_eval.max_cash - 1);
              end if;
            end if;
          end if;

          if v_line.kind <> 'buy_limit' and v_want = 0 then
            update xtal_private.price_lines set status = 'cancelled', reason = 'NO_COINS', closed_at = now()
             where id = v_id;
          else
            perform set_config('request.jwt.claim.sub', v_line.user_id::text, true),
                    set_config('request.jwt.claims',
                               jsonb_build_object('sub', v_line.user_id, 'role', 'authenticated')::text, true);
            v_exec := xtal_private.launch_inner_execute_trade(
              v_line.ticker_id, case when v_line.kind = 'buy_limit' then 'buy' else 'sell' end, v_amount, null);
            perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true),
                    set_config('request.jwt.claims', coalesce(v_claims, ''), true);
            if v_amount < v_want then
              update xtal_private.price_lines
                 set amount = v_want - v_amount, receipt_id = (v_exec ->> 'receipt_id')::bigint,
                     tried_at = now(), last_error = null
               where id = v_id;
            else
              update xtal_private.price_lines
                 set status = 'filled', closed_at = now(), receipt_id = (v_exec ->> 'receipt_id')::bigint,
                     tried_at = now(), last_error = null
               where id = v_id;
            end if;
            v_filled := v_filled + 1;
          end if;
        end if;
      end if;
    exception when others then
      -- The block is rolled back: no trade, and the identity settings are as before it.
      get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
      v_reason := case when v_state = 'XT400' then
                    case v_message when 'INSUFFICIENT_CASH' then 'NOT_ENOUGH_CASH'
                                   when 'INSUFFICIENT_HOLDINGS' then 'NO_COINS'
                                   when 'BELOW_MINIMUM' then 'TOO_SMALL'
                                   when 'ZERO_OUTPUT' then 'TOO_SMALL' end
                  end;
      v_retry := v_state in ('55P03', '40P01')
                 or (v_state = 'XT400' and v_message in ('TRADING_HALTED', 'MARKET_CLOSED', 'TICKER_PAUSED',
                       'RATE_LIMITED', 'SELL_COOLDOWN', 'SEASON_CLOSED', 'ACCOUNT_SUSPENDED'));
      if v_reason is not null then
        update xtal_private.price_lines set status = 'cancelled', reason = v_reason, closed_at = now()
         where id = v_id and status = 'open';
      else
        update xtal_private.price_lines
           set tried_at = now(),
               last_error = case when not v_retry then left(v_state || ': ' || v_message, 500) end
         where id = v_id and status = 'open';
        if not v_retry then
          perform xtal_private.engine_log_error('price_lines', format('line %s: %s: %s', v_id, v_state, v_message));
        end if;
      end if;
    end;
    perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true),
            set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  end loop;

  if auth.uid() is distinct from v_caller then
    raise exception 'PRICE_LINES_IDENTITY';
  end if;
  return v_filled;
end $$;
revoke all on function xtal_private.fill_price_lines() from public, anon, authenticated, service_role;

create function public.get_price_lines() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid; v_season bigint;
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  v_uid := xtal_private.require_player();
  perform xtal_private.expire_price_lines(v_uid);
  select id into v_season from public.seasons where status = 'open' and now() < ends_at;
  return jsonb_build_object(
    'max_open', coalesce(xtal_private.cfg('MAX_OPEN_PRICE_LINES'), 0),
    'lines', coalesce((
      select jsonb_agg(xtal_private.price_line_json(l) order by l.closed_at desc nulls first, l.created_at, l.id)
        from xtal_private.price_lines l
       where l.id in (select o.id from xtal_private.price_lines o
                       where o.user_id = v_uid and o.status = 'open' and o.season_id = v_season)
          or l.id in (select c.id from xtal_private.price_lines c
                       where c.user_id = v_uid and c.status <> 'open' order by c.closed_at desc, c.id desc limit 20)),
      '[]'::jsonb));
end $$;
revoke all on function public.get_price_lines() from public, anon, authenticated, service_role;
grant execute on function public.get_price_lines() to authenticated;

create function public.place_price_line(p_ticker_id bigint, p_kind text, p_price_e8 bigint, p_amount bigint)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid;
  v_max bigint;
  v_season public.seasons%rowtype;
  v_pool public.pools%rowtype;
  v_line xtal_private.price_lines%rowtype;
  v_price numeric;
  v_code text;
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  v_uid := xtal_private.require_player();
  -- One placement at a time per player, so parallel requests cannot pass the count below together.
  perform pg_advisory_xact_lock(hashtextextended('xtal-price-lines:' || v_uid::text, 0));
  perform 1 from public.profiles where user_id = v_uid for share;
  perform xtal_private.require_not_suspended(v_uid);
  v_max := coalesce(xtal_private.cfg('MAX_OPEN_PRICE_LINES'), 0);
  if v_max <= 0 then perform xtal_private.raise_code('LINES_OFF'); end if;
  if p_kind is null or p_kind not in ('buy_limit', 'take_profit', 'stop_loss') then
    perform xtal_private.raise_code('INVALID_SIDE');
  end if;
  if p_price_e8 is null or p_price_e8 <= 0 then perform xtal_private.raise_code('INVALID_PRICE'); end if;
  if p_amount is null or p_amount <= 0 then perform xtal_private.raise_code('INVALID_AMOUNT'); end if;
  if p_ticker_id is null then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;

  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());
  -- Compare the line with an up-to-date price, so it cannot fire the moment it is placed.
  begin
    perform xtal_private.advance_market(false);
  exception when others then
    perform xtal_private.engine_log_error('place_price_line', sqlerrm);
  end;

  select * into v_season from public.seasons where status = 'open';
  if not found or now() < v_season.starts_at or now() >= v_season.ends_at then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;
  select p.* into v_pool from public.pools p join public.tickers t on t.id = p.ticker_id
   where t.id = p_ticker_id and t.season_id = v_season.id and t.approved;
  if not found then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;
  if not exists (select 1 from public.wallets where user_id = v_uid and season_id = v_season.id) then
    perform xtal_private.raise_code('NOT_A_PLAYER');
  end if;

  v_price := div(v_pool.cash::numeric * 100000000, v_pool.coins);
  if (p_kind = 'take_profit' and p_price_e8 <= v_price) or (p_kind <> 'take_profit' and p_price_e8 >= v_price) then
    perform xtal_private.raise_code('LINE_WRONG_SIDE');
  end if;
  if p_kind = 'buy_limit' then
    -- The same minimum and maximum as a manual buy today. Cash is not reserved: it is checked when the line fills.
    select e.code into v_code
      from xtal_private.evaluate_trade('buy', p_amount, v_pool.cash, v_pool.coins, null, null) e;
    if v_code <> 'OK' then perform xtal_private.raise_code(v_code); end if;
  elsif p_amount > coalesce((select coins from public.holdings where user_id = v_uid and ticker_id = p_ticker_id), 0) then
    perform xtal_private.raise_code('INSUFFICIENT_HOLDINGS');
  end if;
  if (select count(*) from xtal_private.price_lines
       where user_id = v_uid and status = 'open' and season_id = v_season.id) >= v_max then
    perform xtal_private.raise_code('LINE_LIMIT');
  end if;

  insert into xtal_private.price_lines (user_id, season_id, ticker_id, kind, price_e8, amount)
    values (v_uid, v_season.id, p_ticker_id, p_kind, p_price_e8, p_amount)
    returning * into v_line;
  -- Placing and cancelling in a loop must not grow the table without end.
  delete from xtal_private.price_lines where id in (
    select id from xtal_private.price_lines where user_id = v_uid and status <> 'open'
     order by closed_at desc, id desc offset 100);
  return xtal_private.price_line_json(v_line);
end $$;
revoke all on function public.place_price_line(bigint, text, bigint, bigint) from public, anon, authenticated, service_role;
grant execute on function public.place_price_line(bigint, text, bigint, bigint) to authenticated;

create function public.cancel_price_line(p_line_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid; v_line xtal_private.price_lines%rowtype;
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  v_uid := xtal_private.require_player();
  perform xtal_private.expire_price_lines(v_uid);
  -- Waits if the line is being filled right now, then sees the result.
  update xtal_private.price_lines set status = 'cancelled', reason = 'USER', closed_at = now()
   where id = p_line_id and user_id = v_uid and status = 'open'
   returning * into v_line;
  -- The same answer for a line that is closed, somebody else's, or was never there.
  if not found then perform xtal_private.raise_code('LINE_NOT_FOUND'); end if;
  return xtal_private.price_line_json(v_line);
end $$;
revoke all on function public.cancel_price_line(bigint) from public, anon, authenticated, service_role;
grant execute on function public.cancel_price_line(bigint) to authenticated;

-- get_market as before, with the lines filled ahead of the read so the response carries the new prices. With no open
-- line anywhere it costs one index probe. A failure here never fails the poll.
create or replace function public.get_market(p_since bigint default null::bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  perform xtal_private.touch_presence();
  if exists (select 1 from xtal_private.price_lines where status = 'open') then
    begin
      perform xtal_private.advance_market(false);
    exception when others then
      perform xtal_private.engine_log_error('get_market', sqlerrm);
    end;
    begin
      perform xtal_private.fill_price_lines();
    exception when others then
      perform xtal_private.engine_log_error('price_lines', sqlerrm);
    end;
  end if;
  return xtal_private.launch_inner_get_market($1);
end $$;

notify pgrst, 'reload schema';
commit;
