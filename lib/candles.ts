import type { ChartObservation } from "./chart-display";

export type Candle = {
  /** Center X position in the 0..320 SVG viewBox. */
  x: number;
  /** Body width in SVG viewBox units. */
  width: number;
  /** Representative timestamp (latest observation in the bucket). */
  at: string;
  /** Start and end of the fixed time slot this candle covers. */
  startAt: string;
  endAt: string;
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
 * Group timestamped chart observations into evenly spaced OHLC candles, using pure BigInt
 * comparisons and the existing Y coordinates so candles align with overlays (such as the last-buy marker).
 *
 * Each candle is one fixed interval: open = first price in it, close = last price in it,
 * high and low = the extremes. Intervals with no prices produce no candle.
 *
 * With `window`, intervals are fixed slots of that time range (the chart's 10m, 1h or 1d).
 * Without it, slots are spread over the points' own span.
 */
export function buildCandles(
  allPoints: ChartObservation[],
  bucketCount = 28,
  window?: { start: number; end: number },
): Candle[] {
  if (!allPoints.length || bucketCount < 1) return [];

  const count = Math.max(1, Math.floor(bucketCount));
  const timed = !!window && window.end > window.start;
  let start = timed ? window!.start : 0;
  let end = timed ? window!.end : 0;
  // In a timed window, only prices inside it count. The line chart keeps one older price to draw
  // from the left edge; that price belongs to no slot here, and a late tick must not change a slot.
  const points = timed
    ? allPoints.filter((p) => {
        const t = Date.parse(p.at);
        return t >= start && t <= end;
      })
    : allPoints;
  if (!points.length) return [];

  const minX = points[0].x;
  const maxX = points[points.length - 1].x;
  const span = maxX - minX;
  if (!timed) {
    start = Date.parse(points[0].at);
    end = Date.parse(points[points.length - 1].at);
  }
  const slotMs = end > start ? (end - start) / count : 0;
  const slotWidth = timed || span <= 0 ? 320 / count : span / count;
  const width = Math.max(2, Math.min(10, slotWidth * 0.68));

  const bucketOf = (p: ChartObservation): number => {
    const raw = timed
      ? Math.floor(((Date.parse(p.at) - start) / (end - start)) * count)
      : span > 0
        ? Math.floor(((p.x - minX) / span) * count)
        : 0;
    return Math.max(0, Math.min(count - 1, raw));
  };

  const buckets = new Map<number, ChartObservation[]>();
  for (const p of points) {
    const idx = bucketOf(p);
    const list = buckets.get(idx);
    if (list) list.push(p);
    else buckets.set(idx, [p]);
  }

  const candles: Candle[] = [];
  const indices = Array.from(buckets.keys()).sort((a, b) => a - b);

  for (const idx of indices) {
    const group = buckets.get(idx)!;
    const first = group[0];
    const last = group[group.length - 1];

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
    const centerX = timed
      ? (320 * (idx + 0.5)) / count
      : span > 0
        ? minX + (idx + 0.5) * slotWidth
        : 160;

    candles.push({
      x: Math.max(width / 2, Math.min(320 - width / 2, centerX)),
      width,
      at: last.at,
      startAt: new Date(start + idx * slotMs).toISOString(),
      endAt: new Date(start + (idx + 1) * slotMs).toISOString(),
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
