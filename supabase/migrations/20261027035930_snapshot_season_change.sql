-- Snapshot tickers gain change since season start (read-only, derived from existing pool data;
-- no new stored state). change_bps = floor((pool_cash/pool_coins) / (seed_cash/seed_coins) - 1) in bps.
-- CREATE OR REPLACE keeps the existing grants (authenticated only).

create or replace function public.get_snapshot()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_season public.seasons%rowtype;
  v_me record;
  v_status text;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  select * into v_profile from public.profiles where user_id = v_uid;
  if not found then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;

  select * into v_season from public.seasons where status = 'open';
  if not found then
    select * into v_season from public.seasons order by id desc limit 1;
  end if;

  v_status := case
    when v_season.id is null then 'none'
    when v_season.status = 'closed' or now() >= v_season.ends_at then 'closed'
    when now() < v_season.starts_at then 'pending'
    when xtal_private.cfg('TRADING_HALTED') <> 0 then 'halted'
    else 'open' end;

  select s.* into v_me from xtal_private.season_standings(v_season.id) s where s.user_id = v_uid;

  return jsonb_build_object(
    'server_time', now(),
    'season', case when v_season.id is null then null else jsonb_build_object(
      'id', v_season.id::text, 'starts_at', v_season.starts_at, 'ends_at', v_season.ends_at,
      'status', v_status) end,
    'rules', jsonb_build_object(
      'fee_bps', xtal_private.cfg('FEE_BPS')::text,
      'min_trade_cash', xtal_private.cfg('MIN_TRADE')::text,
      'max_trade_pct_bps', xtal_private.cfg('MAX_TRADE_PCT_BPS')::text),
    'player', jsonb_build_object(
      'username', v_profile.username,
      'display_name', v_profile.display_name,
      'in_season', v_me.user_id is not null,
      'cash', v_me.cash::text,
      'start_cash', v_me.start_cash::text,
      'net_worth', v_me.net_worth::text,
      'pct_return_bps', v_me.pct_return_bps::text,
      'rank', v_me.rank::text,
      'last_receipt_id', (select max(l.id)::text from public.ledger l
                           where l.user_id = v_uid and l.season_id = v_season.id
                             and l.type in ('buy', 'sell'))),
    'tickers', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', t.id::text, 'symbol', t.symbol, 'name', t.name,
               'pool_cash', p.cash::text, 'pool_coins', p.coins::text,
               'price_e8', div(p.cash::numeric * 100000000, p.coins)::text,
               'seed_cash', p.seed_cash::text, 'seed_coins', p.seed_coins::text,
               -- floor((price / seed_price - 1) * 10000), exact integer arithmetic
               'change_bps', xtal_private.floor_div(
                   (p.cash::numeric * p.seed_coins - p.coins::numeric * p.seed_cash) * 10000,
                   p.coins::numeric * p.seed_cash)::text,
               'max_trade_cash', div(p.cash::numeric * xtal_private.cfg('MAX_TRADE_PCT_BPS'), 10000)::text)
             order by t.symbol)
        from public.tickers t join public.pools p on p.ticker_id = t.id
       where t.season_id = v_season.id and t.approved), '[]'::jsonb),
    'holdings', coalesce((
      select jsonb_agg(jsonb_build_object(
               'ticker_id', h.ticker_id::text, 'coins', h.coins::text,
               'liquidation_value', xtal_private.liquidation_value(p.cash, p.coins, h.coins)::text)
             order by t.symbol)
        from public.holdings h
        join public.pools p on p.ticker_id = h.ticker_id
        join public.tickers t on t.id = h.ticker_id
       where h.user_id = v_uid and p.season_id = v_season.id and h.coins > 0), '[]'::jsonb));
end $$;
