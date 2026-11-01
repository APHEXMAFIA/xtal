"use client";
import { useLiveMarket } from "./live-session";
import type { MarketTicker } from "@/lib/market";
import { direction } from "@/lib/market";
import { chartKey } from "@/lib/market-state";
import { marketRangeView, windowLabel } from "@/lib/window-change";
import { percentText } from "@/lib/live-display";

export function useTickerRange(ticker: MarketTicker, range: number) {
  const live = useLiveMarket();
  const key = chartKey(ticker.id, range);
  const view = marketRangeView(live?.charts?.[key], range,
    Date.parse(live?.data.snapshot.server_time ?? ""), ticker.price?.atoms,
    !!live?.historyErrors[key] || !!live?.error);
  const change = live ? view.bps === null ? null : percentText(view.bps) : ticker.seasonChange;
  return { ...view, change, period: live ? windowLabel(range) : "sample season", move: direction(change) };
}
