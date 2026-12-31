import test from "node:test";
import assert from "node:assert/strict";
import { windowChangeBps, windowLabel, holdWhileUpdating, HOLD_MS, type RangeView } from "../lib/window-change";

const now = Date.parse("2026-10-30T23:00:00Z");
const at = (minAgo: number, price_e8: string) => ({ t: new Date(now - minAgo * 60000).toISOString(), version: "1", price_e8 });

test("change uses the real held-price anchor at the start of the chart window", () => {
  const points = [at(90, "100000"), at(55, "200000"), at(5, "150000")];
  assert.equal(windowChangeBps(points, 60, now, "150000"), "5000");
  assert.equal(windowChangeBps(points, 10, now, "180000"), "-1000");
});

test("a falling coin is negative over the window even when it is up for the season", () => {
  assert.equal(windowChangeBps([at(60, "720000")], 60, now, "624200"), "-1330");
});

test("no history means no window change; no move inside the window is zero", () => {
  assert.equal(windowChangeBps([], 60, now, "1"), null);
  assert.equal(windowChangeBps(undefined, 60, now, "1"), null);
  assert.equal(windowChangeBps([at(90, "500")], 60, now, "500"), "0");
});

test("labels", () => {
  assert.equal(windowLabel(60), "past hour");
  assert.equal(windowLabel(10), "past 10 min");
});

test("the last complete chart is held briefly while the next price point arrives", () => {
  const ready: RangeView = { points: [], bps: "120", status: "ready" };
  const updating: RangeView = { points: [], bps: null, status: "updating" };
  const held = { key: "1:60", view: ready, at: 1000 };
  assert.equal(holdWhileUpdating(updating, held, "1:60", 4000), ready);
  assert.equal(holdWhileUpdating(updating, held, "1:10", 4000), updating);
  assert.equal(holdWhileUpdating(updating, held, "1:60", 1000 + HOLD_MS + 1), updating);
  assert.equal(holdWhileUpdating({ ...updating, status: "unavailable" }, held, "1:60", 4000).status, "unavailable");
});
