"use client";
import { useEffect, useState } from "react";
import { browserPendingTrades, type PendingTrade } from "@/lib/pending-trade";
import { messages } from "@/lib/wire-api";

export function usePendingTrade(account: string | undefined) {
  const [state, setState] = useState<{ account?: string; ready: boolean; record: PendingTrade | null; error: string }>({ ready: false, record: null, error: "" });
  useEffect(() => {
    if (!account) return;
    const read = () => {
      try { setState({ account, ready: true, record: browserPendingTrades(account).read(), error: "" }); }
      catch { setState({ account, ready: true, record: null, error: messages.ORDER_STORAGE_UNAVAILABLE }); }
    };
    read();
    window.addEventListener("storage", read);
    window.addEventListener("xtal:pending-trade", read);
    window.addEventListener("pageshow", read);
    return () => {
      window.removeEventListener("storage", read);
      window.removeEventListener("xtal:pending-trade", read);
      window.removeEventListener("pageshow", read);
    };
  }, [account]);
  return state.account === account ? state : { ready: false, record: null, error: "" };
}
