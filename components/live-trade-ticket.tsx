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
import { atomsToInput, maxSellAtoms, sellInputDisplay, tradeLimitMessage } from "@/lib/trade-ui";
import { cooldownNote, pausedNote } from "@/lib/pump-guard";
import { browserPendingTrades } from "@/lib/pending-trade";
import { applyOptimisticTrade, shownAmount, type OptimisticBooks } from "@/lib/trade-outcome";
export function LiveTradeTicket({ ticker, initialSide = "buy" }: { ticker: MarketTicker; initialSide?: "buy" | "sell" }) {
  const session = useLiveMarket()!;
  const { preferences } = useInterfacePreferences();
  const heldCoins = session.data.snapshot.holdings.find(h => h.ticker_id === ticker.id)?.coins ?? "0";
  const rawTicker = session.data.snapshot.tickers.find(t => t.id === ticker.id);
  const [side, setSide] = useState<"buy" | "sell">(initialSide),
    [amounts, setAmounts] = useState(() => ({
      buy: preferences.defaultBuyAmount,
      sell: initialSide === "sell" ? atomsToInput(heldCoins, 6) : "",
    })),
    [quote, setQuote] = useState<WireQuote | null>(null),
    [execution, setExecution] = useState<WireExecution | null>(null),
    [books, setBooks] = useState<OptimisticBooks | null>(null),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [reconciliation, setReconciliation] = useState("");
  const [suspended,setSuspended]=useState(false);
  const [amountFocused, setAmountFocused] = useState(false);
  const locked = useRef(false),
    generation = useRef(0),
    request = useRef<AbortController | null>(null),
    mounted = useRef(true),
    appliedRecovery = useRef<string | null>(null);
  const amount = amounts[side],
    atoms = toAtoms(amount, side === "buy" ? 2 : 6),
    { data } = session;
  const recovered = session.settledReceipt?.execution.ticker_id === ticker.id ? session.settledReceipt : null;
  useEffect(() => {
    if (!recovered || appliedRecovery.current === recovered.execution.receipt_id) return;
    appliedRecovery.current = recovered.execution.receipt_id;
    const receipt = recovered;
    setBooks((prev) => {
      const base = prev ?? {
        cash: data.snapshot.player.cash ?? "0",
        holdingCoins: heldCoins,
        tickerId: ticker.id,
        receiptIds: [],
      };
      const next = applyOptimisticTrade(base, receipt.execution, receipt.replayed);
      return next === base ? (prev ?? next) : next;
    });
    setExecution((prev) => prev?.receipt_id === receipt.execution.receipt_id ? prev : receipt.execution);
  }, [recovered, ticker.id, heldCoins, data.snapshot.player.cash]);
  const sellDisplay = side === "sell" && !amountFocused ? sellInputDisplay(amount) : null;
  const cashAtoms = shownAmount(data.snapshot.player.cash, data.snapshot.player.last_receipt_id, books);
  const heldShown = books?.tickerId === ticker.id
    ? shownAmount(heldCoins, data.snapshot.player.last_receipt_id, books, books.holdingCoins) ?? heldCoins
    : heldCoins;
  const now = session.data.snapshot.server_time;
  const paused = pausedNote(ticker.symbol, rawTicker?.paused_until, now);
  const cooldown = side === "sell"
    ? cooldownNote(ticker.symbol, session.data.snapshot.holdings.find((h) => h.ticker_id === ticker.id)?.sellable_at, now)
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
  const estimate=quote ?? (atoms ? localQuote(data.snapshot,{tickerId:ticker.id,side,amount:atoms}) : null);
  const displayQuote=estimate?.ok ? estimate : null;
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
  }, [data.snapshot.season?.id,ticker.id]);
  function edit(nextSide: typeof side, value?: string) {
    generation.current++;
    request.current?.abort();
    setSide(nextSide);
    if (value !== undefined)
      setAmounts((old) => ({ ...old, [nextSide]: value }));
    setQuote(null);
    setExecution(null);
    setBooks(null);
    setError("");
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (locked.current || unavailable || session.uncertain) return;
    // A prior receipt belongs to an earlier attempt, not this one.
    setExecution(null);
    setBooks(null);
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
      if (!quote) {
        const result = localQuote(data.snapshot,intent);
        if (!mounted.current || token !== generation.current) return;
        if (!result.ok) {
          setError(tradeLimitMessage(result, side) || messages[result.code] || "This amount cannot be traded.");
          if (["TICKER_UNAVAILABLE", "SEASON_CLOSED"].includes(result.code))
            void session.refresh().catch(() => {});
          return;
        }
        if (
          result.ticker_id !== ticker.id ||
          result.side !== side ||
          result.amount !== atoms ||
          result.season_id !== data.snapshot.season?.id
        )
          throw new WireError("UNAVAILABLE");
        setQuote(result);
      } else {
        session.setBusy(true);
        const baseline = data.snapshot.player.last_receipt_id;
        setQuote(null);
        try {
          const result = await submitPreviewTrade({ quote: liveApi.quote,
            trade: i => browserPendingTrades(data.snapshot.player.username).send(data.snapshot.season!.id, baseline, i, liveApi.trade, liveApi.resolveTrade),
          },intent,quote,data.snapshot.season!.id);
          if(result.kind==="moved"){
            if(mounted.current){setQuote(result.quote.ok?result.quote:null);setError("Price moved, check the new quote");}
          }else if (mounted.current) {
            const receipt = result;
            setBooks((prev) => {
              const base = prev ?? { cash: data.snapshot.player.cash ?? "0", holdingCoins: heldCoins, tickerId: ticker.id, receiptIds: [] };
              const next = applyOptimisticTrade(base, receipt.execution, receipt.replayed);
              return next === base ? (prev ?? next) : next;
            });
            setExecution((prev) => prev?.receipt_id === receipt.execution.receipt_id ? prev : receipt.execution);
            session.setUncertain(null);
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
      }
    } catch (e) {
      if (handleSession(e)) return;
      if(e instanceof WireError && e.code==="ACCOUNT_SUSPENDED"){setSuspended(true);setError(messages.ACCOUNT_SUSPENDED);setQuote(null);return;}
      if (mounted.current && token === generation.current) {
        setError(e instanceof Error ? e.message : "Request failed.");
        if (
          e instanceof WireError &&
          ["TICKER_UNAVAILABLE", "SEASON_CLOSED", "SLIPPAGE", "SELL_COOLDOWN", "TICKER_PAUSED", "TRADE_REJECTED"].includes(e.code)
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
      const rows = await liveApi.trades();
      const newer = rows.filter(
        (t) =>
          unknown.baseline === null ||
          BigInt(t.receipt_id) > BigInt(unknown.baseline),
      );
      setReconciliation(
        newer.length
          ? `New receipts found: ${newer.map((t) => "#" + t.receipt_id).join(", ")}. These do not identify the unresolved request. New orders remain blocked until its outcome can be verified.`
          : "No newer receipts are visible yet. This does not prove the order failed. Wait and check again.",
      );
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
            ? `Available cash: ${cashAtoms === null ? "unavailable" : formatAmount(cash(cashAtoms)) + " XT"}`
            : `Coins held: ${displayCoins(heldShown)}`}
        </p>
        {side === "sell" && <p className="field-help">The full coin amount is used for this trade; the display may be rounded.</p>}
        <div className="trade-amount-tools">
          <span>Minimum trade value: {formatAmount(cash(data.snapshot.rules.min_trade_cash))} XT</span>
          {side === "sell" && rawTicker && <span>Maximum trade value: {formatAmount(cash(rawTicker.max_trade_cash))} XT</span>}
          {side === "sell" ? <>
            <button type="button" className="text-button" disabled={pending || session.busy || BigInt(heldShown) === 0n} onClick={() => edit("sell", atomsToInput(heldShown, 6))}>Use all {ticker.symbol}</button>
            <button type="button" className="text-button" disabled={pending || session.busy || BigInt(heldCoins) === 0n} onClick={() => edit("sell", atomsToInput(maxSellAtoms(data.snapshot,ticker.id), 6))}>Use trade limit</button>
          </>
          : rawTicker && <span>Maximum per trade: {formatAmount(cash(rawTicker.max_trade_cash))} XT</span>}
        </div>
        {(paused || cooldown) && <p className="trade-guard" role="status">{paused || cooldown}</p>}
        <p className="field-error" id="live-trade-error" role="alert">
          {error || limitIssue}
        </p>
        <dl className="quote">
          <div>
            <dt>Fee amount</dt>
            <dd>{displayQuote?.fee ? `${formatAmount(cash(displayQuote.fee))} XT` : "—"}</dd>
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
          <div>
            <dt>Executed result</dt>
            <dd>
              {execution
                ? `Receipt #${execution.receipt_id}: ${side === "buy" ? displayCoins(execution.coins) + " coins" : formatAmount(cash(execution.net_cash)) + " XT"}`
                : "No confirmed order"}
            </dd>
          </div>
        </dl>
        <button
          className={`button trade-button ${side}`}
          disabled={pending || unavailable || !!session.uncertain}
        >
          {pending
            ? "Please wait…"
            : quote
              ? `Confirm ${side}`
              : side === "buy"
                ? "Buy"
                : "Sell"}
        </button>
        <p className="disclosure">
          Estimates include fees and price impact. {" "}
          Buy or Sell previews this order on your device. Confirming allows up to
          2% price movement. The server calculates the final result. No real money.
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
            Check receipts
          </button>
          <p role="status">{reconciliation}</p>
        </section>
      )}
      {session.error && (
        <p role="status">Trading is paused until market data refreshes.</p>
      )}
    </section>
  );
}
