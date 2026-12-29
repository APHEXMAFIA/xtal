"use client";
import { MarketStatus, useLiveMarket } from "./live-session";
import { LiveTradeTicket } from "./live-trade-ticket";
import { useState } from "react";
import Link from "next/link";
import { Brand } from "./brand";
import { AfterHoursBadge } from "./after-hours-badge";
import { AccountControl } from "./account-control";
import { Price, Change, Trend } from "./ticker-card";
import { ChartRangeControls } from "./chart-range";
import { ChatterDock } from "./chatter-dock";
import { useChatterOpen } from "@/lib/chatter-open";
import type { MarketTicker } from "@/lib/market";
import type { ChartRange } from "@/lib/chart";
export function InspectTicker({
  ticker,
  preview,
  initialRange,
  accountUsername,
}: {
  ticker: MarketTicker | null;
  preview: boolean;
  initialRange: ChartRange;
  accountUsername?: string;
}) {
  const live = useLiveMarket();
  const reviewOnly = live?.reviewOnly;
  const [range, setRange] = useState(initialRange);
  const chatterOpen = useChatterOpen();
  return (
    <div
      className={`inspect-page ${ticker ? "has-chatter" : ""} ${ticker && chatterOpen ? "chatter-open" : ""}`}
    >
      {ticker && <ChatterDock tickers={[ticker]} />}
      <header className="inspect-topbar">
        <Brand preview={preview} />
        <div className="topbar-end">
          <AfterHoursBadge />
          <AccountControl preview={preview} username={accountUsername} />
          {preview && <span className="demo-indicator">Demo</span>}
        </div>
      </header>
      <main className="inspect-content">
        <MarketStatus/>
        <Link
          className="inspect-back"
          href={
            preview
              ? reviewOnly
                ? "/?preview=1&review=1"
                : "/?preview=1"
              : "/"
          }
        >
          ← Back to Market
        </Link>
        {ticker ? (
          <>
            <div className="inspect-heading">
              <div>
                <h1>{ticker.symbol}</h1>
                <p>{ticker.name}</p>
              </div>
              <div>
                <p className="secondary">Price per coin</p>
                <div className="chart-price">
                  <Price ticker={ticker} />
                </div>
                <Change ticker={ticker} range={range} />
              </div>
            </div>
            <div className={live ? "inspect-terminal" : undefined}>
              <section
                className="inspect-chart"
                aria-label={`${ticker.symbol} expanded chart`}
              >
                <div className="inspect-chart-toolbar">
                  <h2>Price history</h2>
                  <ChartRangeControls range={range} onChange={setRange} />
                </div>
                <Trend ticker={ticker} large range={range} />
                <div className="chart-axis">
                  <span>
                    {range === 1440 ? "1 day" : range === 60 ? "1 hour" : `${range} minutes`} ago
                  </span>
                  <span>{preview ? "Sample end" : "Now"}</span>
                </div>
                <p className="disclosure">
                  {preview
                    ? "Demo chart. Range controls show illustrative portions of sample data, not timestamped market prices."
                    : "Prices from the current season."}
                </p>
              </section>
              {live && (
                <aside className="inspect-trade" aria-label={`Trade ${ticker.symbol}`}>
                  <LiveTradeTicket ticker={ticker} />
                </aside>
              )}
            </div>
          </>
        ) : (
          <section className="empty-state">
            <h1>Ticker unavailable</h1>
            <p>This ticker is not available in the current season.</p>
          </section>
        )}
      </main>
    </div>
  );
}
