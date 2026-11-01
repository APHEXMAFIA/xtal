"use client";
// Development-only, explicitly requested through ?preview=1&review=1. Never authenticates or submits orders.
import type { Page } from "@/lib/navigation";
import { useState } from "react";
import { Live } from "./live-session";
import { InspectTicker } from "./inspect-ticker";
import type { ChartRange } from "@/lib/chart";
import { TradingApp } from "./trading-app";
import { PreferencesProvider } from "./preferences-provider";
import { usePortfolioHistory } from "./use-portfolio-history";
import { liveTicker } from "@/lib/live-display";
import type { SnapshotResponse, WireTick } from "@/lib/wire";
import type { WireChartPoint } from "@/lib/wire";
import { liquidationValue } from "@/lib/economy";
const watchSample=()=>()=>{};
export function MarketReview({
  inspectId,
  startAt,
  initialPage,
  range = 60,
}: {
  inspectId?: string;
  startAt: number;
  initialPage?: Page;
  range?: ChartRange;
}) {
  const [start] = useState(startAt),
    [step, setStep] = useState(0),
    [busy, setBusy] = useState(false);
  const [sampleCatchup,setSampleCatchup]=useState(false);
  const now = start + step * 60000;
  const snapshot: SnapshotResponse = {
    snapshot: {
      server_time: new Date(now).toISOString(),
      version: String(60 + step),
      season: {
        id: "1",
        starts_at: new Date(start - 3600000).toISOString(),
        ends_at: new Date(start + 86400000).toISOString(),
        status: "open",
      },
      rules: {
        fee_bps: "100",
        min_trade_cash: "100",
        max_trade_pct_bps: "500",
      },
      player: {
        username: "sample_player",
        display_name: "",
        in_season: true,
        cash: ["3250", "3282", "3222"][step % 3],
        start_cash: "5000",
        net_worth: ["5148", "5180", "5120"][step % 3],
        pct_return_bps: ["20", "84", "-36"][step % 3],
        rank: "1",
        last_receipt_id: null,
      },
      tickers: [
        {
          id: "1",
          symbol: "MOON",
          name: "Sample Moon",
          pool_cash: "27500",
          pool_coins: "11282051",
          seed_cash: "27500",
          seed_coins: "100000000",
          price_e8: "243750",
          max_trade_cash: "1375",
          change_bps: "250",
        },
        {
          id: "2",
          symbol: "GOOB",
          name: "Sample Goob",
          pool_cash: "27500",
          pool_coins: "221167765",
          seed_cash: "27500",
          seed_coins: "100000000",
          price_e8: "12434",
          max_trade_cash: "1375",
          change_bps: "-53",
        },
      ],
      holdings: [
        { ticker_id: "1", coins: "780000", liquidation_value: "1898" },
      ],
    },
    leaderboard: [],
    seasons: [{id:"1",starts_at:new Date(start-3600000).toISOString(),ends_at:new Date(start+86400000).toISOString(),status:"open"}],
  };
  // Keep the development portfolio and trade preview on the same pool units.
  for (const h of snapshot.snapshot.holdings) {
    const t = snapshot.snapshot.tickers.find(t => t.id === h.ticker_id)!;
    h.liquidation_value = liquidationValue(BigInt(t.pool_cash), BigInt(t.pool_coins), BigInt(h.coins), 100n).toString();
  }
  snapshot.snapshot.player.net_worth = (BigInt(snapshot.snapshot.player.cash!) + snapshot.snapshot.holdings.reduce((sum,h)=>sum+BigInt(h.liquidation_value),0n)).toString();
  const histories: Record<string, WireTick[]> = {};
  for (const id of ["1", "2"])
    histories[id] = Array.from({ length: 61 }, (_, i) => ({
      version: String(i + 1),
      at: new Date(now - (60 - i) * 60000).toISOString(),
      cash: String(
        (id === "1" ? 243750 + (i - 60) * 80 : 12434 + (60 - i) * 40) +
          ((i % 7) - 4) * 230,
      ),
      coins: "100000000",
    }));
  const { series, warning, clear } = usePortfolioHistory(
    snapshot.snapshot,
    "review",
  );
  const charts:Record<string,WireChartPoint[]>={};
  for(const id of ["1","2"])for(const minutes of [10,30,60,1440])charts[`${id}:${minutes}`]=histories[id].filter(t=>Date.parse(t.at)>=now-minutes*60000).map((t,i,all)=>({t:t.at,version:t.version,price_e8:((BigInt(t.cash)*100000000n)/BigInt(t.coins)).toString(),catchup:sampleCatchup && i===all.length-1}));
  return (
    <Live.Provider
      value={{
        data: snapshot,
        error: "",
        reviewOnly: true,
        histories,
        historyErrors: {},
        charts,
        watchChart:watchSample,
        catchupNotice:sampleCatchup?"While everyone was away: MOON +1.80%, GOOB −0.50%":"",
        portfolioHistory: series.points,
        portfolioWarning: warning,
        clearPortfolioHistory: clear,
        refresh: async () => snapshot,
        busy,
        setBusy,
        uncertain: null,
        setUncertain: () => {},
      }}
    >
      <PreferencesProvider scope="demo:market-review">
        <div className="review-banner">
          Development sample account · no live account or orders{" "}
          <button className="text-button" onClick={() => setStep((s) => s + 1)}>
            Next sample balance
          </button>
          <button className="text-button" onClick={()=>{setSampleCatchup(true);setStep(s=>s+1);}}>Sample catch-up</button>
        </div>
        {inspectId ? (
          <InspectTicker
            ticker={
              snapshot.snapshot.tickers.some((t) => t.id === inspectId)
                ? liveTicker(
                    snapshot.snapshot.tickers.find((t) => t.id === inspectId)!,
                    "open",
                  )
                : null
            }
            preview
            initialRange={range}
            accountUsername="sample_player"
          />
        ) : (
          <TradingApp
            initialPage={initialPage}
            tickers={snapshot.snapshot.tickers.map((t) =>
              liveTicker(t, "open"),
            )}
            popularIds={[]}
            preview
            accountUsername="sample_player"
          />
        )}
      </PreferencesProvider>
    </Live.Provider>
  );
}
