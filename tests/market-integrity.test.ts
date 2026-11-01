import test from "node:test";
import assert from "node:assert/strict";
import { marketRangeView } from "../lib/window-change";
import { direction } from "../lib/market";
import { percentText } from "../lib/live-display";
import { MarketStore } from "../lib/market-store";
import type { WireChartPoint, SnapshotResponse } from "../lib/wire";
const now = Date.parse("2026-11-02T15:00:00Z");
function points(prices: string[]): WireChartPoint[] {
  return prices.map((price_e8, i) => ({ price_e8, version: String(i + 1), t: new Date(now - (prices.length - 1 - i) * 3600000 / (prices.length - 1)).toISOString() }));
}
for (const [prices, expected, color] of [
  [["1000000", "1040000"], "+4.00", "positive"],
  [["1000000", "960000"], "−4.00", "negative"],
  [["1000000", "1000000"], "0.00", "neutral"],
  [["1000000", "1100000", "1060000"], "+6.00", "positive"],
  [["1000000", "900000", "940000"], "−6.00", "negative"],
  [["1000000", "999999"], "0.00", "neutral"],
  [["1000000", "1000001"], "0.00", "neutral"],
] as const) test(`one range basis: ${prices.join(" → ")} is ${expected}% and ${color}`, () => {
  const p = points([...prices]);
  const view = marketRangeView(p, 60, now, prices.at(-1));
  assert.equal(view.status, "ready");
  assert.equal(percentText(view.bps!), expected);
  assert.equal(direction(percentText(view.bps!)), color);
  assert.deepEqual(view.points, p, "uses recorded points, not an invented curve");
});
test("crossing the baseline changes the same range metric and neutralizes rounded zero", () => {
  for (const [last, expected] of [["1040000", "positive"], ["960000", "negative"], ["1000000", "neutral"], ["1040000", "positive"]]) {
    const view = marketRangeView(points(["1000000", last]), 60, now, last);
    assert.equal(direction(percentText(view.bps!)), expected);
  }
});
test("missing/short/zero-reference/partial histories do not invent a return", () => {
  assert.equal(marketRangeView(undefined, 60, now, "100").status, "loading");
  assert.equal(marketRangeView([], 60, now, "100").bps, null);
  const recent = [{ t: new Date(now - 1000).toISOString(), version: "1", price_e8: "100" }];
  assert.equal(marketRangeView(recent, 60, now, "100").status, "insufficient");
  assert.equal(marketRangeView(points(["0", "104"]), 60, now, "104").status, "unavailable");
  assert.equal(marketRangeView(points(["100", "104"]), 60, now, "106").status, "updating");
  assert.equal(marketRangeView(points(["100", "104"]), 60, now, "104", true).bps, null);
});
test("a missing ticker delta refills one watched chart once per version, never snapshot/ticks", async () => {
  const s: SnapshotResponse = { snapshot: { version: "1", server_time: new Date(now).toISOString(), season: { id: "1", status: "open", starts_at: "2026-11-01T00:00:00Z", ends_at: "2026-11-09T00:00:00Z" },
    rules: { fee_bps: "100", min_trade_cash: "100", max_trade_pct_bps: "500" }, player: { username: "orbit_test", display_name: "", in_season: true, cash: "5000", start_cash: "5000", net_worth: "5000", pct_return_bps: "0", rank: "1", last_receipt_id: null },
    holdings: [], tickers: [{ id: "1", symbol: "MOON", name: "Synthetic", pool_cash: "1000000", pool_coins: "100000000", price_e8: "1000000", max_trade_cash: "50000", seed_cash: "1000000", seed_coins: "100000000", change_bps: "0" }] }, leaderboard: [], seasons: [] };
  let charts = 0, snapshots = 0;
  const store = new MarketStore(() => {}, { snapshot: async () => { snapshots++; return s; }, market: async () => { throw Error(); }, chart: async () => {
    charts++; return { ticker_id: "1", minutes: 60, bucket_seconds: 15, from: new Date(now - 3600000).toISOString(), to: new Date(now).toISOString(), market_version: charts === 1 ? "1" : "2", points: points(charts === 1 ? ["1000000", "1000000"] : ["1000000", "1040000"]) };
  } });
  await store.snapshot(); const stop = store.watch("1", 60);
  for (let i=0;i<12;i++) await Promise.resolve();
  const delta = { version: "2", changed: true, season: { id: "1", status: "open" as const }, pools: [{ ticker_id: "1", cash: "1040000", coins: "100000000" }], ticks: [], ticks_truncated: false };
  await store.receive(delta);
  for (let i=0;i<12;i++) await Promise.resolve();
  await store.receive(delta);
  assert.equal(charts, 2);
  assert.equal(snapshots, 1);
  assert.equal(store.charts["1:60"].at(-1)?.price_e8, "1040000");
  stop(); store.stop();
});
test("a chart window newer than the snapshot requests an immediate leader refresh", async () => {
  const s: SnapshotResponse = { snapshot: { version: "1", server_time: new Date(now).toISOString(), season: { id: "1", status: "open", starts_at: "2026-11-01T00:00:00Z", ends_at: "2026-11-09T00:00:00Z" },
    rules: { fee_bps: "100", min_trade_cash: "100", max_trade_pct_bps: "500" }, player: { username: "orbit_test", display_name: "", in_season: true, cash: "5000", start_cash: "5000", net_worth: "5000", pct_return_bps: "0", rank: "1", last_receipt_id: null },
    holdings: [], tickers: [{ id: "1", symbol: "MOON", name: "Synthetic", pool_cash: "1000000", pool_coins: "100000000", price_e8: "1000000", max_trade_cash: "50000", seed_cash: "1000000", seed_coins: "100000000", change_bps: "0" }] }, leaderboard: [], seasons: [] };
  let requested = 0;
  const chartTime = now + 1200;
  const anchor = { t: new Date(chartTime - 3600000).toISOString(), version: "1", price_e8: "1000000" };
  const store = new MarketStore(() => {}, { snapshot: async () => s, market: async () => { throw Error(); }, chart: async () => ({
    ticker_id: "1", minutes: 60, bucket_seconds: 15, from: anchor.t, to: new Date(chartTime).toISOString(), market_version: "1", points: [anchor],
  }) }, Date.now, undefined, () => requested++);
  await store.snapshot();
  await store.chart("1", 60, true);
  assert.equal(marketRangeView(store.charts["1:60"], 60, now, "1000000").status, "insufficient");
  assert.equal(requested, 1);
  await store.receive({ version: "1", changed: false, season: { id: "1", status: "open" }, server_time: new Date(chartTime).toISOString() });
  assert.equal(marketRangeView(store.charts["1:60"], 60, chartTime, "1000000").status, "ready");
  store.stop();
});
