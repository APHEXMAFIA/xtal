import type { WireChartPoint } from "./wire";

/**
 * Change from the first price in the chart window to the current price, in basis points
 * truncated toward zero, so the percentage always describes the line shown next to it.
 * Null when there is no history for the window yet.
 */
export function windowChangeBps(
  points: readonly WireChartPoint[] | undefined,
  minutes: number,
  now: number,
  currentE8: string | undefined,
): string | null {
  if (!points?.length || !currentE8) return null;
  const from = now - minutes * 60000;
  // No point inside the window means the price has not moved during it.
  const base = BigInt((points.find((p) => Date.parse(p.t) >= from) ?? points[points.length - 1]).price_e8);
  if (base <= 0n) return null;
  return (((BigInt(currentE8) - base) * 10000n) / base).toString();
}

export const windowLabel = (minutes: number) =>
  minutes === 60 ? "past hour" : `past ${minutes} min`;
