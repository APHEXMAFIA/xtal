export type ChartRange = 10 | 30 | 60 | 1440;
export const chartRanges = [10, 30, 60, 1440] as const;
export function parseChartRange(input?: string): ChartRange {
  return input === "10" ? 10 : input === "30" ? 30 : input === "1440" ? 1440 : 60;
}
/** Fixture coordinates model a sample hour; never actual timestamped prices. */
export function sampleChartWindow(
  points: readonly number[] | null,
  range: ChartRange,
) {
  if (!points || points.length < 2) return null;
  const count = Math.max(2, Math.ceil(((points.length - 1) * range) / 60) + 1);
  return points.slice(-count);
}
