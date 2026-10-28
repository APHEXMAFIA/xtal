-- Economy: pure AMM math, trade evaluation, quote, execution, valuation, read projections.
-- Every intermediate product is computed in exact numeric and divided with div()
-- (integer quotient); numeric '/' rounds and is never used on money paths.

-- Reset/join/trade coordination key. Trades and joins take it shared;
-- the weekly reset and the invariant check take it exclusive.
create function xtal_private.season_lock_key() returns bigint
language sql immutable set search_path = '' as $$ select 7305421001::bigint $$;

create function xtal_private.cfg(p_key text) returns bigint
language sql stable set search_path = '' as $$
  select value from public.config where key = p_key
$$;

-- floor(a / b) for b > 0, correct for negative a.
create function xtal_private.floor_div(a numeric, b numeric) returns numeric
language sql immutable strict set search_path = '' as $$
  select case when mod(a, b) <> 0 and (a < 0) <> (b < 0) then div(a, b) - 1 else div(a, b) end
$$;

-- ceil(a / b) for a >= 0, b > 0.
create function xtal_private.ceil_div(a numeric, b numeric) returns numeric
language sql immutable strict set search_path = '' as $$
  select div(a + b - 1, b)
$$;

-- Buy with c cash spent.
create function xtal_private.calc_buy(
  p_pool_cash bigint, p_pool_coins bigint, p_cash bigint, p_fee_bps bigint,
  out fee bigint, out net bigint, out coins_out bigint)
language plpgsql immutable strict set search_path = '' as $$
begin
  fee := xtal_private.ceil_div(p_cash::numeric * p_fee_bps, 10000);
  net := p_cash - fee;
  coins_out := div(p_pool_coins::numeric * net, p_pool_cash::numeric + net);
end $$;

-- Sell s coins.
create function xtal_private.calc_sell(
  p_pool_cash bigint, p_pool_coins bigint, p_coins bigint, p_fee_bps bigint,
  out gross bigint, out fee bigint, out cash_out bigint)
language plpgsql immutable strict set search_path = '' as $$
begin
  gross := div(p_pool_cash::numeric * p_coins, p_pool_coins::numeric + p_coins);
  fee := xtal_private.ceil_div(gross::numeric * p_fee_bps, 10000);
  cash_out := gross - fee;
end $$;

-- Single source of truth for trade validation, shared by quote and execute.
-- PROVISIONAL (pending decision): limits use the pre-fee cash basis —
--   buy:  gross cash spent c          vs MIN_TRADE and cap
--   sell: gross cash leaving the pool vs MIN_TRADE and cap
--   cap = floor(pool_cash * MAX_TRADE_PCT_BPS / 10000), pool cash before the trade.
create function xtal_private.evaluate_trade(
  p_side text, p_amount bigint,
  p_pool_cash bigint, p_pool_coins bigint,
  p_wallet_cash bigint, p_held_coins bigint,
  out code text, out gross bigint, out fee bigint, out net bigint, out coins bigint,
  out max_cash bigint)
language plpgsql stable set search_path = '' as $$
declare
  v_fee_bps bigint := xtal_private.cfg('FEE_BPS');
  v_min bigint := xtal_private.cfg('MIN_TRADE');
