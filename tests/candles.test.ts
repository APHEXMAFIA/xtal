import test from "node:test";
import assert from "node:assert/strict";
import { buildCandles, CANDLE_SECONDS } from "../lib/candles";
import { priceChartPoints } from "../lib/price-chart";
import { trimPoints } from "../lib/market-state";
import type { WireChartPoint } from "../lib/wire";

// A whole number of hours, so every candle length used here starts a slice at T.
const T = Date.parse("2026-12-28T20:00:00Z");
const point = (seconds: number, price: string, version: number, more: Partial<WireChartPoint> = {}): WireChartPoint =>
  ({ t: new Date(T + seconds * 1000).toISOString(), price_e8: price, version: String(version), ...more });
const candles = (raw: WireChartPoint[], minutes: number, nowSeconds: number) =>
  buildCandles(priceChartPoints(raw, minutes, T + nowSeconds * 1000).points, minutes, T + nowSeconds * 1000);
const ohlc = (c: { open: string; high: string; low: string; close: string }) => [c.open, c.high, c.low, c.close].join("/");

test("no points, no candles", () => {
  assert.deepEqual(buildCandles([], 10, T), []);
});

test("a falling price draws red candles, each opening at the previous close", () => {
  const raw = Array.from({ length: 20 }, (_, i) => point(i * 30, String(20000 - i * 500), i));
  const out = candles(raw, 10, 599);
  assert.equal(out.length, 20);
  assert.equal(out[0].direction, "flat"); // the coin's very first price
  assert.ok(out.slice(1).every((c) => c.direction === "down"));
  for (let i = 1; i < out.length; i++) assert.equal(out[i].open, out[i - 1].close);
});

test("finished candles keep their values as the window slides", () => {
  for (const minutes of [10, 60, 1440]) {
    const size = CANDLE_SECONDS[minutes];
    const step = size / 6;
    const raw = Array.from({ length: 600 }, (_, i) => point(i * step, String(10000 + ((i * 7919) % 997) * 3), i));
    const seen = new Map<string, string>();
    let kept: WireChartPoint[] = [];
    let checked = 0;
    for (let i = 0; i < raw.length; i++) {
      const now = i * step + 1;
      kept = trimPoints([...kept, raw[i]], minutes, T + now * 1000);
      const out = candles(kept, minutes, now);
      for (const c of out.slice(0, -1)) {
        const before = seen.get(c.at);
        if (before !== undefined) { assert.equal(ohlc(c), before, `${minutes} min candle ${c.at}`); checked++; }
        seen.set(c.at, ohlc(c));
      }
    }
    assert.ok(checked > 1000);
  }
});

test("a price spike between samples shows in the wick", () => {
  // As get_chart returns it: the sample's last price, with the sample's high and low.
  const raw = [point(0, "10000", 1), point(3700, "10100", 2, { high_e8: "15000", low_e8: "9000" })];
  const out = candles(raw, 1440, 7199);
  assert.equal(ohlc(out.at(-1)!), "10000/15000/9000/10100");
  assert.ok(out.at(-1)!.highY < out.at(-1)!.openY, "the high is drawn above the open");
  for (const c of out) for (const y of [c.highY, c.lowY]) assert.ok(y >= 0 && y <= 80, "wicks stay on the chart");
});

test("thinning live ticks keeps each sample's high and low", () => {
  const raw = [point(1, "10000", 1), point(2, "12000", 2), point(3, "8000", 3), point(4, "11000", 4)];
  const kept = trimPoints(raw, 10, T + 5000);
  assert.equal(kept.at(-1)!.price_e8, "11000");
  assert.equal(kept.at(-1)!.high_e8, "12000");
  assert.equal(kept.at(-1)!.low_e8, "8000");
  // Thinning again, as every later tick does, loses nothing.
  assert.deepEqual(trimPoints(kept, 10, T + 6000), kept);
});

test("a new coin's candles sit at their own times instead of stacking", () => {
  const raw = Array.from({ length: 12 }, (_, i) => point(86400 - 3600 * 3 + i * 900, String(10000 + i), i));
  const out = candles(raw, 1440, 86399);
  assert.equal(out.length, 3);
  assert.ok(out[1].x - out[0].x > 10 && out[2].x - out[1].x > 5);
  assert.ok(out.at(-1)!.x + out.at(-1)!.width / 2 <= 320);
});

test("a catch-up move marks its candle", () => {
  const out = candles([point(0, "10000", 1), point(65, "10500", 2, { catchup: true })], 10, 100);
  assert.deepEqual(out.filter((c) => c.catchup).map((c) => c.at), [new Date(T + 60000).toISOString()]);
});

test("prices beyond Number.MAX_SAFE_INTEGER stay exact", () => {
  const out = candles([point(0, "9007199254740993", 1), point(5, "9007199254740995", 2)], 10, 20);
  assert.equal(ohlc(out[0]), "9007199254740993/9007199254740995/9007199254740993/9007199254740995");
  assert.equal(out[0].direction, "up");
});
