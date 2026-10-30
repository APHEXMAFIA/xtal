-- Per-trade cap: the larger of MAX_TRADE_PCT_BPS of the pool and START_BALANCE.
-- Any player can spend up to their starting balance in one trade; the pool share only
-- limits players who have grown richer than that. Same rule in lib/economy.ts.
do $$ declare d text;
  old text := $o$  max_cash := div(p_pool_cash::numeric * xtal_private.cfg('MAX_TRADE_PCT_BPS'), 10000);$o$;
begin
  d := pg_get_functiondef('xtal_private.evaluate_trade(text,bigint,bigint,bigint,bigint,bigint)'::regprocedure);
  if position(old in d) = 0 then raise exception 'unexpected evaluate_trade body'; end if;
  execute replace(d, old, $n$  max_cash := greatest(div(p_pool_cash::numeric * xtal_private.cfg('MAX_TRADE_PCT_BPS'), 10000),
                       xtal_private.cfg('START_BALANCE'));$n$);
end $$;

-- The snapshot reports the floor in rules and applies it to each ticker's max_trade_cash.
do $$ declare d text;
  r_old text := $o$'max_trade_pct_bps', xtal_private.cfg('MAX_TRADE_PCT_BPS')::text)$o$;
  t_old text := $o$'max_trade_cash', div(p.cash::numeric * xtal_private.cfg('MAX_TRADE_PCT_BPS'), 10000)::text)$o$;
begin
  d := pg_get_functiondef('xtal_private.launch_inner_get_snapshot()'::regprocedure);
  if position(r_old in d) = 0 or position(t_old in d) = 0 then raise exception 'unexpected snapshot body'; end if;
  d := replace(d, r_old, $n$'max_trade_pct_bps', xtal_private.cfg('MAX_TRADE_PCT_BPS')::text,
      'max_trade_floor_cash', xtal_private.cfg('START_BALANCE')::text)$n$);
  d := replace(d, t_old, $n$'max_trade_cash', greatest(div(p.cash::numeric * xtal_private.cfg('MAX_TRADE_PCT_BPS'), 10000),
                                         xtal_private.cfg('START_BALANCE'))::text)$n$);
  execute d;
end $$;
