import test from "node:test";
import assert from "node:assert/strict";
import { formatRoundedAmount } from "../lib/format";
import { coins, displayCoins } from "../lib/live-display";

// Coins are stored in millionths; the screen shows two decimals, the stored amount is untouched.
test("coin amounts display with two decimals and keep the exact stored atoms", () => {
  const c = coins("2034567", "GOOB"); // 2.034567 coins
  assert.equal(formatRoundedAmount(c), "2.03");
  assert.equal(c.atoms, "2034567");
  assert.equal(formatRoundedAmount(coins("2035000", "")), "2.04"); // rounds half up
  assert.equal(formatRoundedAmount(coins("1000000", "")), "1.00");
  assert.equal(formatRoundedAmount(coins("4", "")), "0.00"); // dust is hidden, not lost
  assert.equal(formatRoundedAmount(coins("1234567890123", "")), "1,234,567.89");
});

test("small and rounded holdings remain visible and labelled", () => {
  // below one coin: four significant digits, at most six decimals
  assert.equal(displayCoins("4"), "0.000004");
  assert.equal(displayCoins("4975"), "0.004975");
  assert.equal(displayCoins("49751"), "≈0.04975");
  assert.equal(displayCoins("334829"), "≈0.3348");
  assert.equal(displayCoins("100000"), "0.10");
  assert.equal(displayCoins("999999"), "≈1.00");
  // one coin and up: two decimals
  assert.equal(displayCoins("2034567"), "≈2.03");
  assert.equal(displayCoins("1000000"), "1.00");
  assert.equal(displayCoins("0"), "0.00");
});
