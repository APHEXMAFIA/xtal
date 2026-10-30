"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WireSnapshot } from "@/lib/wire";
import {
  observePortfolio,
  clearStoredPortfolioHistory,
  visiblePortfolioSeries,
  portfolioHistoryKey,
  readPortfolioSeries,
  type PortfolioSeries,
} from "@/lib/portfolio-observations";
export function usePortfolioHistory(
  snapshot: WireSnapshot | null,
  namespace: "account" | "review" = "account",
) {
  const current = useRef<PortfolioSeries>({ scope: "", points: [] }),
    [series, setSeries] = useState(current.current),
    [warning, setWarning] = useState("");
  useEffect(() => {
    if (!snapshot) return;
    const scope = JSON.stringify([
      snapshot.player.username,
      snapshot.season?.id ?? null,
    ]);
    let previous = current.current;
    try {
      if (previous.scope !== scope)
        previous = readPortfolioSeries(
          localStorage.getItem(portfolioHistoryKey(scope, namespace)),
          scope,
        );
    } catch {
      setWarning(
        "History cannot be saved on this device. It will last for this tab only.",
      );
    }
    const next = observePortfolio(previous, snapshot);
    current.current = next;
    setSeries(next);
    try {
      localStorage.setItem(
        portfolioHistoryKey(scope, namespace),
        JSON.stringify({ v: 1, ...next }),
      );
    } catch {
      setWarning(
        "History cannot be saved on this device. It will last for this tab only.",
      );
    }
  }, [snapshot, namespace]);
  const clear = useCallback(() => {
    if (!snapshot) return;
    const scope = JSON.stringify([snapshot.player.username, snapshot.season?.id ?? null]);
    const next: PortfolioSeries = { scope, points: [] };
    current.current = next;
    setSeries(next);
    try {
      clearStoredPortfolioHistory(localStorage, scope, namespace);
      setWarning("");
    } catch {
      setWarning(
        "Saved history could not be cleared. Check browser storage permissions and try again.",
      );
    }
  }, [snapshot, namespace]);
  return { series: visiblePortfolioSeries(series, snapshot), warning, clear };
}