begin
  max_cash := div(p_pool_cash::numeric * xtal_private.cfg('MAX_TRADE_PCT_BPS'), 10000);
  if p_side is null or p_side not in ('buy', 'sell') then code := 'INVALID_SIDE'; return; end if;
  if p_amount is null or p_amount <= 0 then code := 'INVALID_AMOUNT'; return; end if;

  if p_side = 'buy' then
    gross := p_amount;
    select b.fee, b.net, b.coins_out into fee, net, coins
      from xtal_private.calc_buy(p_pool_cash, p_pool_coins, p_amount, v_fee_bps) b;
    if gross < v_min then code := 'BELOW_MINIMUM';
    elsif gross > max_cash then code := 'ABOVE_MAXIMUM';
    elsif coins <= 0 then code := 'ZERO_OUTPUT';
    elsif p_wallet_cash is not null and p_wallet_cash < p_amount then code := 'INSUFFICIENT_CASH';
    else code := 'OK';
    end if;
  else
    coins := p_amount;
    select s.gross, s.fee, s.cash_out into gross, fee, net
      from xtal_private.calc_sell(p_pool_cash, p_pool_coins, p_amount, v_fee_bps) s;
    if p_held_coins is not null and p_held_coins < p_amount then code := 'INSUFFICIENT_HOLDINGS';
    elsif gross < v_min then code := 'BELOW_MINIMUM';
    elsif gross > max_cash then code := 'ABOVE_MAXIMUM';
    elsif net <= 0 then code := 'ZERO_OUTPUT';
    else code := 'OK';
    end if;
  end if;
end $$;

-- Hypothetical full-position liquidation value after fees (ignores MIN_TRADE and cap).
create function xtal_private.liquidation_value(p_pool_cash bigint, p_pool_coins bigint, p_coins bigint)
returns bigint language sql stable set search_path = '' as $$
  select case when p_coins <= 0 then 0::bigint
              else (xtal_private.calc_sell(p_pool_cash, p_pool_coins, p_coins, xtal_private.cfg('FEE_BPS'))).cash_out end
$$;

-- Standings for a season, computed in one statement (one snapshot).
-- pct_return_bps = floor((net_worth - start_cash) * 10000 / start_cash)  (rounds toward -infinity)
-- rank = competition rank (ties share a rank: 1,1,3); display order breaks ties by username.
create function xtal_private.season_standings(p_season_id bigint)
returns table (user_id uuid, username text, cash bigint, start_cash bigint,
               net_worth bigint, pct_return_bps bigint, rank bigint)
language sql stable set search_path = '' as $$
  with nw as (
    select w.user_id, w.cash, w.start_cash,
           w.cash + coalesce((
             select sum(xtal_private.liquidation_value(p.cash, p.coins, h.coins))
               from public.holdings h
               join public.pools p on p.ticker_id = h.ticker_id
              where h.user_id = w.user_id and p.season_id = w.season_id and h.coins > 0), 0)::bigint as net_worth
      from public.wallets w
     where w.season_id = p_season_id
  ), pct as (
    select nw.*, xtal_private.floor_div((nw.net_worth - nw.start_cash)::numeric * 10000, nw.start_cash)::bigint as pct_return_bps
      from nw
  )
  select pct.user_id, pr.username, pct.cash, pct.start_cash, pct.net_worth, pct.pct_return_bps,
         rank() over (order by pct.pct_return_bps desc)
    from pct join public.profiles pr on pr.user_id = pct.user_id
   order by 7, pr.username
$$;

create function xtal_private.raise_code(p_code text) returns void
language plpgsql set search_path = '' as $$
begin
  raise exception '%', p_code using errcode = 'XT400';
end $$;

