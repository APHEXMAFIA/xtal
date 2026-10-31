import test from "node:test";
import assert from "node:assert/strict";
import { localQuote } from "../lib/trade-preview";
import { applyMarket } from "../lib/market-state";
import { validateMarket, validateSnapshot, messages } from "../lib/wire-api";
import { cooldownNote, pausedNote } from "../lib/pump-guard";
import { liveTicker } from "../lib/live-display";
import type { SnapshotResponse, WireMarket } from "../lib/wire";

const at = "2026-10-30T23:00:00Z";
const later = "2026-10-30T23:03:00Z";
function snapshot(): SnapshotResponse {
  return { snapshot: { server_time: at, version: "1", season: { id: "1", starts_at: at, ends_at: "2026-11-01T20:00:00Z", status: "open" }, rules: { fee_bps: "100", min_trade_cash: "100", max_trade_pct_bps: "500", max_trade_floor_cash: "5000" }, player: { username: "orbit_test", display_name: "", in_season: true, cash: "5000", start_cash: "5000", net_worth: "5269", pct_return_bps: "0", rank: "1", last_receipt_id: null }, tickers: [{ id: "1", symbol: "MOON", name: "Moon", pool_cash: "27500", pool_coins: "100000000", price_e8: "27500", seed_cash: "27500", seed_coins: "100000000", change_bps: "0", max_trade_cash: "5000" }], holdings: [{ ticker_id: "1", coins: "1000000", liquidation_value: "269" }] }, leaderboard: [], seasons: [] };
}
const buy = { tickerId: "1", side: "buy" as const, amount: "1000" };
const sell = { tickerId: "1", side: "sell" as const, amount: "500000" };

test("a paused coin cannot be previewed for buying or selling", () => {
  const s = snapshot();
  s.snapshot.tickers[0].paused_until = later;
  assert.equal(validateSnapshot(s).snapshot.tickers[0].paused_until, later);
  assert.equal(localQuote(s.snapshot, buy).code, "TICKER_PAUSED");
  assert.equal(localQuote(s.snapshot, sell).code, "TICKER_PAUSED");
  assert.ok(messages.TICKER_PAUSED);
  // once the server clock passes the pause, trading previews normally
  s.snapshot.server_time = "2026-10-30T23:03:01Z";
  assert.equal(localQuote(s.snapshot, buy).code, "OK");
});

test("selling inside the cooldown is refused with the time it opens; buying is not", () => {
  const s = snapshot();
  s.snapshot.holdings[0].sellable_at = later;
  assert.equal(localQuote(s.snapshot, sell).code, "SELL_COOLDOWN");
  assert.equal(localQuote(s.snapshot, buy).code, "OK");
  assert.match(cooldownNote("MOON", later, at)!, /^You can sell MOON at .+, 5 minutes after your last buy\.$/);
  assert.equal(cooldownNote("MOON", later, later), null);
  assert.equal(pausedNote("MOON", null, at), null);
});

test("market updates carry pause and cooldown state into the snapshot", () => {
  const m: WireMarket = { version: "2", changed: true, season: { id: "1", status: "open" }, server_time: at, poll_ms: 15000, pools: [{ ticker_id: "1", cash: "28000", coins: "100000000", paused_until: later }], ticks: [], ticks_truncated: false, me: { cash: "4900", holdings: [{ ticker_id: "1", coins: "1200000", sellable_at: later }], last_receipt_id: "7" } };
  const next = applyMarket(snapshot(), validateMarket(m));
  assert.equal(next.snapshot.tickers[0].paused_until, later);
  assert.equal(next.snapshot.holdings[0].sellable_at, later);
  assert.equal(liveTicker(next.snapshot.tickers[0], "open").pausedUntil, later);
  assert.throws(() => validateMarket({ ...m, pools: [{ ...m.pools![0], paused_until: "soon" }] }));
});
