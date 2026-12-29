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

  // Open is the first price inside this interval, not the previous candle's close.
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

test("windowed candles are fixed slots of the window and empty slots produce no candle", () => {
  const start = Date.parse("2026-12-28T20:00:00Z");
  const end = start + 10 * 60000; // a 10m range: 28 slots of 600000 / 28 ms each
  const slot = 600000 / 28;
  const points = [
    obs(0, 50, "10000", new Date(start).toISOString()),
    obs(90, 40, "12000", new Date(start + 4.5 * slot).toISOString()),
    obs(90.5, 30, "11000", new Date(start + 4.9 * slot).toISOString()),
    obs(320, 20, "9000", new Date(end - 1000).toISOString()),
  ];
  const candles = buildCandles(points, 28, { start, end });

  assert.equal(candles.length, 3, "slots 0, 4 and 27 have prices; the rest are empty");
  assert.equal(candles[0].startAt, new Date(start).toISOString());
  assert.equal(candles[0].endAt, new Date(start + slot).toISOString());
  assert.equal(candles[1].startAt, new Date(start + 4 * slot).toISOString());
  assert.equal(candles[1].endAt, new Date(start + 5 * slot).toISOString());
  assert.equal(candles[1].open, "12000");
  assert.equal(candles[1].close, "11000");
  assert.equal(candles[1].high, "12000");
  assert.equal(candles[1].low, "11000");
  assert.equal(candles[2].startAt, new Date(start + 27 * slot).toISOString());
  assert.equal(candles[2].endAt, new Date(end).toISOString());
  // Candle centers are on the 28-slot grid across 0..320.
  assert.ok(Math.abs(candles[0].x - 320 * 0.5 / 28) < 1e-9);
  assert.ok(Math.abs(candles[2].x - 320 * 27.5 / 28) < 1e-9);
});

test("windowed candles ignore the pre-window anchor and ticks after the window end", () => {
  const start = Date.parse("2026-12-28T20:00:00Z");
  const end = start + 10 * 60000;
  const points = [
    // Pre-window anchor the line chart keeps to draw from the left edge: not part of any slot.
    obs(0, 60, "100", new Date(start - 3 * 60000).toISOString()),
    obs(0, 50, "120", new Date(start + 5000).toISOString()),
    obs(300, 40, "130", new Date(start + 15000).toISOString()),
    // Tick stamped after the window end: must not change the last slot.
    obs(320, 30, "999", new Date(end + 3000).toISOString()),
  ];
  const candles = buildCandles(points, 28, { start, end });
  assert.equal(candles.length, 1);
  assert.equal(candles[0].open, "120", "open is the first price inside the slot");
  assert.equal(candles[0].high, "130");
  assert.equal(candles[0].low, "120");
  assert.equal(candles[0].close, "130");
  assert.equal(candles[0].count, 2);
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
