"use client";
import type { Page } from "@/lib/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { usePortfolioHistory } from "./use-portfolio-history";
import { usePendingTrade } from "./use-pending-trade";
import type { PortfolioObservation } from "@/lib/portfolio-observations";
import { liveApi, handleSession, validateMarket } from "@/lib/wire-api";
import { browserPendingTrades, tradePostInFlight } from "@/lib/pending-trade";
import type { SnapshotResponse, WireTick, WireChartPoint, Intent, WireMarket, TradeReceipt } from "@/lib/wire";
import { MarketStore } from "@/lib/market-store";
import { MarketPolling, MarketTabs } from "@/lib/market-polling";
import { CatchupSeen } from "@/lib/market-state";
import { afterHoursFromRegime, isAfterHoursLA } from "@/lib/after-hours";
import { PreferencesProvider } from "./preferences-provider";
import { TradingApp } from "./trading-app";
import { liveTicker, percentText } from "@/lib/live-display";
import { Brand } from "./brand";
import Link from "next/link";
export type UncertainOrder = {
    baseline: string | null;
    intent: Intent;
};
type MarketSession = {
    data: SnapshotResponse;
    error: string;
    reviewOnly?: boolean;
    histories: Record<string, WireTick[]>;
    historyErrors: Record<string, string>;
    charts?: Record<string, WireChartPoint[]>;
    watchChart?: (id: string, minutes: number) => () => void;
    retryChart?: (id: string, minutes: number) => Promise<void>;
    paused?: boolean;
    resume?: () => void;
    catchupNotice?: string;
    afterHours?: boolean;
    valuationEstimated?: boolean;
    portfolioHistory?: PortfolioObservation[];
    portfolioWarning?: string;
    clearPortfolioHistory?: () => void;
    refresh: () => Promise<SnapshotResponse>;
    busy: boolean;
    setBusy: (value: boolean) => void;
    uncertain: UncertainOrder | null;
    orderBlocked?: boolean;
    orderWarning?: string;
    settledReceipt?: TradeReceipt | null;
    settledNote?: string;
    setUncertain: (value: UncertainOrder | null) => void;
};
export const Live = createContext<MarketSession | null>(null);
export const useLiveMarket = () => useContext(Live);
export function MarketStatus() {
    const session = useLiveMarket();
    return <>{session?.paused && <button type="button" className="market-pause" onClick={session.resume}>Paused, tap to resume</button>}
    {session?.orderWarning && <p className="catchup-banner" role="alert">{session.orderWarning} <Link href="/privacy">Support and recovery information</Link></p>}
    {session?.settledNote && <p className="catchup-banner" role="status">{session.settledNote}</p>}
    {session?.catchupNotice && <p className="catchup-banner" role="status">{session.catchupNotice}</p>}</>;
}
export function LiveMarket({ inspectId, initialRange = 60, initialPage }: {
    inspectId?: string;
    initialRange?: 10 | 30 | 60;
    initialPage?: Page;
}) {
    const [data, setData] = useState<SnapshotResponse | null>(null), [error, setError] = useState("");
    const [charts, setCharts] = useState<Record<string, WireChartPoint[]>>({}), [historyErrors, setHistoryErrors] = useState<Record<string, string>>({});
    const [paused, setPaused] = useState(false), [notice, setNotice] = useState(""), [estimated, setEstimated] = useState(false);
    const [afterHours, setAfterHours] = useState(false);
    useEffect(() => { setAfterHours(isAfterHoursLA()); }, []);
    useEffect(() => {
        document.documentElement.toggleAttribute("data-after-hours", afterHours);
        return () => document.documentElement.removeAttribute("data-after-hours");
    }, [afterHours]);
    const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState<UncertainOrder | null>(null);
    const [settledReceipt, setSettledReceipt] = useState<TradeReceipt | null>(null), [settledNote, setSettledNote] = useState("");
    const recovery = usePendingTrade(data?.snapshot.player.username);
    const resumeStarted = useRef(false);
    const restoredUncertain = recovery.record ? { baseline: recovery.record.baseline, intent: recovery.record.intent } : null;
    const storeRef = useRef<MarketStore | null>(null), pollRef = useRef<() => void>(() => { }), resumeRef = useRef<() => void>(() => { });
    const { series, warning, clear } = usePortfolioHistory(data?.snapshot ?? null);
    const watchChart = useCallback((id: string, minutes: number) => storeRef.current?.watch(id, minutes) ?? (() => { }), []);
    const retryChart = useCallback(async (id: string, minutes: number) => { await storeRef.current?.chart(id, minutes, true); }, []);
    const refresh = useCallback(async () => {
        pollRef.current();
        if (!storeRef.current?.data)
            throw new Error("Market unavailable");
        return storeRef.current.data;
    }, []);
    const account = data?.snapshot.player.username;
    useEffect(() => {
        if (!account || !recovery.ready || resumeStarted.current) return;
        const record = recovery.record;
        if (!record?.requestId) {
            resumeStarted.current = true;
            return;
        }
        if (tradePostInFlight(record.id)) return;
        resumeStarted.current = true;
        void browserPendingTrades(account).resume(liveApi.resolveTrade).then((result) => {
            if (!result) return;
            if ("execution" in result) {
                setSettledReceipt(result);
                setSettledNote(`Receipt #${result.execution.receipt_id} confirmed.`);
                setUncertain(null);
                void refresh().catch(() => {});
            } else {
                setSettledReceipt(null);
                setSettledNote("The earlier order was not placed.");
                setUncertain(null);
            }
        }).catch((e) => { handleSession(e); });
    }, [account, recovery.ready, recovery.record, refresh]);
    useEffect(() => {
        let active = true, frame: number | undefined, rankTimer: ReturnType<typeof setTimeout> | undefined;
        let poller: MarketPolling | undefined, tabs: MarketTabs | undefined;
        let initialAccount: string | undefined;
        let requestedSince: string | undefined;
        let seen: CatchupSeen;
        try {
            seen = new CatchupSeen(window.localStorage);
        }
        catch {
            seen = new CatchupSeen();
        }
        const store = new MarketStore(() => {
            if (initialAccount && store.data?.snapshot.player.username !== initialAccount) {
                tabs?.stop();
                poller?.stop();
                store.stop();
                window.location.replace("/");
                return;
            }
            if (!active || frame !== undefined)
                return;
            frame = requestAnimationFrame(() => {
                frame = undefined;
                if (!active)
                    return;
                setData(store.data);
                setCharts(store.charts);
                setHistoryErrors(store.errors);
                setEstimated(store.estimated);
            });
        }, liveApi, Date.now, e => failure(e), () => tabs?.request());
        storeRef.current = store;
        const failure = (e: unknown) => {
            if (!active)
                return;
            if (handleSession(e)) {
                setData(null);
                return;
            }
            setError(e instanceof Error ? e.message : "Market updates unavailable.");
        };
        async function receive(market: WireMarket, broadcast = false) {
            try {
                if (broadcast)
                    tabs?.publish(market);
                if (active)
                    setAfterHours(prev => afterHoursFromRegime(market.regime, prev));
                if (store.data && !market.changed && BigInt(market.version) > BigInt(store.data.snapshot.version)) {
                    tabs?.request();
                    return;
                }
                const applied = await store.receive(market);
                if (!active || !applied)
                    return;
                setError("");
                if (market.catchup && store.data?.snapshot.season && seen.take(store.data.snapshot.season.id, market.catchup.step_no)) {
                    const moves = market.catchup.moves.filter(m => m.bps !== 0).map(m => {
                        const symbol = store.data!.snapshot.tickers.find(t => t.id === m.ticker_id)?.symbol;
                        return symbol ? `${symbol} ${percentText(String(m.bps))}%` : null;
                    }).filter(Boolean);
                    if (moves.length)
                        setNotice(`While everyone was away: ${moves.join(", ")}`);
                }
            }
            catch (e) {
                failure(e);
            }
        }
        function eligibility() { tabs?.setEligible(!document.hidden && !poller?.paused); }
        let lastActivity = 0;
        function activity() {
            if (Date.now() - lastActivity < 1000 && !poller?.paused)
                return;
            lastActivity = Date.now();
            const wasPaused = poller?.paused;
            poller?.activity();
            eligibility();
            if (wasPaused)
                tabs?.request();
        }
        function visibility() {
            poller?.visibility(document.hidden);
            eligibility();
            if (!document.hidden)
                tabs?.request();
        }
        const focus = () => poller?.focus(document.hasFocus());
        const online = () => { if (!document.hidden) { activity(); tabs?.request(); } };
        function rank() {
            if (!active)
                return;
            if (!document.hidden && !poller?.paused)
                void store.rankIfDue().catch(failure);
            rankTimer = setTimeout(rank, 180000);
        }
        void store.snapshot().then(initial => {
            if (!active)
                return;
            const scope = initial.snapshot.player.username;
            initialAccount = scope;
            poller = new MarketPolling({ poll: async (signal) => { const since = requestedSince; requestedSince = undefined; await store.rankIfDue(); return store.poll(signal, since); }, result: m => void receive(m, true), error: failure, pause: value => {
                    if (active)
                        setPaused(value);
                    eligibility();
                } });
            let channel: BroadcastChannel | null = null;
            try {
                if (typeof BroadcastChannel !== "undefined")
                    channel = new BroadcastChannel("xtal-market");
            }
            catch { }
            tabs = new MarketTabs({ id: crypto.randomUUID(), scope, channel, cursor: () => store.cursor(), leader: value => poller?.setLeader(value && channel !== null), market: m => {
                    try {
                        void receive(validateMarket(m));
                    }
                    catch { }
                }, request: since => { if (since && (!requestedSince || BigInt(since) < BigInt(requestedSince)))
                    requestedSince = since; poller?.immediate(); } });
            if (!channel)
                setError("Market updates need browser tab coordination. Refresh in a supported browser to retry.");
            pollRef.current = () => { poller?.activity(); eligibility(); tabs?.request(); };
            resumeRef.current = () => { activity(); tabs?.request(); };
            poller.visibility(document.hidden);
            poller.focus(document.hasFocus());
            eligibility();
            document.addEventListener("visibilitychange", visibility);
            window.addEventListener("focus", focus);
            window.addEventListener("blur", focus);
            window.addEventListener("online", online);
            window.addEventListener("pointerdown", activity, { passive: true });
            window.addEventListener("pointermove", activity, { passive: true });
            window.addEventListener("keydown", activity);
            window.addEventListener("wheel", activity, { passive: true });
            rankTimer = setTimeout(rank, 180000);
        }).catch(failure);
        return () => {
            active = false;
            if (frame !== undefined)
                cancelAnimationFrame(frame);
            if (rankTimer)
                clearTimeout(rankTimer);
            tabs?.stop();
            poller?.stop();
            store.stop();
            pollRef.current = () => { };
            resumeRef.current = () => { };
            document.removeEventListener("visibilitychange", visibility);
            window.removeEventListener("focus", focus);
            window.removeEventListener("blur", focus);
            window.removeEventListener("online", online);
            window.removeEventListener("pointerdown", activity);
            window.removeEventListener("pointermove", activity);
            window.removeEventListener("keydown", activity);
            window.removeEventListener("wheel", activity);
        };
    }, []);
    if (!data)
        return <div className="profile-page"><header className="profile-topbar"><Brand /></header><main className="profile-main"><h1>Market</h1>{error ? <section className="empty-state"><h2>Market unavailable</h2><p role="alert">{error}</p><button className="button" onClick={() => window.location.reload()}>Retry</button><p><Link href="/sign-in">Sign in</Link></p></section> : <p role="status">Loading market…</p>}</main></div>;
    const tickers = data.snapshot.tickers.map(t => liveTicker(t, data.snapshot.season?.status));
    return <Live.Provider value={{ data, error, histories: {}, historyErrors, charts, watchChart, retryChart, paused, resume: () => resumeRef.current(), catchupNotice: notice, afterHours, valuationEstimated: estimated, portfolioHistory: series.points, portfolioWarning: warning, clearPortfolioHistory: clear, refresh, busy, setBusy, uncertain: restoredUncertain ?? uncertain, setUncertain, settledReceipt, settledNote, orderBlocked: !recovery.ready || !!recovery.error || !!recovery.record, orderWarning: recovery.error || (recovery.record ? "An earlier order is pending or unresolved. New orders remain blocked in this browser, including after navigation or reload." : "") }}>
    <PreferencesProvider key={data.snapshot.player.username} scope={`account:${data.snapshot.player.username}`}>
      {inspectId ? <LiveInspect id={inspectId} range={initialRange}/> : <TradingApp initialPage={initialPage} tickers={tickers} popularIds={[]} preview={false} accountUsername={data.snapshot.player.username}/>}
    </PreferencesProvider>
  </Live.Provider>;
}
import { InspectTicker } from "./inspect-ticker";
function LiveInspect({ id, range }: {
    id: string;
    range: 10 | 30 | 60;
}) {
    const session = useLiveMarket()!;
    const raw = session.data.snapshot.tickers.find((t) => t.id === id);
    return (<InspectTicker ticker={raw ? liveTicker(raw, session.data.snapshot.season?.status) : null} preview={false} initialRange={range} accountUsername={session.data.snapshot.player.username}/>);
}
