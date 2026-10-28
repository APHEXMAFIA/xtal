"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { usePortfolioHistory } from "./use-portfolio-history";
import type { PortfolioObservation } from "@/lib/portfolio-observations";
import { liveApi, handleSession, WireError } from "@/lib/wire-api";
import type { SnapshotResponse, WireTick, Intent } from "@/lib/wire";
import { PreferencesProvider } from "./preferences-provider";
import { TradingApp } from "./trading-app";
import { liveTicker } from "@/lib/live-display";
import { Brand } from "./brand";
import Link from "next/link";
export type UncertainOrder = { baseline: string | null; intent: Intent };
type MarketSession = {
  data: SnapshotResponse;
  error: string;
  reviewOnly?: boolean;
  histories: Record<string, WireTick[]>;
  historyErrors: Record<string, string>;
  portfolioHistory?: PortfolioObservation[];
  portfolioWarning?: string;
  clearPortfolioHistory?: () => void;
  refresh: () => Promise<SnapshotResponse>;
  busy: boolean;
  setBusy: (value: boolean) => void;
  uncertain: UncertainOrder | null;
  setUncertain: (value: UncertainOrder | null) => void;
};
export const Live = createContext<MarketSession | null>(null);
export const useLiveMarket = () => useContext(Live);
export function LiveMarket({
  inspectId,
  initialRange = 60,
}: {
  inspectId?: string;
  initialRange?: 10 | 30 | 60;
}) {
  const [data, setData] = useState<SnapshotResponse | null>(null),
    [error, setError] = useState("");
  const [histories, setHistories] = useState<Record<string, WireTick[]>>({}),
    [historyErrors, setHistoryErrors] = useState<Record<string, string>>({});
  const {
    series: portfolioSeries,
    warning: portfolioWarning,
    clear: clearPortfolioHistory,
  } = usePortfolioHistory(data?.snapshot ?? null);
  const [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState<UncertainOrder | null>(null);
  const active = useRef(true),
    current = useRef(data),
    pending = useRef<Promise<SnapshotResponse> | null>(null),
    request = useRef<AbortController | null>(null);
  current.current = data;
  const errorRef = useRef(error);
  errorRef.current = error;
  const refresh = useCallback(() => {
    if (pending.current) return pending.current;
    const controller = new AbortController();
    request.current = controller;
    const job = liveApi
      .snapshot(controller.signal)
      .then((result) => {
        if (active.current) {
          current.current = result;
          setData(result);
          setError("");
        }
        return result;
      })
      .catch((e) => {
        if (active.current && !controller.signal.aborted) {
          if (handleSession(e)) {
            setData(null);
            current.current = null;
          } else
            setError(e instanceof Error ? e.message : "Market unavailable.");
        }
        throw e;
      })
      .finally(() => {
        if (pending.current === job) pending.current = null;
      });
    pending.current = job;
    return job;
  }, []);
  useEffect(() => {
    active.current = true;
    void refresh().catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false,
      checking = false;
    let lastActivity = Date.now();
    const activity = () => {
      lastActivity = Date.now();
    };
    async function poll() {
      if (stopped || document.hidden || checking) return;
      checking = true;
      try {
        const prior = current.current;
        if (!prior) {
          await refresh();
        } else {
          const market = await liveApi.market(prior.snapshot.version);
          if (
            market.changed ||
            market.season?.id !== prior.snapshot.season?.id ||
            market.season?.status !== prior.snapshot.season?.status
          )
            await refresh();
          else if (errorRef.current) await refresh();
        }
      } catch (e) {
        if (!stopped) {
          if (handleSession(e)) {
            setData(null);
            current.current = null;
          } else
            setError(e instanceof Error ? e.message : "Updates unavailable.");
        }
      } finally {
        checking = false;
        if (!stopped && !document.hidden)
          timer = setTimeout(
            poll,
            (Date.now() - lastActivity < 60000 ? 5000 : 10000) +
              Math.random() * 1000,
          );
      }
    }
    function visibility() {
      if (timer) clearTimeout(timer);
      if (!document.hidden) void poll();
    }
    function restored() {
      setData(null);
      current.current = null;
      void refresh().catch(() => {});
    }
    timer = setTimeout(poll, 5000);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pageshow", restored);
    window.addEventListener("pointerdown", activity);
    window.addEventListener("keydown", activity);
    return () => {
      active.current = false;
      stopped = true;
      if (timer) clearTimeout(timer);
      request.current?.abort();
      pending.current = null;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener("pointerdown", activity);
      window.removeEventListener("keydown", activity);
    };
  }, [refresh]);
  const historyCache = useRef<Record<string, WireTick[]>>({});
  useEffect(() => {
    if (!data) return;
    const controller = new AbortController();
    const season = data.snapshot.season?.id;
    let cancelled = false;
    async function backfill(id: string) {
      try {
        let all = historyCache.current[`${season}:${id}`] || [];
        let cursor = all.at(-1)?.version || "0";
        for (let page = 0; page < 30; page++) {
          const batch = await liveApi.ticks(id, cursor, controller.signal);
          if (cancelled) return;
          const newer = batch.filter((t) => BigInt(t.version) > BigInt(cursor));
          if (batch.length && !newer.length) throw new WireError("UNAVAILABLE");
          all = [...all, ...newer];
          if (newer.length) cursor = newer.at(-1)!.version;
          if (batch.length < 2000) break;
          if (page === 29) throw new WireError("UNAVAILABLE");
        }
        if (cancelled) return;
        historyCache.current[`${season}:${id}`] = all;
        setHistories((old) => ({ ...old, [id]: all }));
        setHistoryErrors((old) => ({ ...old, [id]: "" }));
      } catch (e) {
        if (!cancelled) {
          handleSession(e);
          setHistoryErrors((old) => ({
            ...old,
            [id]: "Price history unavailable",
          }));
        }
      }
    }
    for (const ticker of data.snapshot.tickers) void backfill(ticker.id);
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [data]);
  if (!data)
    return (
      <div className="profile-page">
        <header className="profile-topbar">
          <Brand />
        </header>
        <main className="profile-main">
          <h1>Market</h1>
          {error ? (
            <section className="empty-state">
              <h2>Market unavailable</h2>
              <p role="alert">{error}</p>
              <button
                className="button"
                onClick={() => void refresh().catch(() => {})}
              >
                Retry
              </button>
              <p>
                <Link href="/sign-in">Sign in</Link>
              </p>
            </section>
          ) : (
            <p role="status">Loading market…</p>
          )}
        </main>
      </div>
    );
  const tickers = data.snapshot.tickers.map((t) =>
    liveTicker(t, data.snapshot.season?.status),
  );
  return (
    <Live.Provider
      value={{
        data,
        error,
        histories,
        historyErrors,
        portfolioWarning,
        clearPortfolioHistory,
        portfolioHistory:
          portfolioSeries.scope ===
          JSON.stringify([
            data.snapshot.player.username,
            data.snapshot.season?.id ?? null,
          ])
            ? portfolioSeries.points
            : [],
        refresh,
        busy,
        setBusy,
        uncertain,
        setUncertain,
      }}
    >
      <PreferencesProvider
        key={data.snapshot.player.username}
        scope={`account:${data.snapshot.player.username}`}
      >
        {inspectId ? (
          <LiveInspect id={inspectId} range={initialRange} />
        ) : (
          <TradingApp
            tickers={tickers}
            popularIds={[]}
            preview={false}
            accountUsername={data.snapshot.player.username}
          />
        )}
      </PreferencesProvider>
    </Live.Provider>
  );
}
import { InspectTicker } from "./inspect-ticker";
function LiveInspect({ id, range }: { id: string; range: 10 | 30 | 60 }) {
  const session = useLiveMarket()!;
  const raw = session.data.snapshot.tickers.find((t) => t.id === id);
  return (
    <InspectTicker
      ticker={
        raw ? liveTicker(raw, session.data.snapshot.season?.status) : null
      }
      preview={false}
      initialRange={range}
      accountUsername={session.data.snapshot.player.username}
    />
  );
}
