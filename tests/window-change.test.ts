import test from "node:test";
import assert from "node:assert/strict";
import { windowChangeBps, windowLabel } from "../lib/window-change";

const now = Date.parse("2026-10-30T23:00:00Z");
const at = (minAgo: number, price_e8: string) => ({ t: new Date(now - minAgo * 60000).toISOString(), version: "1", price_e8 });

test("change is measured from the first price inside the chart window", () => {
  const points = [at(90, "100000"), at(55, "200000"), at(5, "150000")];
  // window starts 60 min ago: base is the 55-minute-old price 20.0000, current 15.0000
  assert.equal(windowChangeBps(points, 60, now, "150000"), "-2500");
  assert.equal(windowChangeBps(points, 10, now, "180000"), "2000");
});

test("a falling coin is negative over the window even when it is up for the season", () => {
  assert.equal(windowChangeBps([at(50, "720000")], 60, now, "624200"), "-1330");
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
