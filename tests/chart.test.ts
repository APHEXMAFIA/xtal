import test from "node:test";
import assert from "node:assert/strict";
import { parseChartRange, sampleChartWindow } from "../lib/chart";
test("sample range windows retain the end and expose the full hour without mutating fixtures", () => {
  const points = Array.from({ length: 17 }, (_, i) => i);
  assert.deepEqual(sampleChartWindow(points, 60), points);
  assert.deepEqual(sampleChartWindow(points, 30), points.slice(-9));
  assert.deepEqual(sampleChartWindow(points, 10), points.slice(-4));
  assert.equal(points.length, 17);
  assert.equal(sampleChartWindow(null, 60), null);
  assert.equal(sampleChartWindow([1], 10), null);
});
test("only supported inspect query ranges are accepted", () => {
  assert.equal(parseChartRange("10"), 10);
  assert.equal(parseChartRange("30"), 60);
  assert.equal(parseChartRange("1440"), 1440);
  for (const value of [undefined, "60", "bad", "-10", "1e3"])
    assert.equal(parseChartRange(value), 60);
});
