import { changeBps, liquidationValue, maxTradeCash, priceE8 } from "./economy";
import type { SnapshotResponse, WireMarket, WireChartPoint, WireTick, WireChart } from "./wire";
export const chartKey = (id: string, minutes: number) => `${id}:${minutes}`;
export function trimPoints(points: WireChartPoint[], minutes: number, now: number) {
    const from = now - minutes * 60000;
    // Keep the last real observation before the window as a held-price anchor.
    const first = points.findIndex(p => Date.parse(p.t) >= from);
    const window = first < 0 ? points.slice(-1) : points.slice(Math.max(0, first - 1));
    const seconds = minutes === 10 ? 5 : minutes === 30 ? 10 : minutes === 60 ? 15 : minutes === 1440 ? 360 : 2520;
    const buckets = new Map<number, WireChartPoint>(), kept = new Map<string, WireChartPoint>();
    // Same last-real-observation bucketing as /chart; retain actual catch-up points too.
    // This bounds browser work during bursts without synthesizing prices or timestamps.
    if (window[0])
        kept.set(window[0].version, window[0]);
    const extremes = new Map<number, { high: bigint; low: bigint }>();
    for (const point of window) {
        const bucket = Math.floor(Date.parse(point.t) / (seconds * 1000));
        buckets.set(bucket, point);
        if (point.catchup)
            kept.set(point.version, point);
        // The held-price anchor sets no high or low: it was not a price inside the window.
        if (Date.parse(point.t) < from)
            continue;
        const high = BigInt(point.high_e8 ?? point.price_e8), low = BigInt(point.low_e8 ?? point.price_e8), seen = extremes.get(bucket);
        extremes.set(bucket, { high: seen && seen.high > high ? seen.high : high, low: seen && seen.low < low ? seen.low : low });
    }
    for (const [bucket, point] of buckets) {
        const range = extremes.get(bucket), price = BigInt(point.price_e8);
        kept.set(point.version, range ? { ...point, ...(range.high > price ? { high_e8: String(range.high) } : {}), ...(range.low < price ? { low_e8: String(range.low) } : {}) } : point);
    }
    return [...kept.values()].sort((a, b) => BigInt(a.version) < BigInt(b.version) ? -1 : 1);
}
export function appendTicks(points: WireChartPoint[], ticks: WireTick[], id: string, minutes: number, now: number) {
    let last = BigInt(points.at(-1)?.version ?? "-1");
    const next = [...points];
    for (const t of [...ticks].sort((a, b) => BigInt(a.version) < BigInt(b.version) ? -1 : 1)) {
        if (t.ticker_id !== id || BigInt(t.version) <= last)
            continue;
        next.push({ t: t.at, version: t.version, price_e8: priceE8(BigInt(t.cash), BigInt(t.coins)).toString(), catchup: t.catchup });
        last = BigInt(t.version);
    }
    return trimPoints(next, minutes, now);
}
export function applyMarket(data: SnapshotResponse, market: WireMarket): SnapshotResponse {
    const old = data.snapshot;
    if (BigInt(market.version) < BigInt(old.version))
        return data;
    if (market.changed && market.version === old.version)
        return data;
    if (market.server_time && Date.parse(market.server_time) < Date.parse(old.server_time) && market.version === old.version)
        return data;
    if (market.season?.id !== old.season?.id)
        return data;
    const pools = new Map(market.pools?.map(p => [p.ticker_id, p]));
    const tickers = old.tickers.map(t => {
        const p = pools.get(t.id);
        if (!p)
            return t;
        return { ...t, pool_cash: p.cash, pool_coins: p.coins, price_e8: priceE8(BigInt(p.cash), BigInt(p.coins)).toString(), max_trade_cash: maxTradeCash(BigInt(p.cash), BigInt(old.rules.max_trade_pct_bps), BigInt(old.rules.max_trade_floor_cash ?? "0")).toString(), change_bps: changeBps(BigInt(p.cash), BigInt(p.coins), BigInt(t.seed_cash), BigInt(t.seed_coins)).toString(), paused_until: p.paused_until ?? null };
    });
    const rawHoldings = market.me === undefined ? old.holdings : market.me?.holdings ?? [];
    const holdings = rawHoldings.map(h => {
        const p = tickers.find(t => t.id === h.ticker_id);
        return { ...h, liquidation_value: p ? liquidationValue(BigInt(p.pool_cash), BigInt(p.pool_coins), BigInt(h.coins), BigInt(old.rules.fee_bps)).toString() : "0" };
    });
    const player = { ...old.player };
    if (market.me !== undefined) {
        player.cash = market.me?.cash ?? null;
        player.last_receipt_id = market.me?.last_receipt_id ?? null;
        player.in_season = market.me !== null;
    }
    player.net_worth = player.cash === null ? null : (BigInt(player.cash) + holdings.reduce((sum, h) => sum + BigInt(h.liquidation_value), 0n)).toString();
    return { ...data, snapshot: { ...old, version: market.version, server_time: market.server_time ?? old.server_time, season: old.season && market.season ? { ...old.season, status: market.season.status } : null, tickers, holdings, player } };
}
export function acceptSnapshot(current: SnapshotResponse | null, next: SnapshotResponse) {
    return current && BigInt(next.snapshot.version) < BigInt(current.snapshot.version) ? current : next;
}
export function acceptChart(currentVersion: string, chart: WireChart) { return BigInt(chart.market_version) >= BigInt(currentVersion); }
/** Safe storage failure fallback; shown markers carry no account or order data. */
export class CatchupSeen {
    private seen = new Set<string>();
    constructor(private storage?: Pick<Storage, "getItem" | "setItem">) { }
    take(season: string, step: string) {
        const key = `xtal:catchup:v1:${season}`;
        if (this.seen.has(`${season}:${step}`))
            return false;
        try {
            const saved = this.storage?.getItem(key);
            if (saved && /^\d+$/.test(saved) && BigInt(saved) >= BigInt(step))
                return false;
        }
        catch { }
        this.seen.add(`${season}:${step}`);
        try {
            this.storage?.setItem(key, step);
        }
        catch { }
        return true;
    }
}
