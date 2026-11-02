-- Sell the whole holding even when it is worth less than the minimum trade (OPTIONAL, needs the owner's approval).
--
-- Problem: MIN_TRADE (1.00 XT) applies to sells by gross value. A 1.00 XT buy is worth 0.98 XT gross after the fee and
-- rounding, so it cannot be sold back, and any remainder under 1.00 XT after a partial sale is stuck. Rehearsed on all
-- four Season One coins.
--
-- Fix: a sale of exactly the player's whole holding is exempt from the MINIMUM only. Everything else is unchanged: the
-- per-trade maximum, fee, rounding, the zero-output refusal (a holding worth under about 0.02 XT still cannot be sold
-- because it would pay nothing), the sell cooldown, and the minimum for every buy and every partial sale.
-- evaluate_trade is what both quote_trade and execute_trade use, so a quote and its execution still agree. The same
-- rule must be applied in lib/economy.ts evaluateTrade (parity test).
do $$ declare d text;
  a text := $o$    elsif gross < v_min then code := 'BELOW_MINIMUM';$o$;
begin
  select pg_get_functiondef('xtal_private.evaluate_trade(text,bigint,bigint,bigint,bigint,bigint)'::regprocedure) into d;
  if position(a in d) = 0 or position(a in substr(d, position(a in d) + 1)) > 0 then
    raise exception 'unexpected evaluate_trade body';
  end if;
  execute replace(d, a, $n$    elsif gross < v_min and not (p_held_coins is not null and p_amount = p_held_coins) then code := 'BELOW_MINIMUM';$n$);
end $$;