-- ---------------------------------------------------------------------------
-- execute_trade: the only path that moves player money.
-- Lock order (everywhere): season advisory lock (shared) -> season row -> config halt row
--                          -> ticker row -> pool row -> wallet row -> holding row.
-- ---------------------------------------------------------------------------
create function public.execute_trade(p_ticker_id bigint, p_side text, p_amount bigint)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_season public.seasons%rowtype;
  v_ticker public.tickers%rowtype;
  v_pool public.pools%rowtype;
  v_wallet public.wallets%rowtype;
  v_held bigint;
  v_eval record;
  v_ledger_id bigint;
  v_now timestamptz := now();
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if p_side is null or p_side not in ('buy', 'sell') then perform xtal_private.raise_code('INVALID_SIDE'); end if;
  if p_amount is null or p_amount <= 0 then perform xtal_private.raise_code('INVALID_AMOUNT'); end if;
  if p_ticker_id is null then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;

  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());

  select * into v_season from public.seasons where status = 'open' for share;
  if not found or v_now < v_season.starts_at or v_now >= v_season.ends_at then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;

  if (select value from public.config where key = 'TRADING_HALTED' for share) <> 0 then
    perform xtal_private.raise_code('TRADING_HALTED');
  end if;

  select * into v_ticker from public.tickers
   where id = p_ticker_id and season_id = v_season.id for share;
  if not found or not v_ticker.approved then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;

  select * into v_pool from public.pools where ticker_id = p_ticker_id for update;
  if not found then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;

  select * into v_wallet from public.wallets
   where user_id = v_uid and season_id = v_season.id for update;
  if not found then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;

  select h.coins into v_held from public.holdings h
   where h.user_id = v_uid and h.ticker_id = p_ticker_id for update;
  v_held := coalesce(v_held, 0);

  select * into v_eval from xtal_private.evaluate_trade(
    p_side, p_amount, v_pool.cash, v_pool.coins, v_wallet.cash, v_held);
  if v_eval.code <> 'OK' then perform xtal_private.raise_code(v_eval.code); end if;

  if p_side = 'buy' then
    update public.pools set cash = cash + v_eval.net, coins = coins - v_eval.coins, updated_at = v_now
     where ticker_id = p_ticker_id returning * into v_pool;
    update public.wallets set cash = cash - p_amount
     where user_id = v_uid and season_id = v_season.id returning * into v_wallet;
    insert into public.holdings (user_id, ticker_id, coins) values (v_uid, p_ticker_id, v_eval.coins)
      on conflict (user_id, ticker_id) do update set coins = public.holdings.coins + excluded.coins
      returning coins into v_held;
    insert into public.ledger (season_id, user_id, ticker_id, type, cash_delta, coin_delta, fee,
                               pool_cash_delta, pool_coin_delta, created_at)
      values (v_season.id, v_uid, p_ticker_id, 'buy', -p_amount, v_eval.coins, v_eval.fee,
              v_eval.net, -v_eval.coins, v_now)
      returning id into v_ledger_id;
  else
    update public.pools set cash = cash - v_eval.gross, coins = coins + p_amount, updated_at = v_now
     where ticker_id = p_ticker_id returning * into v_pool;
    update public.wallets set cash = cash + v_eval.net
     where user_id = v_uid and season_id = v_season.id returning * into v_wallet;
    update public.holdings set coins = coins - p_amount
     where user_id = v_uid and ticker_id = p_ticker_id returning coins into v_held;
    insert into public.ledger (season_id, user_id, ticker_id, type, cash_delta, coin_delta, fee,
                               pool_cash_delta, pool_coin_delta, created_at)
      values (v_season.id, v_uid, p_ticker_id, 'sell', v_eval.net, -p_amount, v_eval.fee,
              -v_eval.gross, p_amount, v_now)
      returning id into v_ledger_id;
  end if;

  return jsonb_build_object(
    'receipt_id', v_ledger_id::text,
    'season_id', v_season.id::text,
    'ticker_id', p_ticker_id::text,
    'side', p_side,
    'gross_cash', v_eval.gross::text,
    'fee', v_eval.fee::text,
    'net_cash', v_eval.net::text,
    'coins', v_eval.coins::text,
    'wallet_cash', v_wallet.cash::text,
    'holding_coins', v_held::text,
    'pool_cash', v_pool.cash::text,
    'pool_coins', v_pool.coins::text,
    'executed_at', v_now);
end $$;

