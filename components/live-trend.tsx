"use client";
import { useEffect, useMemo, useRef } from "react";
import { useLiveMarket } from "./live-session";
import { chartKey } from "@/lib/market-state";
import { priceChartPoints, type PriceBand } from "@/lib/price-chart";
import { PriceGraphic } from "./price-graphic";
import { InteractiveChart } from "./interactive-chart";
import type { MarketTicker } from "@/lib/market";
import { useTickerRange } from "./use-ticker-range";
import { useLastBuy } from "./use-last-buy";
import { placeLastBuy } from "@/lib/last-buy";
import { formatRoundedAmount } from "@/lib/format";
export function LiveTrend({ ticker, range, large }: {
    ticker: MarketTicker;
    range: number;
    large: boolean;
}) {
    const session = useLiveMarket()!, node = useRef<HTMLSpanElement>(null), band = useRef<PriceBand | undefined>(undefined);
    const key = chartKey(ticker.id, range), watch = session.watchChart;
    const view = useTickerRange(ticker, range);
    const scope = useRef(key);
    useEffect(() => {
        let unwatch: (() => void) | undefined;
        const visible = (yes: boolean) => { if (yes && !unwatch)
            unwatch = watch?.(ticker.id, range);
        else if (!yes) {
            unwatch?.();
            unwatch = undefined;
        } };
        if (typeof IntersectionObserver === "undefined") {
            visible(true);
            return () => unwatch?.();
        }
        const observer = new IntersectionObserver(entries => visible(entries.some(e => e.isIntersecting)));
        if (node.current)
            observer.observe(node.current);
        return () => { observer.disconnect(); unwatch?.(); };
    }, [watch, ticker.id, range]);
    const raw = view.points;
    const points = useMemo(() => {
        if (scope.current !== key) { band.current = undefined; scope.current = key; }
        const result = priceChartPoints(raw, range, Date.parse(session.data.snapshot.server_time), band.current);
        band.current = result.band;
        return result.points;
    }, [raw, range, session.data.snapshot.server_time]);
    const move = view.move;
    const buy = useLastBuy(ticker.id, large);
    const mark = buy && band.current ? placeLastBuy(buy, band.current, range, Date.parse(session.data.snapshot.server_time)) : null;
    const overlay = mark && mark.y !== null ? <>
        <span className="chart-last-buy" style={{ top: `${(mark.y / 80) * 100}%` }} aria-hidden="true"><span>You bought</span></span>
        {mark.x !== null && <span className="chart-last-buy-dot" style={{ left: `${(mark.x / 320) * 100}%`, top: `${(mark.y / 80) * 100}%` }} aria-hidden="true" />}
    </> : undefined;
    return <span ref={node} className={`live-trend ${move}`}>
    {view.status === "unavailable" ? <span className="chart-empty">Price history unavailable {large && <button type="button" className="text-button" onClick={() => void session.retryChart?.(ticker.id, range).catch(() => { })}>Retry</button>}</span> : view.status !== "ready" ? <span className="chart-empty">{view.status === "updating" ? "Updating price history…" : view.status === "loading" ? "Loading price history…" : "Not enough price history for this window"}</span> : points.length === 1 ? <span className="chart-empty">One recorded price. The chart will appear after another price update.</span> : large ? <InteractiveChart points={points} label={`Explore ${ticker.symbol} price history`} direction={move} overlay={overlay} stepped candleWindow={{ minutes: range, now: Date.parse(session.data.snapshot.server_time) }}/> : <svg className={`trend ${move}`} viewBox="0 0 320 80" preserveAspectRatio="none" role="img" aria-label={`${ticker.symbol} ${range}-minute price history`}><PriceGraphic points={points}/></svg>}
    {buy && <span className="chart-last-buy-note">You last bought at {formatRoundedAmount({ atoms: buy.price_e8, scale: 4, unit: "XT" })} XT a coin, fee included, at {new Date(buy.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}{mark?.y === null ? " (off this chart)" : ""}.</span>}
  </span>;
}
