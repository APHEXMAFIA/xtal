import test from "node:test";
import assert from "node:assert/strict";
import {
  computeAllocation,
  computeTradeInsights,
  formatBpsPercent,
  formatSignedCash,
} from "../lib/wallet-insights";
import type { WireSnapshot, WireTrade } from "../lib/wire";

const at = "2026-12-28T20:00:00Z";
const snapshot: WireSnapshot = {
  version: "1",
  server_time: at,
  season: { id: "12", starts_at: at, ends_at: "2027-01-04T02:00:00Z", status: "open" },
  rules: { fee_bps: "100", min_trade_cash: "100", max_trade_pct_bps: "500" },
  player: {
    username: "test_trader",
    display_name: "",
    in_season: true,
    cash: "2000",
    start_cash: "5000",
    net_worth: "10000",
    pct_return_bps: "10000",
    rank: "1",
    last_receipt_id: "3",
  },
  tickers: [
    { id: "1", symbol: "LOSI", name: "LOSI", pool_cash: "150000", pool_coins: "1000000", price_e8: "15000000", max_trade_cash: "7500", seed_cash: "150000", seed_coins: "1000000", change_bps: "0" },
    { id: "2", symbol: "VORT", name: "VORT", pool_cash: "150000", pool_coins: "1000000", price_e8: "15000000", max_trade_cash: "7500", seed_cash: "150000", seed_coins: "1000000", change_bps: "0" },
  ],
  holdings: [
    { ticker_id: "1", coins: "500000", liquidation_value: "6000" },
    { ticker_id: "2", coins: "200000", liquidation_value: "2000" },
  ],
};

test("computeAllocation computes exact cash vs invested percentages and heavy bag warning", () => {
  const alloc = computeAllocation(snapshot);
  assert.equal(alloc.netWorth, "10000");
  assert.equal(alloc.cashPctBps, 2000);
  assert.equal(alloc.investedPctBps, 8000);
  assert.equal(alloc.topCoin?.label, "LOSI");
  assert.equal(alloc.topCoin?.pctBps, 6000);
  assert.equal(alloc.heavyBagWarning, true);
});

test("computeTradeInsights calculates weighted cost basis, realized/unrealized P&L, fees, and win rate", () => {
  const trades: WireTrade[] = [
    {
      receipt_id: "1",
      ticker_id: "1",
      side: "buy",
      gross_cash: "10000",
      fee: "100",
      net_cash: "9900",
      coins: "1000000",
      executed_at: "2026-12-28T20:00:00Z",
    },
    {
      receipt_id: "2",
      ticker_id: "1",
      side: "sell",
      gross_cash: "6000",
      fee: "60",
      net_cash: "5940",
      coins: "500000",
      executed_at: "2026-12-28T20:05:00Z",
    },
    {
      receipt_id: "3",
      ticker_id: "2",
      side: "buy",
      gross_cash: "2500",
      fee: "25",
      net_cash: "2475",
      coins: "200000",
      executed_at: "2026-12-28T20:10:00Z",
    },
  ];
  const res = computeTradeInsights(trades, snapshot.holdings, snapshot.tickers, "10000");
  assert.equal(res.totalVolumeCash, "18500");
  assert.equal(res.totalFeesCash, "185");
  // Sold half of 10000 cost basis (5000) for 5940 net -> +940 realized
  assert.equal(res.realizedPnlCash, "940");
  // Remaining LOSI: 6000 - 5000 = +1000; VORT: 2000 - 2500 = -500 -> +500 total unrealized
  assert.equal(res.unrealizedPnlCash, "500");
  assert.equal(res.buyCount, 2);
  assert.equal(res.sellCount, 1);
  assert.equal(res.winCount, 1);
  assert.equal(res.lossCount, 0);
  assert.equal(res.winRateBps, 10000);
  assert.equal(res.avgHoldMinutes, 5);
  assert.equal(res.handsLabel, "Paper hands");
  assert.equal(res.bestTrade?.symbol, "LOSI");
  assert.equal(res.bestTrade?.pnlCash, "940");
  assert.equal(res.mostTraded?.symbol, "LOSI");
  assert.equal(res.mostTraded?.count, 2);
});

test("format helpers handle positive, negative, zero, and null", () => {
  assert.equal(formatBpsPercent(1250), "+12.50%");
  assert.equal(formatBpsPercent(-340), "−3.40%");
  assert.equal(formatBpsPercent(null), "—");
  const fmt = (v: string) => (Number(v) / 100).toFixed(2);
  assert.equal(formatSignedCash("500", fmt), "+5.00 XT");
  assert.equal(formatSignedCash("-250", fmt), "−2.50 XT");
  assert.equal(formatSignedCash("0", fmt), "0.00 XT");
});
