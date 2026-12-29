import test from "node:test";
import assert from "node:assert/strict";
import {
  candleSlotMs,
  formatCandleDuration,
  formatClock,
  priceAxisTicks,
  timeAxisTicks,
  timeZoneLabel,
} from "../lib/chart-axes";
import type { ChartObservation } from "../lib/chart-display";

const obs = (x: number, y: number, atoms: string): ChartObservation => ({
  x,
  y,
  atoms,
  scale: 4,
  at: new Date(0).toISOString(),
});

test("each candle's duration is the window split into 28 slots, for 10m, 1h and 1d", () => {
  const start = 0;
  const cases: Array<[number, string]> = [
    [10 * 60000, "21 s"],
    [60 * 60000, "2 min 9 s"],
    [24 * 60 * 60000, "51 min 26 s"],
  ];
  for (const [windowMs, label] of cases) {
    assert.equal(formatCandleDuration(candleSlotMs(start, start + windowMs)), label);
  }
  assert.equal(candleSlotMs(0, 0), 0, "an empty window has no slot length");
});

test("formatCandleDuration reads cleanly at the edges", () => {
  assert.equal(formatCandleDuration(0), "0 s");
  assert.equal(formatCandleDuration(59_000), "59 s");
  assert.equal(formatCandleDuration(60_000), "1 min");
  assert.equal(formatCandleDuration(90_000), "1 min 30 s");
  assert.equal(formatCandleDuration(3_600_000), "1 h");
  assert.equal(formatCandleDuration(5_400_000), "1 h 30 min");
});

test("price axis labels come from the observed high and low, placed at their own Y coordinates", () => {
  const ticks = priceAxisTicks([
    obs(0, 60, "10000"),
    obs(100, 10, "14000"), // high
    obs(200, 72, "9000"), // low
    obs(300, 40, "12000"),
  ]);
  assert.deepEqual(ticks, [
    { y: 10, atoms: "14000" },
    { y: 41, atoms: "11500" },
    { y: 72, atoms: "9000" },
  ]);
});

test("price axis is empty for one point or a flat line, so no label is invented", () => {
  assert.deepEqual(priceAxisTicks([]), []);
  assert.deepEqual(priceAxisTicks([obs(0, 41, "5000")]), []);
  assert.deepEqual(priceAxisTicks([obs(0, 41, "5000"), obs(320, 41, "5000")]), []);
});

test("price axis handles amounts beyond Number.MAX_SAFE_INTEGER exactly", () => {
  const ticks = priceAxisTicks([obs(0, 10, "9007199254740995"), obs(320, 72, "9007199254740993")]);
  assert.equal(ticks[0].atoms, "9007199254740995");
  assert.equal(ticks[1].atoms, "9007199254740994");
  assert.equal(ticks[2].atoms, "9007199254740993");
});

test("time axis labels sit at the chart's 0, 25, 50, 75 and 100 percent positions", () => {
  const ticks = timeAxisTicks(0, 10 * 60000);
  assert.deepEqual(
    ticks.map((t) => t.x),
    [0, 80, 160, 240, 320],
  );
  for (const t of ticks) assert.match(t.label, /^\d{2}:\d{2}:\d{2}$/, "10m labels show seconds");
});

test("time axis labels drop seconds on a 1d window", () => {
  const ticks = timeAxisTicks(0, 24 * 60 * 60000);
  for (const t of ticks) assert.match(t.label, /^\d{2}:\d{2}$/);
});

test("formatClock uses local time, so labels match the clock the viewer sees", () => {
  const d = new Date(2026, 11, 28, 9, 5, 7);
  assert.equal(formatClock(d.getTime(), 10 * 60000), "09:05:07");
  assert.equal(formatClock(d.getTime(), 24 * 60 * 60000), "09:05");
});

test("timezone label names the zone and never comes back empty", () => {
  const label = timeZoneLabel(Date.parse("2026-12-28T20:00:00Z"));
  assert.ok(label.length > 0);
});
