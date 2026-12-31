"use client";
import { useRef } from "react";
import { useLiveMarket } from "./live-session";
import type { MarketTicker } from "@/lib/market";
import { direction } from "@/lib/market";
import { chartKey } from "@/lib/market-state";
import { holdWhileUpdating, marketRangeView, windowLabel, type RangeView } from "@/lib/window-change";
import { percentText } from "@/lib/live-display";

export function useTickerRange(ticker: MarketTicker, range: number) {
  const live = useLiveMarket();
  const key = chartKey(ticker.id, range);
  const now = Date.parse(live?.data.snapshot.server_time ?? "");
  const latest = marketRangeView(live?.charts?.[key], range, now, ticker.price?.atoms,
    !!live?.historyErrors[key] || !!live?.error);
  const held = useRef<{ key: string; view: RangeView; at: number } | null>(null);
  if (latest.status === "ready") held.current = { key, view: latest, at: now };
  const view = holdWhileUpdating(latest, held.current, key, now);
  const change = live ? view.bps === null ? null : percentText(view.bps) : ticker.seasonChange;
  return { ...view, change, period: live ? windowLabel(range) : "sample season", move: direction(change) };
}
