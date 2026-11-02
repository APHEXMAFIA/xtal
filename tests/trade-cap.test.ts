import test from "node:test";
import assert from "node:assert/strict";
import { evaluateTrade, maxTradeCash } from "../lib/economy";

const rules = { feeBps: 100n, minTrade: 100n, maxTradePctBps: 500n, maxTradeFloor: 5000n };

test("a player can always trade up to the starting balance, even in a small pool", () => {
  // 5% of a 205.94 XT pool is 10.29 XT; the 50 XT floor wins.
  assert.equal(maxTradeCash(20594n, 500n, 5000n), 5000n);
  assert.equal(evaluateTrade("buy", 5000n, 20594n, 1_139_000_000n, 5000n, 0n, rules).code, "OK");
  assert.equal(evaluateTrade("buy", 5001n, 20594n, 1_139_000_000n, 9000n, 0n, rules).code, "ABOVE_MAXIMUM");
});

test("the pool share still caps players richer than the floor in a deep pool", () => {
  assert.equal(maxTradeCash(150000n, 500n, 5000n), 7500n);
  assert.equal(evaluateTrade("buy", 7501n, 150000n, 10n ** 9n, 20000n, 0n, rules).code, "ABOVE_MAXIMUM");
});

test("without a floor from the server the old 5% rule applies", () => {
  assert.equal(maxTradeCash(20594n, 500n), 1029n);
});

test("selling an entire holding under the cash minimum is allowed, and a partial sale is not", () => {
  // LOSI seed: 1,500.00 XT and 28,846,153 coin atoms. A 1.00 XT buy leaves 19,025 atoms,
  // whose sell gross is under 1.00 XT.
  const poolCash = 150000n;
  const poolCoins = 28846153n;
  const held = 19025n;
  assert.equal(evaluateTrade("sell", held, poolCash, poolCoins, 4900n, held, rules).code, "OK");
  assert.equal(evaluateTrade("sell", held - 1n, poolCash, poolCoins, 4900n, held, rules).code, "BELOW_MINIMUM");
  assert.equal(evaluateTrade("sell", 1n, poolCash, poolCoins, 4900n, held, rules).code, "BELOW_MINIMUM");
});
