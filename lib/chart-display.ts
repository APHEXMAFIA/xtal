import type { WireTick } from "./wire";
export type ChartObservation = {
  at: string;
  atoms: string;
  scale: number;
  x: number;
  y: number;
};
/** Geometry only. Values stay integer strings; no portfolio or execution calculation. */
export function observationPoints(
  values: readonly { at: string; atoms: string }[],
  scale: number,
  start: number,
  end: number,
): ChartObservation[] {
  const selected = values.filter(
    (v) => Date.parse(v.at) >= start && Date.parse(v.at) <= end,
  );
  if (!selected.length || end <= start) return [];
  const amounts = selected.map((v) => BigInt(v.atoms));
  let low = amounts[0],
    high = low;
  for (const n of amounts) {
    if (n < low) low = n;
    if (n > high) high = n;
  }
  return selected.map((v, i) => ({
    ...v,
    scale,
    x: (320 * (Date.parse(v.at) - start)) / (end - start),
    y:
      high === low
        ? 41
        : 72 - Number(((amounts[i] - low) * 62000n) / (high - low)) / 1000,
  }));
}
export function priceObservations(
  ticks: readonly WireTick[],
  range: number,
  now: number,
): ChartObservation[] {
  return observationPoints(
    ticks
      .filter(
        (t) =>
          Date.parse(t.at) >= now - range * 60000 && Date.parse(t.at) <= now,
      )
      .map((t) => ({
        at: t.at,
        atoms: ((BigInt(t.cash) * 100000000n) / BigInt(t.coins)).toString(),
      })),
    4,
    now - range * 60000,
    now,
  );
}
export function nearestObservation(
  points: readonly ChartObservation[],
  x: number,
): number {
  let nearest = 0;
  for (let i = 1; i < points.length; i++)
    if (Math.abs(points[i].x - x) < Math.abs(points[nearest].x - x))
      nearest = i;
  return nearest;
}
