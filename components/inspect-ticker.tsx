"use client";
import { MarketStatus, useLiveMarket } from "./live-session";
import { useState } from "react";
import Link from "next/link";
import { Brand } from "./brand";
import { AfterHoursBadge } from "./after-hours-badge";
import { AccountControl } from "./account-control";
import { usePlayerNotices } from "./player-notices";
import { Price, Change, Trend } from "./ticker-card";
import { ChartRangeControls } from "./chart-range";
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
  const season = live?.data.snapshot.season ?? null;
  const notices = usePlayerNotices({
    enabled: Boolean(live) && !preview,
    market: live
      ? {
          tradingHalted: season?.status === "halted",
          season:
            season && (season.status === "open" || season.status === "halted")
              ? { id: season.id, endsAt: season.ends_at }
              : null,
        }
      : null,
  });
  const reviewOnly = live?.reviewOnly;
  const [range, setRange] = useState(initialRange);
  return (
    <div className="inspect-page">
      <header className="inspect-topbar">
        <Brand preview={preview} />
        <div className="topbar-end">
          {notices.bell}
          <AfterHoursBadge />
          <AccountControl preview={preview} username={accountUsername} />
          {preview && <span className="demo-indicator">Demo</span>}
        </div>
      </header>
      {notices.banners}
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
                  {range === 1440 ? "1 day" : range === 60 ? "1 hour" : `${range} minutes`} ·{" "}
                  {preview ? "sample window" : "history window"}
                </span>
                <span>{preview ? "Sample end" : "Latest snapshot"}</span>
              </div>
              <p className="disclosure">
                {preview
                  ? "Demo chart. Range controls show illustrative portions of sample data, not timestamped market prices."
                  : "Historical prices from this season. No real money."}
              </p>
            </section>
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