-- ---------------------------------------------------------------------------
-- quote_trade: same evaluation, no locks, no writes. Never raises on business rules.
-- ---------------------------------------------------------------------------
create function public.quote_trade(p_ticker_id bigint, p_side text, p_amount bigint)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_season public.seasons%rowtype;
  v_pool public.pools%rowtype;
  v_wallet_cash bigint;
  v_held bigint;
  v_eval record;
  v_code text;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;

  select * into v_season from public.seasons where status = 'open';
  if not found or now() < v_season.starts_at or now() >= v_season.ends_at then
    return jsonb_build_object('ok', false, 'code', 'SEASON_CLOSED');
  end if;
  if xtal_private.cfg('TRADING_HALTED') <> 0 then
    return jsonb_build_object('ok', false, 'code', 'TRADING_HALTED', 'season_id', v_season.id::text);
  end if;

  select p.* into v_pool from public.pools p join public.tickers t on t.id = p.ticker_id
   where p.ticker_id = p_ticker_id and t.season_id = v_season.id and t.approved;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'TICKER_UNAVAILABLE', 'season_id', v_season.id::text);
  end if;

  select w.cash into v_wallet_cash from public.wallets w where w.user_id = v_uid and w.season_id = v_season.id;
  if not found then return jsonb_build_object('ok', false, 'code', 'NOT_A_PLAYER'); end if;
  select coalesce((select h.coins from public.holdings h where h.user_id = v_uid and h.ticker_id = p_ticker_id), 0)
    into v_held;

  select * into v_eval from xtal_private.evaluate_trade(
    p_side, p_amount, v_pool.cash, v_pool.coins, v_wallet_cash, v_held);
  v_code := v_eval.code;

  return jsonb_build_object(
    'ok', v_code = 'OK',
    'code', v_code,
    'season_id', v_season.id::text,
    'ticker_id', p_ticker_id::text,
    'side', p_side,
    'amount', p_amount::text,
    'gross_cash', v_eval.gross::text,
    'fee', v_eval.fee::text,
    'net_cash', v_eval.net::text,
    'coins', v_eval.coins::text,
    'min_cash', xtal_private.cfg('MIN_TRADE')::text,
    'max_cash', v_eval.max_cash::text,
    'pool_cash', v_pool.cash::text,
    'pool_coins', v_pool.coins::text,
    'quoted_at', now());
end $$;

-- ---------------------------------------------------------------------------
-- Read projections for players. Only usernames and percent returns of others.
-- ---------------------------------------------------------------------------
create function public.get_leaderboard(p_season_id bigint default null)
returns table (rank bigint, username text, pct_return_bps text, is_you boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_season public.seasons%rowtype;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if p_season_id is null then
    select * into v_season from public.seasons where status = 'open';
  else
    select * into v_season from public.seasons where id = p_season_id;
  end if;
  if not found then return; end if;

  if v_season.status = 'closed' then
    return query
      select lh.rank::bigint, pr.username, lh.pct_return_bps::text, lh.user_id = v_uid
        from public.leaderboard_history lh join public.profiles pr on pr.user_id = lh.user_id
       where lh.season_id = v_season.id
       order by lh.rank, pr.username;
  else
    return query
      select s.rank, s.username, s.pct_return_bps::text, s.user_id = v_uid
        from xtal_private.season_standings(v_season.id) s;
  end if;
end $$;

create function public.get_snapshot()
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

-- Own trade receipts, newest first. Used to reconcile a trade whose response was lost.
create function public.get_my_trades(p_season_id bigint default null, p_limit integer default 50)
returns table (receipt_id text, ticker_id text, side text, gross_cash text, fee text,
               net_cash text, coins text, executed_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_season_id bigint := p_season_id;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if v_season_id is null then
    select id into v_season_id from public.seasons order by (status = 'open') desc, id desc limit 1;
  end if;
  return query
    select l.id::text, l.ticker_id::text, l.type,
           (case when l.type = 'buy' then -l.cash_delta else -l.pool_cash_delta end)::text,
           l.fee::text,
           (case when l.type = 'buy' then l.pool_cash_delta else l.cash_delta end)::text,
           abs(l.coin_delta)::text, l.created_at
      from public.ledger l
     where l.user_id = v_uid and l.season_id = v_season_id and l.type in ('buy', 'sell')
     order by l.id desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200);
end $$;

create function public.get_seasons()
returns table (id text, starts_at timestamptz, ends_at timestamptz, status text)
language sql stable security definer set search_path = '' as $$
  select s.id::text, s.starts_at, s.ends_at, s.status from public.seasons s
   where auth.uid() is not null order by s.id desc
$$;
