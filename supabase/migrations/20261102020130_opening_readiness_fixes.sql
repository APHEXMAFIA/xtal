-- Opening readiness.
-- 1. Selling an entire holding is not rejected for being under MIN_TRADE.
--    A partial sale still is. The cap, zero-output check, and insufficient-holdings check stay.
-- 2. A season_clock failure rolls back inside run_job. It must not set TRADING_HALTED,
--    because a later successful reset would otherwise open a market that still rejects trades.
--    A real invariant failure still halts inside run_invariant_check.
-- 3. An Auth insert with no confirmed email is rejected. The app creates users already confirmed.
--    This closes direct public signup that would otherwise consume an invite and leave an unconfirmed account.

create or replace function xtal_private.evaluate_trade(
  p_side text, p_amount bigint, p_pool_cash bigint, p_pool_coins bigint,
  p_wallet_cash bigint, p_held_coins bigint,
  out code text, out gross bigint, out fee bigint, out net bigint, out coins bigint, out max_cash bigint)
returns record language plpgsql stable set search_path = '' as $$
declare
  v_fee_bps bigint := xtal_private.cfg('FEE_BPS');
  v_min bigint := xtal_private.cfg('MIN_TRADE');
begin
  max_cash := greatest(div(p_pool_cash::numeric * xtal_private.cfg('MAX_TRADE_PCT_BPS'), 10000),
                       xtal_private.cfg('START_BALANCE'));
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
    elsif (p_held_coins is null or p_amount is distinct from p_held_coins) and gross < v_min then code := 'BELOW_MINIMUM';
    elsif gross > max_cash then code := 'ABOVE_MAXIMUM';
    elsif net <= 0 then code := 'ZERO_OUTPUT';
    else code := 'OK';
    end if;
  end if;
end $$;

do $$
declare d text := pg_get_functiondef('xtal_private.run_job(text)'::regprocedure);
  old text := $old$    if p_job = 'season_clock' then
      update public.config set value = 1, updated_at = now() where key = 'TRADING_HALTED';
    end if;
$old$;
begin
  if position(old in d) = 0 then return; end if;
  execute replace(d, old, $new$    -- The exception above already rolled the reset back. Leaving TRADING_HALTED
    -- set would make a later successful reset open a market that still rejects trades.
$new$);
end $$;

do $$
declare d text := pg_get_functiondef('xtal_private.on_auth_user_created()'::regprocedure);
  anchor text := E'begin\n';
  patched text := E'begin\n  if new.email_confirmed_at is null then raise exception ''JOIN_REJECTED'' using errcode = ''XT403''; end if;\n';
begin
  if position('email_confirmed_at is null' in d) > 0 then return; end if;
  if position(anchor in d) = 0 then raise exception 'join trigger anchor missing'; end if;
  execute overlay(d placing patched from position(anchor in d) for char_length(anchor));
end $$;
