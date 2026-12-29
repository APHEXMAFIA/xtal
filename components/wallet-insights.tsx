"use client";
import { useEffect, useMemo, useState } from "react";
import { useLiveMarket } from "./live-session";
import { liveApi, handleSession } from "@/lib/wire-api";
import { cash } from "@/lib/live-display";
import { formatAmount } from "@/lib/format";
import type { WireTrade } from "@/lib/wire";
import {
  computeAllocation,
  computeTradeInsights,
  formatBpsPercent,
  formatSignedCash,
} from "@/lib/wallet-insights";

const SLICE_COLORS = [
  "var(--accent)",
  "var(--green)",
  "#2563eb",
  "#d97706",
  "#7c3aed",
  "#db2777",
  "#0891b2",
  "#65a30d",
];

const fmtCash = (atoms: string) => formatAmount(cash(atoms));
const pnlClass = (atoms: string) => {
  const v = BigInt(atoms);
  return v > 0n ? "positive" : v < 0n ? "negative" : "";
};

function formatHoldDuration(minutes: number | null): string {
  if (minutes === null) return "—";
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function WalletInsights() {
  const session = useLiveMarket()!;
  const seasonId = session.data.snapshot.season?.id;
  const receiptKey = session.data.snapshot.player.last_receipt_id ?? "none";
  const [trades, setTrades] = useState<WireTrade[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!seasonId) return;
    let active = true;
    const controller = new AbortController();
    liveApi
      .trades(seasonId, controller.signal)
      .then((res) => {
        if (!active) return;
        setTrades(res);
        setLoaded(true);
      })
      .catch((e) => {
        if (controller.signal.aborted || !active) return;
        handleSession(e);
        setLoaded(true);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [seasonId, receiptKey]);

  const allocation = useMemo(
    () => computeAllocation(session.data.snapshot),
    [session.data.snapshot],
  );
  const insights = useMemo(
    () =>
      computeTradeInsights(
        trades,
        session.data.snapshot.holdings,
        session.data.snapshot.tickers,
        allocation.netWorth,
      ),
    [trades, session.data.snapshot.holdings, session.data.snapshot.tickers, allocation.netWorth],
  );

  if (!session.data.snapshot.player.in_season) return null;

  return (
    <section className="wallet-insights" aria-label="XTAL Wallet insights">
      <div className="wallet-allocation-card">
        <div className="wallet-card-head">
          <h2>Wallet allocation</h2>
          <span>
            {(allocation.investedPctBps / 100).toFixed(1)}% invested ·{" "}
            {(allocation.cashPctBps / 100).toFixed(1)}% cash
          </span>
        </div>
        <div className="wallet-bar" role="img" aria-label="Portfolio allocation bar">
          {allocation.slices.map((s, i) => (
            <span
              key={s.id}
              title={`${s.label}: ${(s.pctBps / 100).toFixed(1)}% (${fmtCash(s.cash)} XT)`}
              style={{
                width: `${Math.max(s.pctBps / 100, BigInt(s.cash) > 0n ? 1.5 : 0)}%`,
                background: s.isCash
                  ? "var(--strong-line)"
                  : SLICE_COLORS[i % SLICE_COLORS.length],
              }}
            />
          ))}
        </div>
        <ul className="wallet-legend">
          {allocation.slices.slice(0, 8).map((s, i) => (
            <li key={s.id}>
              <span
                className="wallet-swatch"
                style={{
                  background: s.isCash
                    ? "var(--strong-line)"
                    : SLICE_COLORS[i % SLICE_COLORS.length],
                }}
                aria-hidden="true"
              />
              <strong>{s.label}</strong>
              <span>{(s.pctBps / 100).toFixed(1)}%</span>
            </li>
          ))}
        </ul>
        {allocation.heavyBagWarning && allocation.topCoin && (
          <p className="wallet-exposure" role="status">
            Heavy concentration: {(allocation.topCoin.pctBps / 100).toFixed(0)}% of your wallet is in{" "}
            <strong>{allocation.topCoin.label}</strong>.
          </p>
        )}
      </div>

      <div className="wallet-stats-grid" aria-label="Trading performance stats">
        <div className="wallet-stat">
          <span className="wallet-stat-label">Realized P&amp;L</span>
          <strong className={loaded ? pnlClass(insights.realizedPnlCash) : ""}>
            {loaded ? formatSignedCash(insights.realizedPnlCash, fmtCash) : "—"}
          </strong>
        </div>
        <div className="wallet-stat">
          <span className="wallet-stat-label">Unrealized P&amp;L</span>
          <strong className={loaded ? pnlClass(insights.unrealizedPnlCash) : ""}>
            {loaded ? formatSignedCash(insights.unrealizedPnlCash, fmtCash) : "—"}
          </strong>
        </div>
        <div className="wallet-stat">
          <span className="wallet-stat-label">Fees paid</span>
          <strong>{loaded ? `${fmtCash(insights.totalFeesCash)} XT` : "—"}</strong>
        </div>
        <div className="wallet-stat">
          <span className="wallet-stat-label">Volume traded</span>
          <strong>{loaded ? `${fmtCash(insights.totalVolumeCash)} XT` : "—"}</strong>
        </div>
        <div className="wallet-stat">
          <span className="wallet-stat-label">Win rate</span>
          <strong>
            {loaded && insights.winRateBps !== null
              ? `${(insights.winRateBps / 100).toFixed(0)}% (${insights.winCount}W / ${insights.lossCount}L)`
              : "—"}
          </strong>
        </div>
        <div className="wallet-stat">
          <span className="wallet-stat-label">Holding style</span>
          <strong>
            {loaded && insights.handsLabel
              ? `${insights.handsLabel} (${formatHoldDuration(insights.avgHoldMinutes)})`
              : "—"}
          </strong>
        </div>
      </div>

      {loaded && (insights.bestTrade || insights.worstTrade || insights.mostTraded) && (
        <div className="wallet-highlights">
          {insights.bestTrade && (
            <div className="wallet-highlight">
              <span>Best trade</span>
              <strong className={pnlClass(insights.bestTrade.pnlCash)}>
                {insights.bestTrade.symbol} · {formatSignedCash(insights.bestTrade.pnlCash, fmtCash)}{" "}
                <small>({formatBpsPercent(insights.bestTrade.pctBps)})</small>
              </strong>
            </div>
          )}
          {insights.worstTrade && (
            <div className="wallet-highlight">
              <span>Worst trade</span>
              <strong className={pnlClass(insights.worstTrade.pnlCash)}>
                {insights.worstTrade.symbol} · {formatSignedCash(insights.worstTrade.pnlCash, fmtCash)}{" "}
                <small>({formatBpsPercent(insights.worstTrade.pctBps)})</small>
              </strong>
            </div>
          )}
          {insights.mostTraded && (
            <div className="wallet-highlight">
              <span>Most traded</span>
              <strong>
                {insights.mostTraded.symbol}{" "}
                <small>
                  ({insights.mostTraded.count} {insights.mostTraded.count === 1 ? "fill" : "fills"})
                </small>
              </strong>
            </div>
          )}
          <div className="wallet-highlight">
            <span>Total fills</span>
            <strong>
              {insights.buyCount + insights.sellCount}{" "}
              <small>
                ({insights.buyCount} buy · {insights.sellCount} sell)
              </small>
            </strong>
          </div>
        </div>
      )}
    </section>
  );
}
