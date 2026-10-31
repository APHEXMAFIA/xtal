import { useLiveMarket } from "./live-session";
import { InteractiveChart } from "./interactive-chart";
import { LiveTrend } from "./live-trend";
import { priceObservations } from "@/lib/chart-display";
import { percentText, tickPoints } from "@/lib/live-display";
import { chartKey } from "@/lib/market-state";
import { windowChangeBps, windowLabel } from "@/lib/window-change";
import { stillAhead } from "@/lib/pump-guard";
import { sampleChartWindow, type ChartRange } from "@/lib/chart";
import { useId } from "react";
import { Money } from "./brand";
import { formatRoundedAmount } from "@/lib/format";
import { direction, type MarketTicker } from "@/lib/market";
export function Price({ ticker }: { ticker: MarketTicker }) {
  return ticker.price ? (
    <Money value={formatRoundedAmount(ticker.price)} unit={ticker.price.unit} />
  ) : (
    <span className="missing-value">Price unavailable</span>
  );
}
/** Change over the chart window shown beside it; season change until that history loads. */
export function useWindowChange(ticker: MarketTicker, range: ChartRange) {
  const live = useLiveMarket();
  const bps = live?.charts
    ? windowChangeBps(
        live.charts[chartKey(ticker.id, range)],
        range,
        Date.parse(live.data.snapshot.server_time),
        ticker.price?.atoms,
      )
    : null;
  return bps === null
    ? { change: ticker.seasonChange, period: "since season start" }
    : { change: percentText(bps), period: windowLabel(range) };
}
export function Change({ ticker, range = 60 }: { ticker: MarketTicker; range?: ChartRange }) {
  const { change, period } = useWindowChange(ticker, range);
  return (
    <span className={`change ${direction(change)}`}>
      {change === null ? "Change unavailable" : <>{change}%</>}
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
  if(live?.watchChart)return <LiveTrend ticker={ticker} range={range} large={large}/>;
  const samples = sampleChartWindow(ticker.sampleTrend, range);
  const history = live?.histories[ticker.id];
  const livePoints =
    live && history
      ? tickPoints(history, range, Date.parse(live.data.snapshot.server_time))
      : null;
  if (live ? !livePoints || live.historyErrors[ticker.id] : !samples)
    return (
      <span className={large ? "chart-empty large" : "chart-empty"}>
        {live && !live.historyErrors[ticker.id]
          ? "Not enough price history in this window"
          : "Price history unavailable"}
      </span>
    );
  if (large && live && history) {
    return (
      <InteractiveChart
        key={`${ticker.id}:${range}`}
        points={priceObservations(
          history,
          range,
          Date.parse(live.data.snapshot.server_time),
        )}
        label={`Explore ${ticker.symbol} price history`}
        direction={direction(ticker.seasonChange)}
      />
    );
  }
  // These are fixture chart coordinates, not prices or financial arithmetic.
  const points =
    livePoints ||
    samples!
      .map((y, i) => `${(i * 320) / (samples!.length - 1)},${y + 7}`)
      .join(" ");
  return (
    <svg
      className={`trend ${direction(ticker.seasonChange)} ${large ? "large" : ""}`}
      viewBox="0 0 320 80"
      preserveAspectRatio="none"
      role="img"
      aria-label={
        live
          ? `${ticker.symbol} ${range}-minute price history`
          : `Illustrative ${ticker.symbol} ${range}-minute trend; sample data, not live prices`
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
  const now = useLiveMarket()?.data.snapshot.server_time;
  const paused = !!now && stillAhead(ticker.pausedUntil, now);
  return (
    <button
      className="ticker-card"
      onClick={(event) => onOpen(ticker, event.currentTarget)}
      aria-label={`Preview ${ticker.symbol}, ${ticker.name}`}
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
    </button>
  );
}
