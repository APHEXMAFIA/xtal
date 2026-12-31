"use client";
import type { CashLeaderboardSource } from "@/lib/cash-leaderboard";
import { liveCashLeaderboard } from "@/lib/social-live";
import type { Page } from "@/lib/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { usePortfolioHistory } from "./use-portfolio-history";
import { usePendingTrade } from "./use-pending-trade";
import type { PortfolioObservation } from "@/lib/portfolio-observations";
import { liveApi, handleSession, validateMarket } from "@/lib/wire-api";
import type { SnapshotResponse, WireTick, WireChartPoint, Intent, WireMarket } from "@/lib/wire";
import { MarketStore } from "@/lib/market-store";
import { forgetMarket, recallMarket, rememberMarket } from "@/lib/market-memory";
import { MarketPolling, MarketTabs } from "@/lib/market-polling";
import { CatchupSeen } from "@/lib/market-state";
import { NO_EVENTS, type MarketEvents } from "@/lib/move-alerts";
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
    cashLeaderboard?: CashLeaderboardSource;
    histories: Record<string, WireTick[]>;
    historyErrors: Record<string, string>;
    charts?: Record<string, WireChartPoint[]>;
    watchChart?: (id: string, minutes: number) => () => void;
    retryChart?: (id: string, minutes: number) => Promise<void>;
    paused?: boolean;
    resume?: () => void;
    catchupNotice?: string;
    /** Big-move flags from the newest market poll (warning or active, direction hidden). */
    events?: MarketEvents;
    afterHours?: boolean;
    valuationEstimated?: boolean;
    portfolioHistory?: PortfolioObservation[];
    portfolioWarning?: string;
    clearPortfolioHistory?: () => void;
    /** Asks the polling leader for a market update. `snapshot: true` also reloads this tab's snapshot, for balance
     *  changes that do not move the market version (comeback cash), which a poll would answer as unchanged. */
    refresh: (options?: { snapshot?: boolean }) => Promise<SnapshotResponse>;
    busy: boolean;
    setBusy: (value: boolean) => void;
    uncertain: UncertainOrder | null;
    orderBlocked?: boolean;
    /** Showing the remembered market; this page's own copy has not arrived yet. */
    remembered?: boolean;
    orderWarning?: string;
    setUncertain: (value: UncertainOrder | null) => void;
};
export const Live = createContext<MarketSession | null>(null);
export const useLiveMarket = () => useContext(Live);
export function MarketStatus() {
    const session = useLiveMarket();
    return <>{session?.paused && <button type="button" className="market-pause" onClick={session.resume}>Paused, tap to resume</button>}
    {session?.orderWarning && <p className="catchup-banner" role="alert">{session.orderWarning} <Link href="/privacy">Support and recovery information</Link></p>}
    {session?.catchupNotice && <p className="catchup-banner" role="status">{session.catchupNotice}</p>}</>;
}
export function LiveMarket({ inspectId, initialRange = 60, initialPage }: {
    inspectId?: string;
    initialRange?: 10 | 30 | 60 | 1440;
    initialPage?: Page;
}) {
    const [data, setData] = useState<SnapshotResponse | null>(() => recallMarket()?.data ?? null), [error, setError] = useState("");
    const [charts, setCharts] = useState<Record<string, WireChartPoint[]>>(() => recallMarket()?.charts ?? {}), [historyErrors, setHistoryErrors] = useState<Record<string, string>>({});
    const [paused, setPaused] = useState(false), [notice, setNotice] = useState(""), [estimated, setEstimated] = useState(false);
    const [afterHours, setAfterHours] = useState(false), [events, setEvents] = useState<MarketEvents>(NO_EVENTS);
    useEffect(() => { setAfterHours(isAfterHoursLA()); }, []);
    useEffect(() => {
        document.documentElement.toggleAttribute("data-after-hours", afterHours);
        return () => document.documentElement.removeAttribute("data-after-hours");
    }, [afterHours]);
    // Orders wait for this page's own copy of the market, never one remembered from a moment ago.
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState<UncertainOrder | null>(null);
    const recovery = usePendingTrade(data?.snapshot.player.username);
    const restoredUncertain = recovery.record && !busy ? { baseline: recovery.record.baseline, intent: recovery.record.intent } : null;
    const storeRef = useRef<MarketStore | null>(null), pollRef = useRef<() => void>(() => { }), resumeRef = useRef<() => void>(() => { });
    const { series, warning, clear } = usePortfolioHistory(data?.snapshot ?? null);
    const watchChart = useCallback((id: string, minutes: number) => storeRef.current?.watch(id, minutes) ?? (() => { }), []);
    const retryChart = useCallback(async (id: string, minutes: number) => { await storeRef.current?.chart(id, minutes, true); }, []);
    const refresh = useCallback(async (options?: { snapshot?: boolean }) => {
        pollRef.current();
        if (options?.snapshot === true)
            await storeRef.current?.reload();
        if (!storeRef.current?.data)
            throw new Error("Market unavailable");
        return storeRef.current.data;
    }, []);
    useEffect(() => {
        let active = true, frame: number | undefined, rankTimer: ReturnType<typeof setTimeout> | undefined;
        let poller: MarketPolling | undefined, tabs: MarketTabs | undefined;
        const last = recallMarket();
        // A remembered account that turns out not to be signed in any more reloads the page.
        let initialAccount: string | undefined = last?.data.snapshot.player.username;
        let fresh = false;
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
                forgetMarket();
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
                if (fresh && store.data)
                    rememberMarket(store.data, store.charts);
                setHistoryErrors(store.errors);
                setEstimated(store.estimated);
                setEvents(store.events);
            });
        }, liveApi, Date.now, e => failure(e), () => tabs?.request());
        storeRef.current = store;
        if (last) {
            store.data = last.data;
            store.charts = last.charts;
        }
        const failure = (e: unknown) => {
            if (!active)
                return;
            if (handleSession(e)) {
                forgetMarket();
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
                    store.noteEvents(market);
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
            // A different account is already reloading the page: start nothing for it.
            const scope = initial.snapshot.player.username;
            if (!active || (initialAccount && initialAccount !== scope))
                return;
            initialAccount = scope;
            fresh = true;
            setConfirmed(true);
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
    return <Live.Provider value={{ data, error, cashLeaderboard: liveCashLeaderboard, histories: {}, historyErrors, charts, watchChart, retryChart, paused, resume: () => resumeRef.current(), catchupNotice: notice, events, afterHours, valuationEstimated: estimated, portfolioHistory: series.points, portfolioWarning: warning, clearPortfolioHistory: clear, refresh, busy, setBusy, uncertain: restoredUncertain ?? uncertain, setUncertain, remembered: !confirmed, orderBlocked: !confirmed || !recovery.ready || !!recovery.error || !!recovery.record, orderWarning: recovery.error || (recovery.record && !busy ? "An earlier order is pending or unresolved. New orders remain blocked in this browser, including after navigation or reload." : "") }}>
    <PreferencesProvider key={data.snapshot.player.username} scope={`account:${data.snapshot.player.username}`}>
      {inspectId ? <LiveInspect id={inspectId} range={initialRange}/> : <TradingApp initialPage={initialPage} tickers={tickers} popularIds={[]} preview={false} accountUsername={data.snapshot.player.username}/>}
    </PreferencesProvider>
  </Live.Provider>;
}
import { InspectTicker } from "./inspect-ticker";
function LiveInspect({ id, range }: {
    id: string;
    range: 10 | 30 | 60 | 1440;
}) {
    const session = useLiveMarket()!;
    const raw = session.data.snapshot.tickers.find((t) => t.id === id);
    return (<InspectTicker ticker={raw ? liveTicker(raw, session.data.snapshot.season?.status) : null} preview={false} initialRange={range} accountUsername={session.data.snapshot.player.username}/>);
}
