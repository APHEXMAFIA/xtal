// Season One sell rule (supabase/migrations/20261102020107_opening_readiness_fixes.sql): a sale of the player's WHOLE
// holding is exempt from the minimum trade value only. Mirrors xtal_private.evaluate_trade; backend/tests/parity.test.ts
// and backend/tests/season-one.test.ts check the SQL.
import { test } from "node:test";
import assert from "node:assert/strict";
import { calcSell, evaluateTrade, type Rules } from "../lib/economy";

const rules: Rules = { feeBps: 100n, minTrade: 100n, maxTradePctBps: 500n, maxTradeFloor: 5000n };
// the four Season One pools: 1,500.00 XT of cash, coins from floor(150000 * 1e6 / start price)
const pools = {
  XTAL: [150000n, 62_500_000n], ROGUE: [150000n, 375_000_000n], APHEX: [150000n, 100_000_000n], LOSI: [150000n, 28_846_153n],
} as const;

for (const [symbol, [cash, coins]] of Object.entries(pools)) {
  test(`${symbol}: the whole holding of a minimum buy can be sold; a partial sale below the minimum cannot`, () => {
    // 1.00 XT buys net 0.99 XT of coins
    const bought = (coins * 99n) / (cash + 99n);
    const sellAll = evaluateTrade("sell", bought, cash + 99n, coins - bought, null, bought, rules);
    assert.equal(sellAll.code, "OK");
    assert.ok(sellAll.net > 0n && sellAll.gross < rules.minTrade);
    const partial = evaluateTrade("sell", bought - 1n, cash + 99n, coins - bought, null, bought, rules);
    assert.equal(partial.code, "BELOW_MINIMUM");
    // holding more than you have, and a holding that pays nothing, are still refused
    assert.equal(evaluateTrade("sell", bought + 1n, cash + 99n, coins - bought, null, bought, rules).code, "INSUFFICIENT_HOLDINGS");
    assert.equal(evaluateTrade("sell", 1n, cash, coins, null, 1n, rules).code, "ZERO_OUTPUT");
  });
}

test("unknown holdings (null) keep the old rule, and the per-trade maximum still applies to a whole-holding sale", () => {
  assert.equal(evaluateTrade("sell", 19_000n, 150000n, 28_846_153n, null, null, rules).code, "BELOW_MINIMUM");
  const big = 4_000_000n;   // worth more than the 75.00 XT cap on this pool
  assert.equal(calcSell(150000n, 28_846_153n, big, 100n).gross > 7500n, true);
  assert.equal(evaluateTrade("sell", big, 150000n, 28_846_153n, null, big, rules).code, "ABOVE_MAXIMUM");
});
