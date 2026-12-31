import { useLiveMarket } from "./live-session";
import { LiveTrend } from "./live-trend";
import { useTickerRange } from "./use-ticker-range";
import { stillAhead } from "@/lib/pump-guard";
import { sampleChartWindow, type ChartRange } from "@/lib/chart";
import { useEffect, useId, useRef, useState } from "react";
import { useGlide } from "./use-glide";
import { Money } from "./brand";
import { formatRoundedAmount } from "@/lib/format";
import { direction, type MarketTicker } from "@/lib/market";
import { moveBadge, type MarketEvents } from "@/lib/move-alerts";
export function Price({ ticker }: { ticker: MarketTicker }) {
  const atoms = ticker.price?.atoms ?? null;
  const shown = useGlide(ticker.id, atoms);
  const prevRef = useRef<string | null>(atoms);
  const [flash, setFlash] = useState<"" | "up" | "down">("");
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = atoms;
    if (!prev || !atoms || prev === atoms) return;
    try {
      const nextVal = BigInt(atoms);
      const prevVal = BigInt(prev);
      if (nextVal === prevVal) return;
      setFlash(nextVal > prevVal ? "up" : "down");
      const timer = setTimeout(() => setFlash(""), 650);
      return () => clearTimeout(timer);
    } catch {
      return;
    }
  }, [atoms]);
  return ticker.price ? (
    <span className={flash ? `price-flash price-flash-${flash}` : "price-flash"}>
      <Money value={formatRoundedAmount({ ...ticker.price, atoms: shown ?? ticker.price.atoms })} unit={ticker.price.unit} />
    </span>
  ) : (
    <span className="missing-value">Price unavailable</span>
  );
}
/** Return and graph share one selected-window model. Missing live history has no fallback metric. */
export function useWindowChange(ticker: MarketTicker, range: ChartRange) {
  return useTickerRange(ticker, range);
}
export function Change({ ticker, range = 60 }: { ticker: MarketTicker; range?: ChartRange }) {
  const { change, period, status } = useWindowChange(ticker, range);
  return (
    <span className={`change ${direction(change)}`}>
      {change === null ? status === "updating" ? "Updating history…" : "Change unavailable" : <>{change}%</>}
      <span className="change-period"> {period}</span>
    </span>
  );
}
export function TickerIdentity({
  ticker,
  heading = false,
  subtitle = true,
}: {
  ticker: MarketTicker;
  heading?: boolean;
  subtitle?: boolean;
}) {
  const Wrapper = heading ? "div" : "span";
  return (
    <Wrapper className="ticker-identity">
      <span className="ticker-icon" aria-hidden="true">
        {ticker.symbol.slice(0, 2)}
      </span>
      <Wrapper className="ticker-name">
        {heading ? (
          <h2 id="ticker-title">{ticker.symbol}</h2>
        ) : (
          <strong>{ticker.symbol}</strong>
        )}
        {subtitle && <span>{ticker.name}</span>}
      </Wrapper>
    </Wrapper>
  );
}
export function Trend({
  ticker,
  large = false,
  range = 60,
}: {
  ticker: MarketTicker;
  large?: boolean;
  range?: ChartRange;
}) {
  const id = useId().replace(/:/g, "");
  const live = useLiveMarket();
  if(live)return <LiveTrend ticker={ticker} range={range} large={large}/>;
  const samples = sampleChartWindow(ticker.sampleTrend, range);
  if (!samples)
    return (
      <span className={large ? "chart-empty large" : "chart-empty"}>
        Price history unavailable
      </span>
    );
  // These are fixture chart coordinates, not prices or financial arithmetic.
  const points =
    samples
      .map((y, i) => `${(i * 320) / (samples!.length - 1)},${y + 7}`)
      .join(" ");
  return (
    <svg
      className={`trend ${direction(ticker.seasonChange)} ${large ? "large" : ""}`}
      viewBox="0 0 320 80"
      preserveAspectRatio="none"
      role="img"
      aria-label={
        `Illustrative ${ticker.symbol} ${range}-minute trend; sample data, not live prices`
      }
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".09" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,80 ${points} 320,80`} fill={`url(#${id})`} />
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
/** The coin's big-move badge, re-rendered when its label changes (each countdown minute, and when the move ends).
 *  Times come from the server clock: this device's clock plus the offset measured on the latest poll. */
function useMoveBadge(events: MarketEvents | undefined, tickerId: string, symbol: string) {
  const [tick, setTick] = useState(0);
  const offset = events?.offset ?? 0;
  const badge = events ? moveBadge(events.items, tickerId, symbol, Date.now() + offset) : null;
  const next = badge?.nextChange;
  useEffect(() => {
    if (next === undefined) return;
    const delay = Math.min(2_000_000_000, Math.max(0, next - (Date.now() + offset)) + 50);
    const timer = setTimeout(() => setTick((n) => n + 1), delay);
    return () => clearTimeout(timer);
  }, [next, offset, tick]);
  return badge;
}
export function TickerCard({
  ticker,
  range = 60,
  onOpen,
}: {
  ticker: MarketTicker;
  range?: ChartRange;
  onOpen: (ticker: MarketTicker, trigger: HTMLButtonElement) => void;
}) {
  const { change } = useWindowChange(ticker, range);
  const live = useLiveMarket();
  const now = live?.data.snapshot.server_time;
  const paused = !!now && stillAhead(ticker.pausedUntil, now);
  const move = useMoveBadge(live?.events, ticker.id, ticker.symbol);
  const moveId = useId();
  return (
    <button
      className="ticker-card"
      onClick={(event) => onOpen(ticker, event.currentTarget)}
      aria-label={`Preview ${ticker.symbol}, ${ticker.name}`}
      aria-describedby={move ? moveId : undefined}
    >
      <span className="card-top">
        <TickerIdentity ticker={ticker} subtitle={false} />
        <span className="card-pricing">
          <span className="price-label">Price per coin</span>
          <span className="price">
            <Price ticker={ticker} />
          </span>
          <span className="card-return">
            <Change ticker={ticker} range={range} />
            <span className={`trend-label ${paused ? "paused" : direction(change)}`}>
              {paused
                ? "Paused"
                : direction(change) === "positive"
                ? "Rising"
                : direction(change) === "negative"
                  ? "Falling"
                  : change === null
                    ? "No trend"
                    : "Unchanged"}
            </span>
            {move && (
              <span id={moveId} className={`move-badge ${move.phase}`}>
                <span>{move.text}</span>
                {move.detail && (
                  <>
                    {" "}
                    <span className="move-detail">{move.detail}</span>
                  </>
                )}
              </span>
            )}
          </span>
        </span>
      </span>
      <span className="card-chart">
        <Trend ticker={ticker} range={range} />
      </span>
      {ticker.status !== "open" && (
        <span className="ticker-status">
          {ticker.status === "halted" ? "Trading halted" : "Ticker unavailable"}
        </span>
      )}
      {live && (
        <span className="sr-only" aria-live="polite">
          {move?.announce ?? ""}
        </span>
      )}
    </button>
  );
}
