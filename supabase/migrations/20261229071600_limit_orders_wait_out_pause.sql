-- A paused market must not cancel players' limit, take-profit and stop-loss orders. run_limit_orders ran during a
-- pause, the trade was refused (TRADING_HALTED) and the order was marked failed for good.
-- The limit order tables and functions were added straight to production and are not in this repository, so this
-- does nothing on a database without them, and stops rather than overwrite a version of the function it has not seen.
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

do $migration$
declare v_body text;
begin
  if to_regclass('public.limit_orders') is null or to_regprocedure('xtal_private.run_limit_orders()') is null then
    raise notice 'limit orders are not installed: nothing to change';
    return;
  end if;
  select prosrc into v_body from pg_proc where oid = 'xtal_private.run_limit_orders()'::regprocedure;
  if md5(v_body) <> 'c4de2278e62796218307f3e64a261886' and v_body not like '%limit_orders_wait_out_pause%' then
    raise exception 'run_limit_orders has changed since this fix was written';
  end if;
  execute $ddl$
create or replace function xtal_private.run_limit_orders() returns integer
language plpgsql security definer set search_path = '' as $function$
declare
  o record;
  v_side text;
  v_res jsonb;
  v_filled integer := 0;
begin
  -- limit_orders_wait_out_pause: while trading is halted (owner pause) or closed (school hours) nothing is due.
  if xtal_private.cfg('TRADING_HALTED') <> 0 or xtal_private.market_closed_at(now()) then
    return 0;
  end if;
  for o in
    select lo.id, lo.user_id, lo.ticker_id, lo.kind, lo.amount
      from public.limit_orders lo
      join public.seasons s on s.id = lo.season_id and s.status = 'open'
      join public.pools p on p.ticker_id = lo.ticker_id and p.season_id = lo.season_id
     where lo.status = 'open'
       and (
         (lo.kind = 'limit_buy'   and div(p.cash::numeric * 100000000, p.coins) <= lo.target_price_e8) or
         (lo.kind = 'take_profit' and div(p.cash::numeric * 100000000, p.coins) >= lo.target_price_e8) or
         (lo.kind = 'stop_loss'   and div(p.cash::numeric * 100000000, p.coins) <= lo.target_price_e8)
       )
     order by lo.id
     limit 50
  loop
    v_side := case when o.kind = 'limit_buy' then 'buy' else 'sell' end;
    begin
      perform set_config('request.jwt.claims', jsonb_build_object('sub', o.user_id::text, 'role', 'authenticated')::text, true);
      v_res := xtal_private.launch_inner_execute_trade(o.ticker_id, v_side, o.amount, 0);
      if (v_res->>'ok') = 'true' or v_res ? 'receipt_id' then
        update public.limit_orders
           set status = 'filled',
               receipt_id = nullif(v_res->>'receipt_id', '')::bigint,
               triggered_at = now()
         where id = o.id;
        v_filled := v_filled + 1;
      else
        update public.limit_orders
           set status = 'failed',
               error_code = coalesce(v_res->>'code', 'TRADE_REJECTED'),
               triggered_at = now()
         where id = o.id;
      end if;
    exception when others then
      -- A pause is not a rejection: the order stays open and is tried again on a later engine step. That covers a
      -- pause that lands while this run is going, and a coin's own short pause. The message is the trade's code.
      if sqlerrm not in ('TRADING_HALTED', 'MARKET_CLOSED', 'TICKER_PAUSED') then
        update public.limit_orders
           set status = 'failed',
               error_code = left(sqlerrm, 64),
               triggered_at = now()
         where id = o.id;
      end if;
    end;
  end loop;
  return v_filled;
end $function$
  $ddl$;
end $migration$;

commit;
