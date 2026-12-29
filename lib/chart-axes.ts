import type { ChartObservation } from "./chart-display";

export const CANDLE_COUNT = 28;

export type AxisTick = { y: number; atoms: string };
export type TimeTick = { x: number; label: string };

const pad = (n: number) => String(n).padStart(2, "0");

/** Duration of one candle: the chart window split into equal slots. */
export function candleSlotMs(startMs: number, endMs: number, count = CANDLE_COUNT): number {
  return count > 0 && endMs > startMs ? (endMs - startMs) / count : 0;
}

/** Short human duration: "21 s", "2 min 9 s", "51 min 26 s", "2 h", "1 h 5 min". */
export function formatCandleDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes ? `${hours} h ${restMinutes} min` : `${hours} h`;
}

/** Local clock time. Seconds are shown for windows of an hour or less. */
export function formatClock(ms: number, windowMs: number): string {
  const d = new Date(ms);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return windowMs <= 60 * 60000 ? `${hm}:${pad(d.getSeconds())}` : hm;
}

/** Full timestamp for the hover card: "Dec 29, 11:42:05". */
export function formatTooltipTime(ms: number): string {
  const date = new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${date}, ${formatClock(ms, 60 * 60000)}`;
}

/** Timezone for the hover card: short name plus the IANA id, e.g. "PST · America/Los_Angeles". */
export function timeZoneLabel(ms: number): string {
  const short = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" })
    .formatToParts(new Date(ms))
    .find((part) => part.type === "timeZoneName")?.value;
  const id = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return short ? `${short} · ${id}` : id;
}

/**
 * Price labels for the candle chart's axis: the highest observed price, the midpoint between it and the
 * lowest, and the lowest observed price. The top and bottom labels are real prices at their own Y
 * coordinates. The midpoint is the average of those two and sits at the average Y. Returns [] when flat.
 */
export function priceAxisTicks(points: readonly ChartObservation[]): AxisTick[] {
  if (points.length < 2) return [];
  let high = points[0];
  let low = points[0];
  for (const p of points) {
    const v = BigInt(p.atoms);
    if (v > BigInt(high.atoms)) high = p;
    if (v < BigInt(low.atoms)) low = p;
  }
  const h = BigInt(high.atoms);
  const l = BigInt(low.atoms);
  if (h === l) return [];
  return [
    { y: high.y, atoms: h.toString() },
    { y: (high.y + low.y) / 2, atoms: ((h + l) / 2n).toString() },
    { y: low.y, atoms: l.toString() },
  ];
}

/** Time labels spread across the window, in the same 0..320 space as the chart. */
export function timeAxisTicks(
  startMs: number,
  endMs: number,
  fractions: readonly number[] = [0, 0.25, 0.5, 0.75, 1],
): TimeTick[] {
  const windowMs = endMs - startMs;
  return fractions.map((f) => ({
    x: 320 * f,
    label: formatClock(startMs + f * windowMs, windowMs),
  }));
}
