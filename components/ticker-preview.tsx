"use client";
import { useLiveMarket } from "./live-session";
import { LiveTradeTicket } from "./live-trade-ticket";
import { useEffect, useRef, useState } from "react";
import { amountIssue, type MarketTicker } from "@/lib/market";
import { Change, Price, TickerIdentity, Trend } from "./ticker-card";
import { Icon } from "./icons";
import Link from "next/link";
import { ChartRangeControls } from "./chart-range";
import { ChatterFeed } from "./chatter-feed";
import { ChatterToggle } from "./chatter-dock";
import { setChatterOpen, useChatterOpen, useWideScreen } from "@/lib/chatter-open";
import { useInterfacePreferences } from "./preferences-provider";
import type { ChartRange } from "@/lib/chart";

export function TickerPreview({
  ticker,
  trigger,
  preview,
  onClose,
  initialSide = "buy",
}: {
  ticker: MarketTicker;
  trigger: HTMLButtonElement;
  preview: boolean;
  onClose: () => void;
  initialSide?: "buy" | "sell";
}) {
  const live = useLiveMarket();
  // Beside the chart it shares the page's open/closed choice; on a narrow screen it opens under the
  // trade box for this popup only, so it does not cover the page afterwards.
  const wide = useWideScreen();
  const sideOpen = useChatterOpen();
  const [below, setBelow] = useState(false);
  const chatterOpen = wide ? sideOpen : below;
  const chatterPanel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  // It opens below the trade box there, so bring it on screen or the button seems to do nothing.
  useEffect(() => {
    if (below && !wide) chatterPanel.current?.scrollIntoView({ block: "nearest" });
  }, [below, wide]);
  const { preferences } = useInterfacePreferences();
  const dialog = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function requestClose() {
    if (live?.busy || closingRef.current) return;
    closingRef.current = true;
    if (preferences.motion === "reduce" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      onClose();
      return;
    }
    setClosing(true);
    closeTimer.current = setTimeout(onClose, 180);
  }
  const [range, setRange] = useState<ChartRange>(preferences.defaultChartRange ?? 60);
  const [inputError, setInputError] = useState("");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [amounts, setAmounts] = useState(() => ({
    buy: preferences.defaultBuyAmount,
    sell: "",
  }));
  const [checked, setChecked] = useState(false);
  const [feedback, setFeedback] = useState("");
  const amount = amounts[side];
  const issue = amountIssue(amount);
  useEffect(() => {
    const element = dialog.current!;
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    element.showModal();
    // showModal picks the first button, which is the message button; start on Close instead.
    closeButton.current?.focus();
    return () => {
      clearTimeout(closeTimer.current);
      document.body.style.overflow = priorOverflow;
      if (element.open) element.close();
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);
  function switchSide(next: "buy" | "sell") {
    setSide(next);
    setInputError("");
    setChecked(false);
    setFeedback("");
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    setChecked(true);
    setFeedback("");
    if (issue || inputError) return;
    setFeedback(
      "No order submitted. Live quotes are unavailable, so your balance, trade limits, fee, and estimated result cannot be checked.",
    );
  }
  function containFocus(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== "Tab") return;
    const controls = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        "button:not(:disabled),input:not(:disabled),a[href],[tabindex='0']",
      ),
    );
    const first = controls[0],
      last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
  return (
    <dialog
      onKeyDown={containFocus}
      ref={dialog}
      className={`ticker-dialog ${chatterOpen ? "with-chatter" : ""} ${closing ? "closing" : ""}`}
      inert={closing}
      aria-labelledby="ticker-title"
      aria-describedby="preview-context"
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClick={(event) => {
        if (event.target === dialog.current) {
          const bounds = dialog.current.getBoundingClientRect();
          if (
            event.clientX < bounds.left ||
            event.clientX > bounds.right ||
            event.clientY < bounds.top ||
            event.clientY > bounds.bottom
          )
            requestClose();
        }
      }}
    >
      <header className="modal-header">
        <TickerIdentity ticker={ticker} heading />
        <ChatterToggle
          className="modal-chatter-toggle"
          open={chatterOpen}
          controls="chatter-popup"
          onToggle={() => (wide ? setChatterOpen(!sideOpen) : setBelow(!below))}
        />
        <button
          ref={closeButton}
          className="icon-button"
          disabled={live?.busy}
          aria-label="Close ticker preview"
          onClick={requestClose}
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="modal-body">
        <section className="chart-area" aria-label="Ticker details">
          <div className="chart-area-head">
            <div>
              <p className="secondary">Price per coin</p>
              <div className="chart-price">
                <Price ticker={ticker} />
              </div>
              <Change ticker={ticker} range={range} />
            </div>
            <Link
              className="inspect-link"
              href={`/inspect/${encodeURIComponent(ticker.id)}?${preview ? `preview=1&${live?.reviewOnly ? "review=1&" : ""}` : ""}range=${range}`}
            >
              Full screen ↗
            </Link>
          </div>
          <div className="chart-tools">
            <ChartRangeControls range={range} onChange={setRange} />
          </div>
          <Trend ticker={ticker} large range={range} />
          <div className="chart-axis">
            <span>
              {range === 1440 ? "1 day" : range === 60 ? "1 hour" : `${range} minutes`} ago
            </span>
            <span>{preview ? "Sample end" : "Now"}</span>
          </div>
          <p className="disclosure" id="preview-context">
            {preview
              ? "Demo prices and charts are illustrative. They are not live market data."
              : "Prices from the current season."}
          </p>
        </section>
        {live ? (
          <LiveTradeTicket ticker={ticker} initialSide={initialSide} />
        ) : (
          <section className="trade-area" aria-labelledby="trade-title">
            <h3 id="trade-title">Trade</h3>
            <div className="side-switch" aria-label="Trade side">
              <button
                className={side === "buy" ? "buy selected" : "buy"}
                aria-pressed={side === "buy"}
                onClick={() => switchSide("buy")}
              >
                Buy
              </button>
              <button
                className={side === "sell" ? "sell selected" : "sell"}
                aria-pressed={side === "sell"}
                onClick={() => switchSide("sell")}
              >
                Sell
              </button>
            </div>
            <form onSubmit={submit} noValidate>
              <label className="field-label" htmlFor="trade-amount">
                {side === "buy" ? "Cash to spend" : "Coins to sell"}
              </label>
              <div
                className={`amount-field ${inputError || (checked && issue) ? "invalid" : ""}`}
              >
                <input
                  id="trade-amount"
                  value={amount}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (!/^\d*$/.test(value)) {
                      setInputError(
                        "Use digits 0–9 only. Letters, signs, and decimal points are not accepted.",
                      );
                      return;
                    }
                    setInputError("");
                    setAmounts((previous) => ({
                      ...previous,
                      [side]: value,
                    }));
                    setChecked(false);
                    setFeedback("");
                  }}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  placeholder="0"
                  maxLength={64}
                  aria-invalid={!!inputError || (checked && !!issue)}
                  aria-describedby="amount-help amount-error"
                />
                <span>{side === "buy" ? "CR" : ticker.symbol}</span>
              </div>
              <p id="amount-help" className="field-help">
                {side === "buy" ? "Available cash" : "Coins held"}: unavailable.
                Whole units only.
              </p>
              <p id="amount-error" className="field-error" role="alert">
                {inputError || (checked ? issue : null)}
              </p>
              <dl className="quote">
                <div>
                  <dt>Fee amount</dt>
                  <dd>—</dd>
                </div>
                <div>
                  <dt>
                    Estimated{" "}
                    {side === "buy" ? "coins received" : "cash received"}
                  </dt>
                  <dd>—</dd>
                </div>
                <div>
                  <dt>Executed result</dt>
                  <dd>No order placed</dd>
                </div>
              </dl>
              <button
                className={`button trade-button ${side}`}
                disabled={ticker.status !== "open"}
              >
                {ticker.status === "open"
                  ? side === "buy"
                    ? "Buy"
                    : "Sell"
                  : ticker.status === "halted"
                    ? "Trading halted"
                    : "Ticker unavailable"}
              </button>
              <p className="trade-feedback" role="status">
                {feedback}
              </p>
              <p className="disclosure">
                {preview
                  ? "Demo only. Quotes and execution are unavailable. No balance will change."
                  : "Live quotes and trading are unavailable while the game is not connected."}{" "}
                No real money.
              </p>
            </form>
          </section>
        )}
        <div id="chatter-popup" ref={chatterPanel} className="modal-chatter" hidden={!chatterOpen}>
          {chatterOpen && <ChatterFeed tickers={[ticker]} />}
        </div>
      </div>
    </dialog>
  );
}
