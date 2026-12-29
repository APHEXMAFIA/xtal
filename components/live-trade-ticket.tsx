"use client";
import { useEffect, useRef, useState } from "react";
import { useLiveMarket } from "./live-session";
import { useInterfacePreferences } from "./preferences-provider";
import { cash, displayCoins, toAtoms } from "@/lib/live-display";
import { formatAmount } from "@/lib/format";
import { liveApi, WireError, handleSession, messages } from "@/lib/wire-api";
import type { MarketTicker } from "@/lib/market";
import type { WireQuote, WireExecution } from "@/lib/wire";
import { localQuote, submitPreviewTrade } from "@/lib/trade-preview";
import {
  atomsToInput,
  buyPresetAtoms,
  maxSellAtoms,
  sellInputDisplay,
  sellPresetAtoms,
  tradeLimitMessage,
} from "@/lib/trade-ui";
import { cooldownNote, pausedNote } from "@/lib/pump-guard";
import { browserPendingTrades } from "@/lib/pending-trade";
import { LimitOrdersPanel } from "./limit-orders-panel";
export function LiveTradeTicket({
  ticker,
  initialSide = "buy",
}: {
  ticker: MarketTicker;
  initialSide?: "buy" | "sell";
}) {
  const session = useLiveMarket()!;
  const { preferences } = useInterfacePreferences();
  const heldCoins =
    session.data.snapshot.holdings.find((h) => h.ticker_id === ticker.id)
      ?.coins ?? "0";
  const rawTicker = session.data.snapshot.tickers.find(
    (t) => t.id === ticker.id,
  );
  const [side, setSide] = useState<"buy" | "sell">(initialSide),
    [amounts, setAmounts] = useState(() => ({
      buy: preferences.defaultBuyAmount,
      sell: initialSide === "sell" ? atomsToInput(heldCoins, 6) : "",
    })),
    [quote, setQuote] = useState<WireQuote | null>(null),
    [execution, setExecution] = useState<WireExecution | null>(null),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [reconciliation, setReconciliation] = useState("");
  const [suspended, setSuspended] = useState(false);
  const [amountFocused, setAmountFocused] = useState(false);
  const locked = useRef(false),
    generation = useRef(0),
    request = useRef<AbortController | null>(null),
    mounted = useRef(true);
  const amount = amounts[side],
    atoms = toAtoms(amount, side === "buy" ? 2 : 6),
    { data } = session;
  const sellDisplay =
    side === "sell" && !amountFocused ? sellInputDisplay(amount) : null;
  const now = session.data.snapshot.server_time;
  const paused = pausedNote(ticker.symbol, rawTicker?.paused_until, now);
  const cooldown =
    side === "sell"
      ? cooldownNote(
          ticker.symbol,
          session.data.snapshot.holdings.find((h) => h.ticker_id === ticker.id)
            ?.sellable_at,
          now,
        )
      : null;
  const unavailable =
    session.orderBlocked ||
    !!paused ||
    !!cooldown ||
    session.busy ||
    session.reviewOnly ||
    session.paused ||
    suspended ||
    !!session.error ||
    data.snapshot.season?.status !== "open" ||
    !data.snapshot.player.in_season ||
    !data.snapshot.tickers.some((t) => t.id === ticker.id);
  const estimate =
    quote ??
    (atoms
      ? localQuote(data.snapshot, { tickerId: ticker.id, side, amount: atoms })
      : null);
  const displayQuote = estimate?.ok ? estimate : null;
  const limitIssue = tradeLimitMessage(estimate, side);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
      request.current?.abort();
    };
  }, []);
  // A season/ticker change invalidates the intent. Price movement is bounded by minOut.
  useEffect(() => {
    setQuote(null);
    generation.current++;
    request.current?.abort();
  }, [data.snapshot.season?.id, ticker.id]);
  function edit(nextSide: typeof side, value?: string) {
    generation.current++;
    request.current?.abort();
    setSide(nextSide);
    if (value !== undefined)
      setAmounts((old) => ({ ...old, [nextSide]: value }));
    setQuote(null);
    setExecution(null);
    setError("");
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (locked.current || unavailable || session.uncertain) return;
    // A prior receipt belongs to an earlier attempt, not this one.
    setExecution(null);
    if (!atoms) {
      setError(
        `Enter a positive amount with up to ${side === "buy" ? 2 : 6} decimal places.`,
      );
      return;
    }
    locked.current = true;
    setPending(true);
    setError("");
    const token = ++generation.current;
    const intent = { tickerId: ticker.id, side, amount: atoms };
    try {
      // One press places the order. The estimate on screen sets the price the order is held to.
      const current = quote ?? localQuote(data.snapshot, intent);
      if (!current.ok) {
        setError(
          tradeLimitMessage(current, side) ||
            messages[current.code] ||
            "This amount cannot be traded.",
        );
        if (["TICKER_UNAVAILABLE", "SEASON_CLOSED"].includes(current.code))
          void session.refresh().catch(() => {});
        return;
      }
      if (
        current.ticker_id !== ticker.id ||
        current.side !== side ||
        current.amount !== atoms ||
        current.season_id !== data.snapshot.season?.id
      )
        throw new WireError("UNAVAILABLE");
      session.setBusy(true);
      const baseline = data.snapshot.player.last_receipt_id;
      setQuote(null);
      try {
        const result = await submitPreviewTrade(
          {
            quote: liveApi.quote,
            trade: (i) =>
              browserPendingTrades(data.snapshot.player.username).send(
                data.snapshot.season!.id,
                baseline,
                i,
                liveApi.trade,
              ),
          },
          intent,
          current,
          data.snapshot.season!.id,
        );
        if (result.kind === "moved") {
          if (mounted.current) {
            setQuote(result.quote.ok ? result.quote : null);
            setError("Price moved. Nothing was traded, check the new estimate.");
          }
        } else if (mounted.current) {
          setExecution(result.execution);
          // After selling, a leftover amount larger than what is still held can't be sold again.
          if (
            side === "sell" &&
            BigInt(atoms) > BigInt(result.execution.holding_coins)
          )
            setAmounts((old) => ({ ...old, sell: "" }));
        }
        await session.refresh().catch(() => {});
      } catch (e) {
        if (e instanceof WireError && e.code === "OUTCOME_UNKNOWN") {
          session.setUncertain({ baseline, intent });
          setError(messages.OUTCOME_UNKNOWN);
        } else throw e;
      } finally {
        session.setBusy(false);
      }
    } catch (e) {
      if (handleSession(e)) return;
      if (e instanceof WireError && e.code === "ACCOUNT_SUSPENDED") {
        setSuspended(true);
        setError(messages.ACCOUNT_SUSPENDED);
        setQuote(null);
        return;
      }
      if (mounted.current && token === generation.current) {
        setError(e instanceof Error ? e.message : "Request failed.");
        if (
          e instanceof WireError &&
          [
            "TICKER_UNAVAILABLE",
            "SEASON_CLOSED",
            "SLIPPAGE",
            "SELL_COOLDOWN",
            "TICKER_PAUSED",
            "TRADE_REJECTED",
          ].includes(e.code)
        ) {
          setQuote(null);
          void session.refresh().catch(() => {});
        }
      }
    } finally {
      locked.current = false;
      if (mounted.current) setPending(false);
    }
  }
  async function reconcile() {
    if (locked.current) return;
    locked.current = true;
    setPending(true);
    try {
      const unknown = session.uncertain;
      if (!unknown) return;
      const store = browserPendingTrades(data.snapshot.player.username);
      const record = store.read();
      if (record?.v !== 2) {
        setReconciliation(
          "This older order needs support to verify its outcome. New orders remain blocked.",
        );
        return;
      }
      const result = await store.resolve(liveApi.resolveTrade);
      session.setUncertain(null);
      if (result.status === "executed") {
        if (
          result.execution.ticker_id === ticker.id &&
          result.execution.side === side
        )
          setExecution(result.execution);
        setReconciliation(
          `Order confirmed: receipt #${result.execution.receipt_id}.`,
        );
      } else {
        setReconciliation(
          "The order did not execute. You can make a new trade.",
        );
      }
      await session.refresh().catch(() => {});
    } catch (e) {
      handleSession(e);
      setReconciliation(
        "Receipts could not be checked. Do not retry the order.",
      );
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return (
    <section className="trade-area" aria-labelledby="trade-title">
      <h3 id="trade-title">Trade</h3>
      <div className="side-switch" aria-label="Trade side">
        {(["buy", "sell"] as const).map((s) => (
          <button
            key={s}
            className={`${s} ${side === s ? "selected" : ""}`}
            aria-pressed={side === s}
            disabled={pending || session.busy}
            onClick={() => edit(s)}
          >
            {s === "buy" ? "Buy" : "Sell"}
          </button>
        ))}
      </div>
      <form noValidate onSubmit={submit} aria-busy={pending}>
        <label className="field-label" htmlFor="trade-amount">
          {side === "buy" ? "Cash to spend" : "Coins to sell"}
        </label>
        <div className="amount-field">
          <input
            id="trade-amount"
            value={sellDisplay?.text ?? amount}
            onFocus={() => setAmountFocused(true)}
            onBlur={() => setAmountFocused(false)}
            disabled={pending || session.busy}
            onChange={(e) => {
              if (/^\d*(?:\.\d*)?$/.test(e.target.value))
                edit(side, e.target.value);
              else setError("Use digits and a decimal point only.");
            }}
            inputMode="decimal"
            autoComplete="off"
            maxLength={64}
            placeholder="0"
            aria-describedby="live-amount-help live-trade-error"
          />
          <span>{side === "buy" ? "XT" : ticker.symbol}</span>
        </div>
        <p className="field-help" id="live-amount-help">
          {side === "buy"
            ? `Available cash: ${data.snapshot.player.cash === null ? "unavailable" : formatAmount(cash(data.snapshot.player.cash)) + " XT"}`
            : `Coins held: ${displayCoins(data.snapshot.holdings.find((h) => h.ticker_id === ticker.id)?.coins || "0")}`}
        </p>
        {sellDisplay?.rounded && (
          <p className="field-help">
            Shown rounded. The exact amount is sold.
          </p>
        )}
        <div className="trade-amount-tools">
          {side === "buy" ? (
            <div className="trade-presets" role="group" aria-label="Quick buy amounts">
              {([25, 50, 100] as const).map((pct) => {
                const value = buyPresetAtoms(data.snapshot, ticker.id, pct);
                const disabled = pending || session.busy || BigInt(value) === 0n;
                return (
                  <button
                    key={pct}
                    type="button"
                    disabled={disabled}
                    onClick={() => edit("buy", atomsToInput(value, 2))}
                  >
                    {pct === 100 ? "Max" : `${pct}%`}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="trade-presets" role="group" aria-label="Quick sell amounts">
              {([25, 50, 75, 100] as const).map((pct) => {
                const value = sellPresetAtoms(heldCoins, pct);
                const disabled = pending || session.busy || BigInt(value) === 0n;
                return (
                  <button
                    key={pct}
                    type="button"
                    disabled={disabled}
                    onClick={() => edit("sell", atomsToInput(value, 6))}
                  >
                    {pct === 100 ? "Max" : `${pct}%`}
                  </button>
                );
              })}
            </div>
          )}
          <div className="trade-limits" aria-label="Trade limits">
            <span>Min {formatAmount(cash(data.snapshot.rules.min_trade_cash))} XT</span>
            {rawTicker && (
              <strong>Max {formatAmount(cash(rawTicker.max_trade_cash))} XT</strong>
            )}
          </div>
          {side === "sell" && (
            <div className="trade-shortcuts" aria-label="Sell amount shortcuts">
              <button
                type="button"
                disabled={pending || session.busy || BigInt(heldCoins) === 0n}
                onClick={() => edit("sell", atomsToInput(heldCoins, 6))}
              >
                Use all {ticker.symbol}
              </button>
              <button
                type="button"
                disabled={pending || session.busy || BigInt(heldCoins) === 0n}
                onClick={() =>
                  edit(
                    "sell",
                    atomsToInput(maxSellAtoms(data.snapshot, ticker.id), 6),
                  )
                }
              >
                Use trade limit
              </button>
            </div>
          )}
        </div>
        {(paused || cooldown) && (
          <p className="trade-guard" role="status">
            {paused || cooldown}
          </p>
        )}
        <p className="field-error" id="live-trade-error" role="alert">
          {error || limitIssue}
        </p>
        <dl className="quote">
          <div>
            <dt>Fee amount</dt>
            <dd>
              {displayQuote?.fee
                ? `${formatAmount(cash(displayQuote.fee))} XT`
                : "—"}
            </dd>
          </div>
          <div>
            <dt>
              Estimated {side === "buy" ? "coins received" : "cash received"}
            </dt>
            <dd>
              {displayQuote
                ? side === "buy"
                  ? displayCoins(displayQuote.coins!)
                  : `${formatAmount(cash(displayQuote.net_cash!))} XT`
                : "—"}
            </dd>
          </div>
          <div className={execution ? "quote-confirmed" : undefined}>
            <dt>Confirmed order</dt>
            <dd role="status">
              {execution ? (
                <>
                  {execution.side === "buy"
                    ? `Bought ${displayCoins(execution.coins)} ${ticker.symbol} for ${formatAmount(cash(execution.gross_cash))} XT`
                    : `Sold ${displayCoins(execution.coins)} ${ticker.symbol} for ${formatAmount(cash(execution.net_cash))} XT`}
                  <small>
                    Fee {formatAmount(cash(execution.fee))} XT · receipt #
                    {execution.receipt_id}
                  </small>
                </>
              ) : (
                "None yet"
              )}
            </dd>
          </div>
        </dl>
        <button
          className={`button trade-button ${side}`}
          disabled={pending || unavailable || !!session.uncertain}
        >
          {pending
            ? "Placing order…"
            : `${side === "buy" ? "Buy" : "Sell"} ${quote ? "at new price" : "now"}`}
        </button>
        <p className="disclosure">
          Estimates include the fee and price impact. Your order fills only if
          the price stays within 5% of the estimate. No real money.
        </p>
      </form>
      {session.uncertain && (
        <section className="uncertain-order">
          <p role="alert">{messages.OUTCOME_UNKNOWN}</p>
          <button
            className="button secondary-button"
            disabled={pending}
            onClick={() => void reconcile()}
          >
            Check order status
          </button>
        </section>
      )}
      {reconciliation && <p role="status">{reconciliation}</p>}
      {session.error && (
        <p role="status">Trading is paused until market data refreshes.</p>
      )}
      <LimitOrdersPanel ticker={ticker} />
    </section>
  );
}
