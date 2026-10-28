import test from "node:test";
import assert from "node:assert/strict";
import {
  amountIssue,
  direction,
  filterTickers,
  type MarketTicker,
} from "../lib/market";
const ticker = (id: string, change: string | null): MarketTicker => ({
  id,
  symbol: id,
  name: `Ticker ${id}`,
  price: null,
  seasonChange: change,
  sampleTrend: null,
  status: "open",
});
const tickers = [
  ticker("UP", "+1.2"),
  ticker("DOWN", "−2.3"),
  ticker("FLAT", "0.00"),
  ticker("UNKNOWN", null),
];
test("search intersects popular selection without treating price gains as activity", () => {
  assert.deepEqual(
    filterTickers(tickers, " down ", "popular", ["DOWN", "FLAT"]).map(
      (t) => t.id,
    ),
    ["DOWN"],
  );
  assert.deepEqual(filterTickers(tickers, "up", "popular", ["DOWN"]), []);
  assert.equal(filterTickers(tickers, "", "all").length, 4);
  assert.deepEqual(filterTickers(tickers, "", "popular"), []);
});
test("zero and missing changes are not gainers or losers", () => {
  assert.equal(direction("-0.0"), "neutral");
  assert.equal(direction(null), "neutral");
  assert.equal(direction("bad"), "neutral");
  assert.equal(direction("-5"), "negative");
});
test("integer intent validation rejects fractional, negative, zero and oversized amounts", () => {
  for (const value of [
    "",
    "0",
    "-1",
    "1.2",
    "1e3",
    "1,000",
    " 1",
    "9223372036854775808",
    "9".repeat(64),
  ])
    assert.ok(amountIssue(value), value);
  assert.equal(amountIssue("100"), null);
  assert.equal(amountIssue("9007199254740993"), null);
  assert.equal(amountIssue("9223372036854775807"), null);
});
