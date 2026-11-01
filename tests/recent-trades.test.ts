import test from "node:test";
import assert from "node:assert/strict";
import { recentTrades, nextTradeExpiry } from "../lib/recent-trades";

test("trade display expires after 24 hours without changing records", () => {
  const now = Date.parse("2026-11-01T12:00:00Z");
  const rows = [{ executed_at: "2026-11-01T11:00:00Z" }, { executed_at: "2026-10-31T12:00:00Z" }, { executed_at: "invalid" }];
  assert.deepEqual(recentTrades(rows, now), [rows[0]]);
  assert.equal(nextTradeExpiry(rows, now), Date.parse("2026-11-02T11:00:00Z"));
  assert.deepEqual(recentTrades(rows, Date.parse("2026-11-02T11:00:00Z")), []);
  assert.equal(rows.length, 3);
});
