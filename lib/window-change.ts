import type { WireChartPoint } from "./wire";

/**
 * Change from the recorded price held at the selected window start
 * to the current price, in basis points
 * truncated toward zero, so the percentage always describes the line shown next to it.
 * Null when a window-start reference is missing or invalid.
 */
export function windowChangeBps(
  points: readonly WireChartPoint[] | undefined,
  minutes: number,
  now: number,
  currentE8: string | undefined,
): string | null {
  if (!points?.length || !currentE8) return null;
  const from = now - minutes * 60000;
  // The last observation before the window is the price in effect when it opened.
  const anchor = points.findLast((p) => Date.parse(p.t) <= from);
  if (!anchor) return null;
  const base = BigInt(anchor.price_e8);
  if (base <= 0n) return null;
  return (((BigInt(currentE8) - base) * 10000n) / base).toString();
}

export const windowLabel = (minutes: number) =>
  minutes === 1440 ? "past day" : minutes === 60 ? "past hour" : `past ${minutes} min`;

export type RangeView = {
  points: WireChartPoint[];
  bps: string | null;
  status: "ready" | "loading" | "unavailable" | "insufficient" | "updating";
};
/** While the newest price has no recorded point yet, keep showing the last complete chart and its own return
 *  (they still describe each other) for a few seconds instead of blanking the chart. */
export const HOLD_MS = 10000;
export function holdWhileUpdating(latest: RangeView, held: { key: string; view: RangeView; at: number } | null,
  key: string, now: number): RangeView {
  return latest.status === "updating" && held && held.key === key && now - held.at <= HOLD_MS ? held.view : latest;
}
/** Price history and its return must describe the same endpoint and interval.
 * A pool delta is not a historical point. Wait for recorded history when they disagree.
 */
export function marketRangeView(raw: readonly WireChartPoint[] | undefined, minutes: number, now: number,
  currentE8: string | undefined, failed = false): RangeView {
  const empty = (status: RangeView["status"]): RangeView => ({ points: [], bps: null, status });
  if (failed) return empty("unavailable");
  if (!raw) return empty("loading");
  if (!Number.isFinite(now) || !currentE8 || !/^\d+$/.test(currentE8)) return empty("unavailable");
  const history = raw.filter(p => Date.parse(p.t) <= now);
  if (!history.length) return empty("insufficient");
  const from = now - minutes * 60000;
  const anchor = history.findLastIndex(p => Date.parse(p.t) <= from);
  if (anchor < 0) return empty("insufficient");
  const points = history.slice(anchor);
  if (BigInt(points[0].price_e8) <= 0n) return empty("unavailable");
  if (BigInt(points.at(-1)!.price_e8) !== BigInt(currentE8)) return empty("updating");
  return { points, bps: windowChangeBps(points, minutes, now, currentE8), status: "ready" };
}
