-- Pump-and-dump protection.
-- 1. Sell cooldown: a player cannot sell a coin until SELL_COOLDOWN_SECONDS after their latest buy of it.
-- 2. Price band: when a player's trade leaves a coin's price PRICE_BAND_BPS or more away from its price
--    PRICE_BAND_WINDOW_SECONDS earlier, the trade stands and player trading on that coin pauses for
--    PRICE_BAND_PAUSE_SECONDS. The reference never reaches back past the end of the previous pause, so a
--    coin is not paused again for the move that already paused it. The engine keeps running (its daily
--    event schedule depends on the live coin list). A value of 0 disables either rule.
insert into public.config (key, value) values
  ('SELL_COOLDOWN_SECONDS', 300), ('PRICE_BAND_BPS', 2500),
  ('PRICE_BAND_WINDOW_SECONDS', 300), ('PRICE_BAND_PAUSE_SECONDS', 180)
on conflict (key) do nothing;

alter table public.pools add column paused_until timestamptz;

create function xtal_private.sellable_at(p_uid uuid, p_season bigint, p_ticker bigint)
returns timestamptz language sql stable set search_path = '' as $$
  select t from (
    select max(l.created_at) + make_interval(secs => xtal_private.cfg('SELL_COOLDOWN_SECONDS')) t
      from public.ledger l
     where l.user_id = p_uid and l.season_id = p_season and l.ticker_id = p_ticker and l.type = 'buy') x
   where xtal_private.cfg('SELL_COOLDOWN_SECONDS') > 0 and t > now()
$$;
revoke all on function xtal_private.sellable_at(uuid, bigint, bigint) from public, anon, authenticated, service_role;

create function xtal_private.price_band_check(p_ticker bigint) returns void
language plpgsql set search_path = '' as $$
declare p public.pools%rowtype; r record; v_band bigint := xtal_private.cfg('PRICE_BAND_BPS');
begin
  if v_band <= 0 then return; end if;
  select * into p from public.pools where ticker_id = p_ticker;
  -- price at the start of the window (or at the end of the last pause, if later)
  select pt.cash, pt.coins into r from xtal_private.price_ticks pt
   where pt.ticker_id = p_ticker
     and pt.created_at <= greatest(now() - make_interval(secs => xtal_private.cfg('PRICE_BAND_WINDOW_SECONDS')),
                                   coalesce(p.paused_until, '-infinity'))
   order by pt.created_at desc, pt.version desc limit 1;
  if not found then return; end if;
  if abs(p.cash::numeric * r.coins * 10000 / (p.coins::numeric * r.cash) - 10000) >= v_band then
    update public.pools set paused_until = now() + make_interval(secs => xtal_private.cfg('PRICE_BAND_PAUSE_SECONDS'))
     where ticker_id = p_ticker;
  end if;
end $$;
revoke all on function xtal_private.price_band_check(bigint) from public, anon, authenticated, service_role;

-- Patch existing functions in place; each anchor must match exactly once.
do $$
declare
  f text; d text; i integer;
  patches text[][] := array[
    ['xtal_private.launch_inner_execute_trade(bigint,text,bigint,bigint)',
     $o$  select * into v_pool from public.pools where ticker_id = p_ticker_id for update;
  if not found then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;
$o$, $n$  select * into v_pool from public.pools where ticker_id = p_ticker_id for update;
  if not found then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;
  if v_pool.paused_until > v_now then perform xtal_private.raise_code('TICKER_PAUSED'); end if;
$n$],
    ['xtal_private.launch_inner_execute_trade(bigint,text,bigint,bigint)',
     $o$    perform xtal_private.raise_code('RATE_LIMITED');
  end if;
$o$, $n$    perform xtal_private.raise_code('RATE_LIMITED');
  end if;
  if p_side = 'sell' and xtal_private.sellable_at(v_uid, v_season.id, p_ticker_id) is not null then
    perform xtal_private.raise_code('SELL_COOLDOWN');
  end if;
$n$],
    ['xtal_private.launch_inner_execute_trade(bigint,text,bigint,bigint)',
     $o$  perform xtal_private.engine_touch_ema(p_ticker_id);
$o$, $n$  perform xtal_private.price_band_check(p_ticker_id);
  perform xtal_private.engine_touch_ema(p_ticker_id);
$n$],
    ['xtal_private.launch_inner_quote_trade(bigint,text,bigint)',
     $o$  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_A_PLAYER'); end if;
$o$, $n$  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_A_PLAYER'); end if;
  if v_pool.paused_until > now() then
    return jsonb_build_object('ok', false, 'code', 'TICKER_PAUSED', 'season_id', v_season.id::text,
                              'paused_until', v_pool.paused_until);
  end if;
  if p_side = 'sell' and xtal_private.sellable_at(v_uid, v_season.id, p_ticker_id) is not null then
    return jsonb_build_object('ok', false, 'code', 'SELL_COOLDOWN', 'season_id', v_season.id::text,
                              'sellable_at', xtal_private.sellable_at(v_uid, v_season.id, p_ticker_id));
  end if;
$n$],
    ['xtal_private.launch_inner_get_snapshot()',
     $o$xtal_private.cfg('START_BALANCE'))::text)
             order by t.symbol)$o$,
     $n$xtal_private.cfg('START_BALANCE'))::text,
               'paused_until', case when p.paused_until > now() then p.paused_until end)
             order by t.symbol)$n$],
    ['xtal_private.launch_inner_get_snapshot()',
     $o$'liquidation_value', xtal_private.liquidation_value(p.cash, p.coins, h.coins)::text)$o$,
     $n$'liquidation_value', xtal_private.liquidation_value(p.cash, p.coins, h.coins)::text,
               'sellable_at', xtal_private.sellable_at(v_uid, v_season.id, h.ticker_id))$n$],
    ['xtal_private.launch_inner_get_market(bigint)',
     $o$jsonb_build_object('ticker_id', p.ticker_id::text, 'cash', p.cash::text,
                                          'coins', p.coins::text)$o$,
     $n$jsonb_build_object('ticker_id', p.ticker_id::text, 'cash', p.cash::text,
                                          'coins', p.coins::text,
                                          'paused_until', case when p.paused_until > now() then p.paused_until end)$n$],
    ['xtal_private.launch_inner_get_market(bigint)',
     $o$jsonb_build_object('ticker_id', h.ticker_id::text, 'coins', h.coins::text)$o$,
     $n$jsonb_build_object('ticker_id', h.ticker_id::text, 'coins', h.coins::text,
                                                    'sellable_at', xtal_private.sellable_at(v_uid, v_season.id, h.ticker_id))$n$]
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
