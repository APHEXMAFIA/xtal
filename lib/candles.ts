import type { ChartObservation } from "./chart-display";

export type Candle = {
  /** Center X position in the 0..320 SVG viewBox. */
  x: number;
  /** Body width in SVG viewBox units. */
  width: number;
  /** Representative timestamp (latest observation in the bucket). */
  at: string;
  scale: number;
  open: string;
  high: string;
  low: string;
  close: string;
  openY: number;
  highY: number;
  lowY: number;
  closeY: number;
  up: boolean;
  count: number;
};

/**
 * Group timestamped chart observations into evenly spaced OHLC candles
 * using pure BigInt comparisons for prices and the existing Y coordinates
 * so candles align exactly with overlays (such as the last-buy marker).
 */
export function buildCandles(points: ChartObservation[], bucketCount = 28): Candle[] {
  if (!points.length || bucketCount < 1) return [];

  const minX = points[0].x;
  const maxX = points[points.length - 1].x;
  const span = maxX - minX;
  const count = Math.max(1, Math.floor(bucketCount));
  const slotWidth = span > 0 ? span / count : 320 / count;
  const width = Math.max(2, Math.min(10, slotWidth * 0.68));

  const buckets = new Map<number, ChartObservation[]>();
  for (const p of points) {
    const raw = span > 0 ? Math.floor(((p.x - minX) / span) * count) : 0;
    const idx = Math.max(0, Math.min(count - 1, raw));
    const list = buckets.get(idx);
    if (list) list.push(p);
    else buckets.set(idx, [p]);
  }

  const candles: Candle[] = [];
  const indices = Array.from(buckets.keys()).sort((a, b) => a - b);

  let previous: ChartObservation | undefined;
  for (const idx of indices) {
    const group = buckets.get(idx)!;
    // A candle opens where the one before it closed, so quiet slots still draw a body.
    const first = previous ?? group[0];
    const last = group[group.length - 1];
    previous = last;

    let highVal = BigInt(first.atoms);
    let lowVal = highVal;
    let highY = first.y;
    let lowY = first.y;

    for (const obs of group) {
      const val = BigInt(obs.atoms);
      if (val > highVal) {
        highVal = val;
        highY = obs.y;
      }
      if (val < lowVal) {
        lowVal = val;
        lowY = obs.y;
      }
    }

    const openVal = BigInt(first.atoms);
    const closeVal = BigInt(last.atoms);
    const centerX = span > 0 ? minX + (idx + 0.5) * slotWidth : 160;

    candles.push({
      x: Math.max(width / 2, Math.min(320 - width / 2, centerX)),
      width,
      at: last.at,
      scale: last.scale,
      open: openVal.toString(),
      high: highVal.toString(),
      low: lowVal.toString(),
      close: closeVal.toString(),
      openY: first.y,
      highY,
      lowY,
      closeY: last.y,
      up: closeVal >= openVal,
      count: group.length,
    });
  }

  return candles;
}

/** Find the index of the candle nearest to a given X coordinate in 0..320. */
export function nearestCandle(candles: Candle[], x: number): number {
  if (!candles.length) return -1;
  let best = 0;
  let bestDist = Math.abs(candles[0].x - x);
  for (let i = 1; i < candles.length; i++) {
    const dist = Math.abs(candles[i].x - x);
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  }
  return best;
}
