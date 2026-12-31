"use client";
import { useCallback, useEffect, useState } from "react";
import { useLiveMarket } from "./live-session";
import { cash, displayCoins, toAtoms } from "@/lib/live-display";
import { formatAmount, formatRoundedAmount } from "@/lib/format";
import { atomsToInput } from "@/lib/trade-ui";
import type { MarketTicker } from "@/lib/market";

export type LimitOrderRow = {
  id: string;
  ticker_id: string;
  symbol: string;
  kind: "limit_buy" | "take_profit" | "stop_loss";
  target_price_e8: string;
  amount: string;
  status: "open" | "filled" | "cancelled" | "failed";
  receipt_id: string | null;
  error_code: string | null;
  created_at: string;
  triggered_at: string | null;
};

const KIND_LABELS: Record<LimitOrderRow["kind"], string> = {
  limit_buy: "Limit Buy",
  take_profit: "Take-Profit",
  stop_loss: "Stop-Loss",
};

export function LimitOrdersPanel({ ticker }: { ticker: MarketTicker }) {
  const session = useLiveMarket()!;
  const heldCoins =
    session.data.snapshot.holdings.find((h) => h.ticker_id === ticker.id)?.coins ?? "0";
  const [kind, setKind] = useState<LimitOrderRow["kind"]>("take_profit");
  const [targetPrice, setTargetPrice] = useState("");
  const [amount, setAmount] = useState("");
  const [orders, setOrders] = useState<LimitOrderRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/xtal/limit-orders?ticker=${encodeURIComponent(ticker.id)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { ok?: boolean; orders?: LimitOrderRow[] };
      if (data.ok && Array.isArray(data.orders)) setOrders(data.orders);
    } catch {
      // ignore transient poll failure
    }
  }, [ticker.id]);

  useEffect(() => {
    void load();
  }, [load, session.data.snapshot.version]);

  async function place(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const priceCents = toAtoms(targetPrice, 2);
    if (!priceCents || BigInt(priceCents) <= 0n) {
      setError("Enter a target price in XT (e.g. 25.50).");
      return;
    }
    const priceE8 = (BigInt(priceCents) * 10000n).toString();
    const scale = kind === "limit_buy" ? 2 : 6;
    const rawAmt = toAtoms(amount, scale);
    if (!rawAmt || BigInt(rawAmt) <= 0n) {
      setError(kind === "limit_buy" ? "Enter XT amount to buy." : `Enter ${ticker.symbol} amount to sell.`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/xtal/limit-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ticker_id: ticker.id,
          kind,
          target_price_e8: priceE8,
          amount: rawAmt,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; code?: string };
      if (!res.ok || !data.ok) {
        setError(
          data.code === "TOO_MANY_ORDERS"
            ? "Max 10 open auto-orders. Cancel one first."
            : "Could not place auto-order.",
        );
        return;
      }
      setTargetPrice("");
      setAmount("");
      await load();
    } catch {
      setError("Network error.");
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    setBusy(true);
    try {
      await fetch(`/api/xtal/limit-orders?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      await load();
    } finally {
      setBusy(false);
    }
  }

  const openOrders = orders.filter((o) => o.status === "open");

  return (
    <section className="limit-orders-box" aria-label="Auto-trade lines">
      <button
        type="button"
        className="limit-orders-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span>
          Auto-orders{openOrders.length > 0 ? ` (${openOrders.length} active)` : ""}
        </span>
        <span aria-hidden="true">{open ? "−" : "+"}</span>
      </button>

      {open && (
        <div className="limit-orders-body">
          <form onSubmit={(e) => void place(e)} noValidate>
            <div className="limit-kind-row" role="group" aria-label="Order type">
              {(["limit_buy", "take_profit", "stop_loss"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={kind === k ? `selected ${k}` : k}
                  aria-pressed={kind === k}
                  onClick={() => {
                    setKind(k);
                    setError("");
                    if (k !== "limit_buy" && BigInt(heldCoins) > 0n && !amount) {
                      setAmount(atomsToInput(heldCoins, 6));
                    }
                  }}
                >
                  {KIND_LABELS[k]}
                </button>
              ))}
            </div>
            <div className="limit-fields">
              <label>
                <span>Trigger price (XT)</span>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={targetPrice}
                  disabled={busy || session.remembered}
                  onChange={(e) => setTargetPrice(e.target.value)}
                />
              </label>
              <label>
                <span>{kind === "limit_buy" ? "Buy XT" : `Sell ${ticker.symbol}`}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  value={amount}
                  disabled={busy || session.remembered}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
            </div>
            {error && (
              <p className="field-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="button secondary-button limit-submit" disabled={busy || session.remembered}>
              {busy ? "Saving…" : `Set ${KIND_LABELS[kind]} line`}
            </button>
          </form>

          {orders.length > 0 && (
            <ul className="limit-list">
              {orders.slice(0, 6).map((o) => (
                <li key={o.id} className={`limit-item limit-${o.kind} limit-status-${o.status}`}>
                  <div>
                    <strong>
                      {KIND_LABELS[o.kind]} @ {formatRoundedAmount({ atoms: o.target_price_e8, scale: 4, unit: "XT" })} XT
                    </strong>
                    <span>
                      {o.kind === "limit_buy"
                        ? `${formatAmount(cash(o.amount))} XT`
                        : `${displayCoins(o.amount)} ${o.symbol}`}{" "}
                      · {o.status === "filled" ? `filled #${o.receipt_id ?? ""}` : o.status === "failed" ? o.error_code ?? "failed" : o.status}
                    </span>
                  </div>
                  {o.status === "open" && (
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy || session.remembered}
                      onClick={() => void cancel(o.id)}
                    >
                      Cancel
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
