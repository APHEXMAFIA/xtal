import test from "node:test";
import assert from "node:assert/strict";
import { buildCandles, nearestCandle } from "../lib/candles";
import type { ChartObservation } from "../lib/chart-display";

const obs = (x: number, y: number, atoms: string, at: string): ChartObservation => ({
  x,
  y,
  atoms,
  scale: 4,
  at,
});

test("buildCandles returns empty array for empty input", () => {
  assert.deepEqual(buildCandles([]), []);
});

test("buildCandles groups observations into exact BigInt OHLC candles", () => {
  const points = [
    obs(0, 60, "10000", "2026-12-28T20:00:00Z"),
    obs(10, 20, "14000", "2026-12-28T20:00:10Z"),
    obs(20, 70, "9000", "2026-12-28T20:00:20Z"),
    obs(30, 40, "12000", "2026-12-28T20:00:30Z"),
    obs(300, 30, "13000", "2026-12-28T20:05:00Z"),
    obs(320, 55, "11000", "2026-12-28T20:05:20Z"),
  ];
  const candles = buildCandles(points, 4);
  assert.equal(candles.length, 2);

  assert.equal(candles[0].open, "10000");
  assert.equal(candles[0].high, "14000");
  assert.equal(candles[0].low, "9000");
  assert.equal(candles[0].close, "12000");
  assert.equal(candles[0].up, true);
  assert.equal(candles[0].count, 4);

  assert.equal(candles[1].open, "13000");
  assert.equal(candles[1].high, "13000");
  assert.equal(candles[1].low, "11000");
  assert.equal(candles[1].close, "11000");
  assert.equal(candles[1].up, false);
  assert.equal(candles[1].count, 2);
});

test("buildCandles preserves BigInt precision beyond Number.MAX_SAFE_INTEGER", () => {
  const points = [
    obs(0, 50, "9007199254740993", "2026-12-28T20:00:00Z"),
    obs(10, 40, "9007199254740995", "2026-12-28T20:00:10Z"),
  ];
  const candles = buildCandles(points, 1);
  assert.equal(candles[0].open, "9007199254740993");
  assert.equal(candles[0].high, "9007199254740995");
  assert.equal(candles[0].close, "9007199254740995");
  assert.equal(candles[0].up, true);
});

test("buildCandles handles single observation as flat green doji", () => {
  const candles = buildCandles([obs(100, 40, "5000", "2026-12-28T20:00:00Z")], 10);
  assert.equal(candles.length, 1);
  assert.equal(candles[0].open, "5000");
  assert.equal(candles[0].high, "5000");
  assert.equal(candles[0].low, "5000");
  assert.equal(candles[0].close, "5000");
  assert.equal(candles[0].up, true);
});

test("nearestCandle returns the closest candle index", () => {
  const candles = buildCandles([
    obs(0, 60, "10000", "2026-12-28T20:00:00Z"),
    obs(320, 40, "12000", "2026-12-28T20:05:00Z"),
  ], 4);
  assert.equal(nearestCandle(candles, 10), 0);
  assert.equal(nearestCandle(candles, 310), 1);
  assert.equal(nearestCandle([], 100), -1);
});
