"use client";
import { PlayerSummaryDialog } from "./player-summary";
import { liveFriendsSource } from "@/lib/social-live";
import type { PlayerSummary } from "@/lib/social";
import { validateCashRanking, type CashStanding } from "@/lib/cash-leaderboard";
import Link from "next/link";
import { useEffect, useState } from "react";
import { PortfolioChart } from "./portfolio-chart";
import { Trend } from "./ticker-card";
import { liveTicker } from "@/lib/live-display";
import { useLiveMarket } from "./live-session";
import { liveApi, handleSession } from "@/lib/wire-api";
import { cash, displayCoins } from "@/lib/live-display";
import { formatAmount } from "@/lib/format";
import { formatReturn, formatRank } from "@/lib/profile";
import { seasonLabel, type WireStanding, type WireTrade } from "@/lib/wire";
import { recentTrades, nextTradeExpiry } from "@/lib/recent-trades";
import { ComebackCard } from "./comeback-card";
import { WalletInsights } from "./wallet-insights";
export function LivePortfolio({
  onTrade,
}: {
  onTrade?: (
    tickerId: string,
    side: "buy" | "sell",
    trigger: HTMLButtonElement,
  ) => void;
} = {}) {
  const { data, valuationEstimated } = useLiveMarket()!;
  const { player, holdings, tickers } = data.snapshot;
  return (
    <>
      {player.in_season && <ComebackCard />}
      {player.in_season ? (
        <section className="portfolio-summary" aria-label="Portfolio summary">
          {[
            [
              valuationEstimated
                ? "Estimated portfolio value"
                : "Portfolio value",
              player.net_worth === null
                ? "Unavailable"
                : `${formatAmount(cash(player.net_worth))} XT`,
            ],
            [
              "Available cash",
              player.cash === null
                ? "Unavailable"
                : `${formatAmount(cash(player.cash))} XT`,
            ],
            [
              valuationEstimated
                ? "Season return (last snapshot)"
                : "Season return",
              formatReturn(player.pct_return_bps),
            ],
            [
              valuationEstimated
                ? "Your ranking (last snapshot)"
                : "Your ranking",
              formatRank(player.rank),
            ],
          ].map(([label, value]) => (
            <div key={label}>
              <h2>{label}</h2>
              <span className="summary-value">{value}</span>
            </div>
          ))}
        </section>
      ) : (
        <section className="empty-state">
          <h2>Not in this season</h2>
          <p>No season wallet is available.</p>
        </section>
      )}
      {player.in_season && <WalletInsights />}
      {player.in_season && <PortfolioChart />}
      {holdings.length ? (
        <div className="table-scroll">
          <table className="live-table">
            <caption>Your holdings</caption>
            <thead>
              <tr>
                <th>Ticker</th>
                <th>Coins</th>
                <th>
                  {valuationEstimated
                    ? "Estimated sell value after fees"
                    : "Sell value after fees"}
                </th>
                {onTrade && (
                  <th>
                    <span className="sr-only">Trade</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {holdings.map((h) => {
                const symbol =
                  tickers.find((t) => t.id === h.ticker_id)?.symbol ||
                  `Ticker ${h.ticker_id}`;
                return (
                  <tr key={h.ticker_id}>
                    <th scope="row">{symbol}</th>
                    <td>{displayCoins(h.coins)}</td>
                    <td>{formatAmount(cash(h.liquidation_value))} XT</td>
                    {onTrade && (
                      <td>
                        <div className="holding-actions">
                          <button
                            type="button"
                            className="holding-buy"
                            aria-label={`Buy ${symbol}`}
                            onClick={(e) =>
                              onTrade(h.ticker_id, "buy", e.currentTarget)
                            }
                          >
                            Buy
                          </button>
                          <button
                            type="button"
                            className="holding-sell"
                            aria-label={`Sell ${symbol}`}
                            disabled={BigInt(h.coins) === 0n}
                            onClick={(e) =>
                              onTrade(h.ticker_id, "sell", e.currentTarget)
                            }
                          >
                            Sell
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        player.in_season && (
          <section className="empty-state">
            <h2>No holdings yet</h2>
            <p>Open a ticker in Market to buy coins.</p>
          </section>
        )
      )}
      {holdings.length > 0 && (
        <section
          className="holdings-charts"
          aria-label="Holdings price history"
        >
          {holdings.map((holding) => {
            const raw = tickers.find((t) => t.id === holding.ticker_id);
            return raw ? (
              <section className="holding-chart" key={raw.id}>
                <h2>{raw.symbol} · past hour</h2>
                <Trend
                  ticker={liveTicker(raw, data.snapshot.season?.status)}
                  large
                  range={60}
                />
              </section>
            ) : null;
          })}
        </section>
      )}
      <p className="context-note">
        Portfolio value is cash plus the full-position sell values after fees,
        {valuationEstimated
          ? "estimated on this device from the latest pools."
          : "supplied by XTAL."}
      </p>
    </>
  );
}
function OnlineDot({ on }: { on: boolean }) {
  return on ? <span className="online-dot" role="img" aria-label="Online now" title="Online now" /> : null;
}

export function LiveHistory({ kind }: { kind: "trades" | "leaderboard" }) {
  const { data, reviewOnly, cashLeaderboard } = useLiveMarket()!;
  const current = data.snapshot.season?.id || "";
  const [sort, setSort] = useState<"return" | "trades" | "cash">("return");
  const [selected, setSelected] = useState(current),
    [result, setResult] = useState<{
      key: string;
      rows: (WireStanding | WireTrade | CashStanding)[];
    } | null>(null),
    [error, setError] = useState(""),
    [retry, setRetry] = useState(0);
  const chosen = data.seasons.some((s) => s.id === selected)
    ? selected
    : current;
  const [publicProfile, setPublicProfile] = useState<{
    player: PlayerSummary;
    trigger: HTMLButtonElement;
  } | null>(null);
  const cashAvailable = !!reviewOnly || !!cashLeaderboard;
  const cashForSeason = chosen === current || !!cashLeaderboard?.history;
  const requestKey = `${kind}:${chosen}:${sort}`;
  const rawRows = result?.key === requestKey ? result.rows : null;
  // Green dot: who is online now (current season only), refreshed every 30 s while the page is visible.
  const [online, setOnline] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (kind !== "leaderboard") return;
    if (reviewOnly) {
      setOnline(new Set(["sample_player", "orbit_player"]));
      return;
    }
    if (!chosen || chosen !== current) {
      setOnline(new Set());
      return;
    }
    let stopped = false;
    let controller: AbortController | undefined;
    const load = () => {
      if (stopped || document.hidden) return;
      controller?.abort();
      controller = new AbortController();
      liveApi.online(controller.signal).then(
        (names) => { if (!stopped) setOnline(names); },
        () => {},
      );
    };
    load();
    const timer = window.setInterval(load, 30000);
    const visible = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", visible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", visible);
    };
  }, [kind, chosen, current, reviewOnly]);
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (kind !== "trades") return;
    const update = () => setNow(Date.now());
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [kind]);
  useEffect(() => {
    if (kind !== "trades" || !rawRows || now === null) return;
    const expiry = nextTradeExpiry(rawRows as WireTrade[], now);
    if (expiry === null) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, expiry - Date.now()) + 1,
    );
    return () => window.clearTimeout(timer);
  }, [kind, rawRows, now]);
  const rows =
    kind === "trades" && rawRows && now !== null
      ? recentTrades(rawRows as WireTrade[], now)
      : kind === "trades" && now === null
        ? null
        : rawRows;
  useEffect(() => {
    if (reviewOnly) {
      if (kind === "leaderboard" && sort === "cash") {
        // Explicit fictional review transport, not a live ranking calculation.
        const mock = [
          {
            username: "sample_player",
            cashAtoms: data.snapshot.player.cash ?? "0",
            isYou: true,
          },
          { username: "orbit_player", cashAtoms: "8000", isYou: false },
          { username: "pixel_player", cashAtoms: "500", isYou: false },
        ]
          .sort((a, b) => (BigInt(a.cashAtoms) > BigInt(b.cashAtoms) ? -1 : 1))
          .map((row, i) => ({ ...row, rank: String(i + 1) }));
        setResult({ key: requestKey, rows: mock });
        setError("");
        return;
      }
      setResult({
        key: requestKey,
        rows:
          kind === "leaderboard"
            ? [
                {
                  rank: "1",
                  username: "sample_player",
                  pct_return_bps: data.snapshot.player.pct_return_bps ?? "0",
                  trades: "4",
                  is_you: true,
                },
                {
                  rank: "2",
                  username: "orbit_player",
                  pct_return_bps: "-50",
                  trades: "3",
                  is_you: false,
                },
                {
                  rank: "3",
                  username: "pixel_player",
                  pct_return_bps: "-100",
                  trades: "2",
                  is_you: false,
                },
              ]
            : [],
      });
      setError("");
      return;
    }
    const controller = new AbortController();
    setError("");
    const read =
      sort === "cash" && kind === "leaderboard"
        ? cashLeaderboard && cashForSeason
          ? cashLeaderboard
              .read(chosen, controller.signal)
              .then(validateCashRanking)
          : Promise.reject(new Error("Cash ranking unavailable"))
        : kind === "trades"
          ? liveApi.trades(chosen || undefined, controller.signal)
          : chosen
            ? liveApi.leaderboard(
                chosen,
                controller.signal,
                sort === "trades" ? "trades" : "return",
              )
            : Promise.resolve([]);
    read.then(
      (result) => {
        if (!controller.signal.aborted)
          setResult({ key: requestKey, rows: result });
      },
      (e) => {
        if (!controller.signal.aborted && !handleSession(e))
          setError("Results unavailable. Try again.");
      },
    );
    return () => controller.abort();
  }, [
    chosen,
    kind,
    retry,
    sort,
    requestKey,
    kind === "trades" ? data.snapshot.player.last_receipt_id : data.leaderboard,
    reviewOnly,
    cashLeaderboard,
    cashForSeason,
  ]);
  return (
    <>
      {kind === "trades" && (
        <p className="secondary">
          Showing trades from the past 24 hours. Older trade records are
          retained for account history.
        </p>
      )}
      <div className="history-control">
        <label htmlFor={`${kind}-season`}>Season</label>
        <select
          id={`${kind}-season`}
          value={chosen}
          disabled={!data.seasons.length}
          onChange={(e) => {
            setSelected(e.target.value);
            if (
              e.target.value !== current &&
              sort === "cash" &&
              !cashLeaderboard?.history
            )
              setSort("return");
          }}
        >
          {!data.seasons.length && <option value="">No seasons yet</option>}
          {data.seasons.map((s) => (
            <option key={s.id} value={s.id}>
              {seasonLabel(s)}
              {s.id === current ? " (current)" : ""}
            </option>
          ))}
        </select>
        {kind === "leaderboard" && (
          <>
            <label htmlFor="leaderboard-sort">Rank by</label>
            <select
              id="leaderboard-sort"
              value={sort}
              onChange={(e) =>
                setSort(e.target.value as "return" | "trades" | "cash")
              }
            >
              <option value="return">Season return</option>
              <option value="trades">Number of trades</option>
              <option value="cash" disabled={!cashAvailable || !cashForSeason}>
                Available cash{!cashAvailable ? " (not available yet)" : ""}
              </option>
            </select>
          </>
        )}
      </div>
      {kind === "leaderboard" && !cashAvailable && (
        <p className="secondary ranking-availability">
          Available-cash rankings aren’t available yet.
        </p>
      )}
      {kind === "leaderboard" && cashAvailable && !cashForSeason && (
        <p className="secondary ranking-availability">
          Cash rankings are available for the current season.
        </p>
      )}
      {error ? (
        <section className="empty-state">
          <h2>Results unavailable</h2>
          <p role="alert">{error}</p>
          <button className="button" onClick={() => setRetry((v) => v + 1)}>
            Retry
          </button>
        </section>
      ) : rows === null ? (
        <p role="status">
          Loading {kind === "trades" ? "trades" : "rankings"}…
        </p>
      ) : !rows.length ? (
        <section className="empty-state">
          <h2>
            {kind === "trades"
              ? "No trades in the past 24 hours"
              : "No rankings yet"}
          </h2>
        </section>
      ) : (
        <div className="table-scroll">
          <table
            className={`live-table ${kind === "leaderboard" ? "rankings-table" : ""}`}
          >
            <caption>
              {kind === "trades"
                ? "Your trades from the past 24 hours, newest first"
                : "Season rankings"}
            </caption>
            {kind === "leaderboard" ? (
              <>
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Player</th>
                    {sort === "cash" ? (
                      <th>Available cash</th>
                    ) : (
                      <>
                        <th>Return</th>
                        <th>Trades</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {sort === "cash"
                    ? (rows as CashStanding[]).map((r) => (
                        <tr key={r.username}>
                          <td>{formatRank(r.rank)}</td>
                          <th scope="row">
                            <OnlineDot on={r.isYou || online.has(r.username)} />
                            {r.username}
                            {r.isYou ? " (you)" : ""}
                          </th>
                          <td>{formatAmount(cash(r.cashAtoms))} XT</td>
                        </tr>
                      ))
                    : (rows as WireStanding[]).map((r) => (
                        <tr key={r.username}>
                          <td>{formatRank(r.rank)}</td>
                          <th scope="row">
                            <OnlineDot on={r.is_you || online.has(r.username)} />
                            {r.is_you ? (
                              <Link
                                className="player-name-button"
                                href={
                                  reviewOnly ? "/profile?preview=1" : "/profile"
                                }
                              >
                                {r.username} (you)
                              </Link>
                            ) : chosen === current && sort === "return" ? (
                              <button
                                type="button"
                                className="player-name-button"
                                aria-label={`Open ${r.username} profile`}
                                onClick={(e) =>
                                  setPublicProfile({
                                    player: {
                                      username: r.username,
                                      rank: r.rank,
                                      returnBps: r.pct_return_bps,
                                    },
                                    trigger: e.currentTarget,
                                  })
                                }
                              >
                                {r.username}
                              </button>
                            ) : (
                              r.username
                            )}
                          </th>
                          <td>{formatReturn(r.pct_return_bps)}</td>
                          <td>
                            {r.trades === undefined
                              ? "—"
                              : BigInt(r.trades).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                </tbody>
              </>
            ) : (
              <>
                <thead>
                  <tr>
                    <th>Receipt</th>
                    <th>Ticker</th>
                    <th>Side</th>
                    <th>Coins</th>
                    <th>Cash</th>
                    <th>Fee</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {(rows as WireTrade[]).map((t) => (
                    <tr key={t.receipt_id}>
                      <th scope="row">#{t.receipt_id}</th>
                      <td>
                        {data.snapshot.tickers.find((x) => x.id === t.ticker_id)
                          ?.symbol || `Ticker ${t.ticker_id}`}
                      </td>
                      <td>{t.side === "buy" ? "Buy" : "Sell"}</td>
                      <td>{displayCoins(t.coins)}</td>
                      <td>
                        {t.side === "buy" ? "−" : "+"}
                        {formatAmount(
                          cash(t.side === "buy" ? t.gross_cash : t.net_cash),
                        )}{" "}
                        XT
                      </td>
                      <td>{formatAmount(cash(t.fee))} XT</td>
                      <td>
                        <time dateTime={t.executed_at}>
                          {new Date(t.executed_at).toLocaleString()}
                        </time>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </>
            )}
          </table>
        </div>
      )}
      {publicProfile && (
        <PlayerSummaryDialog
          player={publicProfile.player}
          trigger={publicProfile.trigger}
          preview={!!reviewOnly}
          social={reviewOnly ? undefined : liveFriendsSource}
          onClose={() => setPublicProfile(null)}
        />
      )}
    </>
  );
}
