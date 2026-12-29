import assert from "node:assert/strict";
import { test } from "node:test";
import { lastBuy, placeLastBuy } from "../lib/last-buy";
import type { WireTrade } from "../lib/wire";

const trade = (side: "buy" | "sell", ticker_id: string, gross_cash: string, coins: string, at: string): WireTrade =>
  ({ receipt_id: "1", ticker_id, side, gross_cash, fee: "0", net_cash: gross_cash, coins, executed_at: at });

test("the last buy of this coin, at what was paid per coin", () => {
  const trades = [
    trade("sell", "1", "900", "1000000", "2026-12-27T12:03:00Z"),
    trade("buy", "2", "500", "1000000", "2026-12-27T12:02:00Z"),
    trade("buy", "1", "1000", "8000000", "2026-12-27T12:01:00Z"), // 10.00 XT for 8 coins = 1.25 XT each
    trade("buy", "1", "700", "1000000", "2026-12-27T12:00:00Z"),
  ];
  assert.deepEqual(lastBuy(trades, "1"), { price_e8: "12500", at: "2026-12-27T12:01:00Z" });
  assert.equal(lastBuy(trades, "3"), null);
});

test("it is placed on the chart's own scale, or reported as off it", () => {
  const band = { low: 10000n, high: 20000n, at: 0 };
  const now = Date.parse("2026-12-27T12:10:00Z");
  assert.deepEqual(placeLastBuy({ price_e8: "15000", at: "2026-12-27T12:05:00Z" }, band, 10, now), { y: 41, x: 160 });
  assert.deepEqual(placeLastBuy({ price_e8: "90000", at: "2026-12-27T11:00:00Z" }, band, 10, now), { y: null, x: null });
});
