import type { WireChartPoint } from "./wire";
import type { ChartObservation } from "./chart-display";
// Browser APIs must be called through their global binding, never as driver methods.
export const browserFrames = {
    request: (fn: (time: number) => void) => requestAnimationFrame(fn),
    cancel: (id: number) => cancelAnimationFrame(id),
};
export type PriceBand = {
    low: bigint;
    high: bigint;
    at: number;
};
export function priceChartPoints(points: WireChartPoint[], minutes: number, now: number, prior?: PriceBand): {
    points: ChartObservation[];
    band?: PriceBand;
} {
    if (!points.length)
        return { points: [] };
    const values = points.map(p => BigInt(p.price_e8));
    // The band covers each sample's extremes too, so candle wicks stay on the chart.
    let low = points.map(p => BigInt(p.low_e8 ?? p.price_e8)).reduce((a, b) => a < b ? a : b), high = points.map(p => BigInt(p.high_e8 ?? p.price_e8)).reduce((a, b) => a > b ? a : b);
    const pad = (high - low) / 8n || high / 100n || 1n;
    const band = prior && now - prior.at < 10000 && low >= prior.low && high <= prior.high ? prior : { low: low - pad, high: high + pad, at: now };
    const y = (value: bigint) => 72 - Number((value - band.low) * 62000n / (band.high - band.low)) / 1000;
    const level = (atoms: string) => ({ atoms, y: y(BigInt(atoms)) });
    return { band, points: points.map((p, i) => ({ at: p.t, atoms: p.price_e8, scale: 4, version: p.version, catchup: p.catchup, x: Math.max(0, Math.min(320, 320 * (Date.parse(p.t) - (now - minutes * 60000)) / (minutes * 60000))), y: y(values[i]), ...(p.high_e8 ? { high: level(p.high_e8) } : {}), ...(p.low_e8 ? { low: level(p.low_e8) } : {}) })) };
}
export function pricePaths(points: ChartObservation[]) {
    let solid = "", dashed = "";
    points.forEach((p, i) => {
        if (!i) {
            solid = `M${p.x},${p.y}`;
            return;
        }
        const prev = points[i - 1];
        if (p.catchup) {
            dashed += `M${prev.x},${prev.y}L${p.x},${p.y}`;
            solid += `M${p.x},${p.y}`;
        }
        else
            solid += `L${p.x},${p.y}`;
    });
    if (points.length)
        solid += "H320";
    return { solid, dashed };
}
export function shouldTween(previous: ChartObservation[], next: ChartObservation[], reduced: boolean) {
    if (reduced || !previous.length || !next.length || next.at(-1)!.catchup || previous.at(-1)!.version === next.at(-1)!.version) return false;
    const prior = new Map(previous.map(p => [p.version, p.y]));
    return !next.some(p => prior.has(p.version) && prior.get(p.version) !== p.y);
}
export function tweenLatest(previous: ChartObservation[], next: ChartObservation[], reduced: boolean, driver: {
    request: (fn: (time: number) => void) => number;
    cancel: (id: number) => void;
}, paint: (p: ChartObservation[]) => void) {
    if (!shouldTween(previous, next, reduced)) {
        paint(next);
        return () => { };
    }
    let start: number | undefined, id = 0;
    const from = previous.at(-1)!.y, to = next.at(-1)!.y;
    const frame = (at: number) => { start ??= at; const t = Math.min(1, (at - start) / 550), ease = 1 - (1 - t) ** 3; paint(next.map((p, i) => i === next.length - 1 ? { ...p, y: from + (to - from) * ease } : p)); if (t < 1)
        id = driver.request(frame); };
    id = driver.request(frame);
    return () => driver.cancel(id);
}
