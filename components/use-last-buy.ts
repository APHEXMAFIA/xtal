"use client";
import { useEffect, useState } from "react";
import { useLiveMarket } from "./live-session";
import { lastBuy, type LastBuy } from "@/lib/last-buy";
import { liveApi } from "@/lib/wire-api";

/** Your latest buy of a coin you still hold. Asks again after each of your trades. */
export function useLastBuy(tickerId: string, enabled: boolean): LastBuy | null {
  const { data } = useLiveMarket()!;
  const wanted = enabled && data.snapshot.holdings.some((h) => h.ticker_id === tickerId && BigInt(h.coins) > 0n);
  const receipt = data.snapshot.player.last_receipt_id;
  const [found, setFound] = useState<{ tickerId: string; buy: LastBuy | null } | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    liveApi.trades(undefined, controller.signal)
      .then((trades) => setFound({ tickerId, buy: lastBuy(trades, tickerId) }))
      .catch(() => {}); // The chart works without it.
    return () => controller.abort();
  }, [wanted, tickerId, receipt]);
  return wanted && found?.tickerId === tickerId ? found.buy : null;
}
