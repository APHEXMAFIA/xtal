import type { ChartObservation } from "./chart-display";

/** Candle length in seconds for each chart window. Each is a whole number of that window's price samples
 *  (get_chart and trimPoints keep one point per sample), so a sample never straddles two candles. */
export const CANDLE_SECONDS: Record<number, number> = { 10: 30, 30: 60, 60: 120, 1440: 3600, 10080: 25200 };

export type Candle = {
  /** Start of the candle's clock-time slice. */
  at: string;
  /** Center and body width in the 0..320 SVG viewBox. */
  x: number;
  width: number;
  scale: number;
  open: string;
  high: string;
  low: string;
  close: string;
  openY: number;
  highY: number;
  lowY: number;
  closeY: number;
  direction: "up" | "down" | "flat";
  catchup: boolean;
};

type Level = { atoms: string; y: number };

/**
 * Candles over fixed clock-time slices, so a finished candle never changes as the window slides.
 * Each opens at the price held when its slice began (the previous close), and a slice with no new
 * price is flat. Only slices wholly inside the window are drawn. Prices stay integer strings.
 */
export function buildCandles(points: readonly ChartObservation[], minutes: number, now: number): Candle[] {
  const size = CANDLE_SECONDS[minutes] * 1000;
  if (!points.length || !size || !Number.isFinite(now)) return [];
  const range = minutes * 60000, from = now - range;
  const first = Math.ceil(from / size), last = Math.floor(now / size);
  const slot = (320 * size) / range;

  let i = 0;
  let held: Level | null = null;
  // Anything before the first whole slice only sets the price that slice opens at.
  while (i < points.length && Date.parse(points[i].at) < first * size) held = points[i++];

  const candles: Candle[] = [];
  for (let n = first; n <= last; n++) {
    const group: ChartObservation[] = [];
    while (i < points.length && Date.parse(points[i].at) < (n + 1) * size) group.push(points[i++]);
    // A new coin has no price yet in its earliest slices.
    const open: Level | undefined = held ?? group[0];
    if (!open) continue;

    let high = open, low = open;
    for (const p of group) {
      const top = p.high ?? p, bottom = p.low ?? p;
      if (BigInt(top.atoms) > BigInt(high.atoms)) high = top;
      if (BigInt(bottom.atoms) < BigInt(low.atoms)) low = bottom;
    }
    const close: Level = group[group.length - 1] ?? open;
    const change = BigInt(close.atoms) - BigInt(open.atoms);
    // The candle still forming is only as wide as the part of its slice that has passed.
    const left = (320 * (n * size - from)) / range, right = Math.min(320, left + slot);

    candles.push({
      at: new Date(n * size).toISOString(),
      x: (left + right) / 2,
      width: Math.max(1, (right - left) * 0.68),
      scale: points[0].scale,
      open: open.atoms,
      high: high.atoms,
      low: low.atoms,
      close: close.atoms,
      openY: open.y,
      highY: high.y,
      lowY: low.y,
      closeY: close.y,
      direction: change > 0n ? "up" : change < 0n ? "down" : "flat",
      catchup: group.some((p) => p.catchup),
    });
    held = close;
  }
  return candles;
}
