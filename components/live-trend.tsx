"use client";
import { useEffect, useMemo, useRef } from "react";
import { useLiveMarket } from "./live-session";
import { chartKey } from "@/lib/market-state";
import { priceChartPoints, type PriceBand } from "@/lib/price-chart";
import { PriceGraphic } from "./price-graphic";
import { InteractiveChart } from "./interactive-chart";
import type { MarketTicker } from "@/lib/market";
import { useTickerRange } from "./use-ticker-range";
import { usePriceLines } from "./price-lines";
import { fitPriceLines, kindText, priceText } from "@/lib/price-lines";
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
    const chart = useMemo(() => {
        if (scope.current !== key) { band.current = undefined; scope.current = key; }
        const result = priceChartPoints(raw, range, Date.parse(session.data.snapshot.server_time), band.current);
        band.current = result.band;
        return result;
    }, [raw, range, session.data.snapshot.server_time]);
    // Open price lines on the large coin chart only. Null (no provider, or the feature is off) leaves the chart alone.
    const priceLines = usePriceLines();
    const open = large ? priceLines?.lines.filter(l => l.status === "open" && l.ticker_id === ticker.id) ?? [] : [];
    const openKey = open.map(l => l.id).join();
    const unit = ticker.price?.unit;
    const { points, marks, outside } = useMemo(() => fitPriceLines(chart.points, chart.band, open, unit), [chart, openKey, unit]);
    const note = outside.length
        ? `Not shown, too far from these prices: ${outside.map(l => `${kindText[l.kind].name} ${priceText(l.price_e8)} ${unit}`).join(", ")}.`
        : undefined;
    const move = view.move;
    return <span ref={node} className={`live-trend ${move}`}>
    {view.status === "unavailable" ? <span className="chart-empty">Price history unavailable {large && <button type="button" className="text-button" onClick={() => void session.retryChart?.(ticker.id, range).catch(() => { })}>Retry</button>}</span> : view.status !== "ready" ? <span className="chart-empty">{view.status === "updating" ? "Updating price history…" : view.status === "loading" ? "Loading price history…" : "Not enough price history for this window"}</span> : points.length === 1 ? <span className="chart-empty">One recorded price. The chart will appear after another price update.</span> : large ? <InteractiveChart points={points} label={`Explore ${ticker.symbol} price history`} direction={move} marks={marks} note={note} stepped/> : <svg className={`trend ${move}`} viewBox="0 0 320 80" preserveAspectRatio="none" role="img" aria-label={`${ticker.symbol} ${range}-minute price history`}><PriceGraphic points={points}/></svg>}
  </span>;
}
