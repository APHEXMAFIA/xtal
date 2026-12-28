"use client";
// Price lines on a coin: the list this tab holds, the panel on the coin page and the link in the trade box. The list
// is read when a coin opens, after an action, when the player gets a new receipt (a filled line makes one) and once
// when the price reaches an open line. There is no timer. Everything stays hidden while the list cannot be read
// (a database without price lines) or max_open is 0.
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useLiveMarket } from "./live-session";
import { useInterfacePreferences } from "./preferences-provider";
import { formatAmount } from "@/lib/format";
import { cash, displayCoins, toAtoms } from "@/lib/live-display";
import {
  activeLines,
  kindText,
  lineAmountText,
  lineKinds,
  lineReached,
  outcomeText,
  parsePrice,
  previewPriceLines,
  priceLinesApi,
  priceText,
  sellAmount,
  sellParts,
  sideRule,
  withLine,
  type LineKind,
  type NewPriceLine,
  type PriceLine,
  type PriceLines,
  type PriceLinesSource,
  type SellPart,
} from "@/lib/price-lines";
import { handleSession, messages, WireError } from "@/lib/wire-api";
import type { MarketTicker } from "@/lib/market";

export type PriceLinesState = {
  maxOpen: number;
  lines: PriceLine[];
  /** The latest read failed after an earlier one worked: what is shown may be out of date. */
  stale: boolean;
  href: (tickerId: string) => string;
  place: (line: NewPriceLine) => Promise<void>;
  cancel: (lineId: string) => Promise<void>;
  reload: () => void;
};
export const PriceLinesContext = createContext<PriceLinesState | null>(null);
/** Null wherever the feature is hidden. */
export const usePriceLines = () => useContext(PriceLinesContext);

export function PriceLinesProvider({
  ticker,
  preview = false,
  children,
}: {
  ticker: MarketTicker;
  preview?: boolean;
  children: React.ReactNode;
}) {
  const live = useLiveMarket();
  // Development preview and review use lines kept in memory: no database, no requests.
  const sample = preview || !!live?.reviewOnly;
  const connected = !!live && !sample;
  const current = ticker.price?.atoms;
  const [source] = useState<PriceLinesSource | null>(() =>
    sample ? (current ? previewPriceLines(ticker.id, current) : null) : connected ? priceLinesApi : null,
  );
  const season = live?.data.snapshot.season?.id ?? "";
  const receipt = live?.data.snapshot.player.last_receipt_id ?? null;
  const [fetched, setFetched] = useState<{ season: string; data: PriceLines } | null>(null);
  const [stale, setStale] = useState(false);
  const [round, setRound] = useState(0);
  const reload = () => setRound((n) => n + 1);

  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    source.list(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setFetched({ season, data });
        setStale(false);
      },
      () => {
        if (!controller.signal.aborted) setStale(true);
      },
    );
    return () => controller.abort();
  }, [source, season, receipt, round]);

  const data = activeLines(fetched, season);

  // A line that could not fill (no coins, not enough cash) closes without a receipt, so read once more when the
  // price this tab shows reaches an open line. Each line asks only once.
  const asked = useRef(new Set<string>());
  const reached =
    connected && current && data
      ? data.lines
          .filter((l) => l.status === "open" && l.ticker_id === ticker.id && lineReached(l.kind, l.price_e8, current))
          .map((l) => l.id)
          .join(",")
      : "";
  useEffect(() => {
    const fresh = reached.split(",").filter((id) => id && !asked.current.has(id));
    if (!fresh.length) return;
    for (const id of fresh) asked.current.add(id);
    reload();
  }, [reached]);

  const value: PriceLinesState | null =
    source && data
      ? {
          maxOpen: data.max_open,
          lines: data.lines,
          stale,
          href: (tickerId) =>
            `/inspect/${encodeURIComponent(tickerId)}${sample ? `?preview=1${live?.reviewOnly ? "&review=1" : ""}` : ""}#price-lines`,
          place: async (line) => {
            const made = await source.place(line);
            setFetched((old) => old && { ...old, data: withLine(old.data, made) });
            reload();
          },
          cancel: async (lineId) => {
            const closed = await source.cancel(lineId);
            setFetched((old) => old && { ...old, data: withLine(old.data, closed) });
            reload();
          },
          reload,
        }
      : null;
  return <PriceLinesContext.Provider value={value}>{children}</PriceLinesContext.Provider>;
}

/** Under the trade button: where to set a line, and how many are already waiting on this coin. */
export function PriceLinesLink({ ticker }: { ticker: MarketTicker }) {
  const state = usePriceLines();
  if (!state) return null;
  const open = state.lines.filter((l) => l.status === "open" && l.ticker_id === ticker.id).length;
  return (
    <p className="price-lines-link">
      <Link href={state.href(ticker.id)}>Set a price line</Link>
      <span>
        {open
          ? `${open} open on ${ticker.symbol}.`
          : `Trade automatically when ${ticker.symbol} reaches a price you choose.`}
      </span>
    </p>
  );
}

export function PriceLinesPanel({ ticker }: { ticker: MarketTicker }) {
  const state = usePriceLines();
  return state ? <Panel ticker={ticker} state={state} /> : null;
}

// The preview without a live session has no balances: fixed sample ones, matching lib/price-lines' sample lines.
const SAMPLE_WALLET = { cash: "5000", held: "2500000000", min: "100", max: "1375", blocked: "" };

function useWallet(tickerId: string) {
  const live = useLiveMarket();
  if (!live) return SAMPLE_WALLET;
  const { snapshot } = live.data;
  return {
    cash: snapshot.player.cash,
    held: snapshot.holdings.find((h) => h.ticker_id === tickerId)?.coins ?? "0",
    min: snapshot.rules.min_trade_cash,
    max: snapshot.tickers.find((t) => t.id === tickerId)?.max_trade_cash ?? null,
    blocked:
      snapshot.season?.status !== "open" || !snapshot.player.in_season
        ? "You can place lines only while you are playing in an open season."
        : live.orderBlocked
          ? "Placing lines is blocked while an earlier order is unresolved."
          : live.error
            ? "Placing lines is paused until market data refreshes."
            : "",
  };
}

function Panel({ ticker, state }: { ticker: MarketTicker; state: PriceLinesState }) {
  const live = useLiveMarket();
  const { preferences } = useInterfacePreferences();
  const wallet = useWallet(ticker.id);
  const id = useId();
  const [kind, setKind] = useState<LineKind>("buy_limit");
  const [price, setPrice] = useState("");
  const [amount, setAmount] = useState(preferences.defaultBuyAmount);
  const [part, setPart] = useState<SellPart>(100);
  const [pending, setPending] = useState("");
  // Messages sit beside what they are about: the form, or the list (on a phone the two are a screen apart).
  const [error, setError] = useState(""), [placed, setPlaced] = useState("");
  const [listError, setListError] = useState(""), [cancelled, setCancelled] = useState("");
  const locked = useRef(false);
  const section = useRef<HTMLElement>(null);
  const openHeading = useRef<HTMLHeadingElement>(null);
  // The trade box links here, but the panel appears only after the list has been read.
  useEffect(() => {
    if (window.location.hash === "#price-lines") section.current?.scrollIntoView({ block: "start" });
  }, []);

  const current = ticker.price?.atoms ?? null;
  const unit = ticker.price?.unit ?? "XT";
  const symbol = ticker.symbol;
  const openAll = state.lines.filter((l) => l.status === "open");
  const open = openAll
    .filter((l) => l.ticker_id === ticker.id)
    .sort((a, b) => (BigInt(a.price_e8) > BigInt(b.price_e8) ? -1 : 1));
  const closed = state.lines
    .filter((l) => l.status !== "open" && l.ticker_id === ticker.id)
    .sort((a, b) => Date.parse(b.closed_at ?? b.created_at) - Date.parse(a.closed_at ?? a.created_at))
    .slice(0, 5);
  const elsewhere = [...new Set(openAll.filter((l) => l.ticker_id !== ticker.id).map((l) => l.ticker_id))];
  const full = openAll.length >= state.maxOpen;
  const buying = kind === "buy_limit";
  const linePrice = parsePrice(price);
  const lineSize = buying ? toAtoms(amount, 2) : BigInt(wallet.held) > 0n ? sellAmount(wallet.held, part) : null;
  const wrongSide = !!(linePrice && current && lineReached(kind, linePrice, current));

  function edit(change: () => void) {
    change();
    setError("");
    setPlaced("");
  }
  function inputIssue(): string {
    if (!linePrice) return messages.INVALID_PRICE;
    if (wrongSide) return `${sideRule(kind)} It is ${priceText(current!)} ${unit} now.`;
    if (!buying) return lineSize && lineSize !== "0" ? "" : `You do not hold any ${symbol} to sell.`;
    if (!lineSize) return "Enter cash to spend with up to 2 decimal places.";
    if (BigInt(lineSize) < BigInt(wallet.min)) return `The minimum is ${formatAmount(cash(wallet.min))} XT.`;
    if (wallet.max !== null && BigInt(lineSize) > BigInt(wallet.max))
      return `The maximum per trade right now is ${formatAmount(cash(wallet.max))} XT.`;
    return "";
  }
  async function run(what: string, action: () => Promise<void>, failed: (e: unknown) => void) {
    if (locked.current) return;
    locked.current = true;
    setPending(what);
    for (const clear of [setError, setPlaced, setListError, setCancelled]) clear("");
    try {
      await action();
    } catch (e) {
      if (handleSession(e)) return;
      failed(e);
      // The list is the record: the line may have filled, or a lost answer may hide one that was placed.
      state.reload();
    } finally {
      locked.current = false;
      setPending("");
    }
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (wallet.blocked || full) return;
    const issue = inputIssue();
    if (issue) {
      setPlaced("");
      setError(issue);
      return;
    }
    void run(
      "place",
      async () => {
        await state.place({ tickerId: ticker.id, kind, priceE8: linePrice!, amount: lineSize! });
        setPrice("");
        setPlaced(`${kindText[kind].name} line placed at ${priceText(linePrice!)} ${unit}.`);
      },
      (e) =>
        setError(
          !(e instanceof WireError) || e.code === "UNAVAILABLE"
            ? "We could not confirm that. Check your open lines before placing it again."
            : e.message,
        ),
    );
  }
  function cancel(line: PriceLine) {
    void run(
      line.id,
      async () => {
        await state.cancel(line.id);
        setCancelled(`${kindText[line.kind].name} line at ${priceText(line.price_e8)} ${unit} cancelled.`);
        openHeading.current?.focus();
      },
      (e) => setListError(e instanceof WireError ? e.message : "The line could not be cancelled. Try again."),
    );
  }

  return (
    <section ref={section} id="price-lines" className="price-lines" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>Price lines</h2>
      <p className="price-lines-intro">
        Set a price. When {symbol} reaches it, the game trades for you at the market price.{" "}
        <strong>The price is not guaranteed:</strong> the trade may happen later, or at a worse price than your line.
        Lines are checked only while someone has XTAL open, so a price that touches your line and moves straight back
        can be missed. Fees, trade limits, sell cooldowns and pauses still apply.
      </p>
      <div className="price-lines-columns">
        <form noValidate onSubmit={submit} aria-busy={pending === "place"}>
          <fieldset className="line-kinds">
            <legend className="field-label">Type of line</legend>
            {lineKinds.map((k) => (
              <label key={k}>
                <input
                  type="radio"
                  name={`${id}-kind`}
                  value={k}
                  checked={kind === k}
                  onChange={() => edit(() => setKind(k))}
                />
                <span>
                  <strong>{kindText[k].name}</strong>
                  <small>{kindText[k].explain}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <label className="field-label" htmlFor={`${id}-price`}>
            Line price per coin
          </label>
          <div className="amount-field">
            <input
              id={`${id}-price`}
              value={price}
              onChange={(e) => {
                if (/^\d*(?:\.\d{0,4})?$/.test(e.target.value)) edit(() => setPrice(e.target.value));
                else setError("Use digits and up to 4 decimal places.");
              }}
              inputMode="decimal"
              autoComplete="off"
              maxLength={20}
              placeholder="0"
              aria-describedby={`${id}-price-help ${id}-error`}
            />
            <span>{unit}</span>
          </div>
          <p className="field-help" id={`${id}-price-help`}>
            {current ? `Now ${priceText(current)} ${unit}. ` : ""}
            {sideRule(kind)}
          </p>
          {buying ? (
            <>
              <label className="field-label line-amount-label" htmlFor={`${id}-amount`}>
                Cash to spend
              </label>
              <div className="amount-field">
                <input
                  id={`${id}-amount`}
                  value={amount}
                  onChange={(e) => {
                    if (/^\d*(?:\.\d{0,2})?$/.test(e.target.value)) edit(() => setAmount(e.target.value));
                    else setError("Use digits and up to 2 decimal places.");
                  }}
                  inputMode="decimal"
                  autoComplete="off"
                  maxLength={20}
                  placeholder="0"
                  aria-describedby={`${id}-amount-help ${id}-error`}
                />
                <span>XT</span>
              </div>
              <p className="field-help" id={`${id}-amount-help`}>
                {wallet.max !== null && `Maximum per trade right now: ${formatAmount(cash(wallet.max))} XT. `}
                Minimum: {formatAmount(cash(wallet.min))} XT.{" "}
                {wallet.cash !== null && `Available cash: ${formatAmount(cash(wallet.cash))} XT. `}
                Cash is not set aside, so you need it when the line is reached. If the maximum is lower by then, the line
                buys the maximum and closes.
              </p>
            </>
          ) : (
            <>
              <fieldset className="line-parts">
                <legend className="field-label">How much to sell</legend>
                {sellParts.map((p) => (
                  <label key={p}>
                    <input
                      type="radio"
                      name={`${id}-part`}
                      checked={part === p}
                      onChange={() => edit(() => setPart(p))}
                    />
                    {p === 100 ? "All" : `${p}%`}
                  </label>
                ))}
              </fieldset>
              <p className="field-help">
                {BigInt(wallet.held) > 0n
                  ? `You hold ${displayCoins(wallet.held)} ${symbol}. This line sells ${displayCoins(sellAmount(wallet.held, part))}. If you hold fewer by then, it sells what you have. A sale over the per-trade maximum is made in parts.`
                  : `You do not hold any ${symbol} to sell.`}
              </p>
            </>
          )}
          {linePrice && !wrongSide && lineSize && lineSize !== "0" && (
            <p className="line-summary">
              If {symbol} {kind === "take_profit" ? "rises" : "falls"} to {priceText(linePrice)} {unit},{" "}
              {buying ? `spend ${formatAmount(cash(lineSize))} XT buying it.` : `sell ${displayCoins(lineSize)} ${symbol}.`}
            </p>
          )}
          <p className="field-error" id={`${id}-error`} role="alert">
            {error}
          </p>
          <button className="button line-place" disabled={!!pending || !!wallet.blocked || full}>
            {pending === "place" ? "Placing line…" : `Place ${kindText[kind].name.toLowerCase()} line`}
          </button>
          <p className="line-notice" role="status">
            {placed}
          </p>
          <p className="field-help">
            {openAll.length} of {state.maxOpen} open lines used, across all coins.
            {full && " Cancel one to place another."}
          </p>
          {wallet.blocked && <p className="field-help">{wallet.blocked}</p>}
        </form>
        <div className="line-book">
          <h3 ref={openHeading} tabIndex={-1}>
            Open lines on {symbol}
          </h3>
          <p className="line-notice" role="status">
            {cancelled}
          </p>
          <p className="field-error" role="alert">
            {listError}
          </p>
          {state.stale && (
            <p className="field-help" role="status">
              Your lines could not be refreshed, so this list may be out of date.{" "}
              <button type="button" className="text-button" onClick={state.reload}>
                Try again
              </button>
            </p>
          )}
          {open.length ? (
            <ul className="line-list">
              {open.map((line) => (
                <li key={line.id}>
                  <div>
                    <strong className={`line-name ${line.kind}`}>
                      {kindText[line.kind].name} at {priceText(line.price_e8)} {unit}
                    </strong>
                    <span>{lineAmountText(line, symbol)}</span>
                    {/* A sale over the trade cap fills in parts: the line stays open with what is left. */}
                    {line.receipt_id && <span>Partly sold, receipt #{line.receipt_id}. The rest is still waiting.</span>}
                    {current && lineReached(line.kind, line.price_e8, current) && (
                      <span>The price is at this line. The trade has not happened yet.</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="button secondary-button"
                    disabled={!!pending}
                    aria-label={`Cancel ${kindText[line.kind].name.toLowerCase()} line at ${priceText(line.price_e8)} ${unit}`}
                    onClick={() => cancel(line)}
                  >
                    {pending === line.id ? "Cancelling…" : "Cancel"}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="field-help">No open lines on {symbol}.</p>
          )}
          {elsewhere.length > 0 && (
            <p className="field-help line-elsewhere">
              Open on other coins:{" "}
              {elsewhere.map((tickerId) => (
                <Link key={tickerId} href={state.href(tickerId)}>
                  {live?.data.snapshot.tickers.find((t) => t.id === tickerId)?.symbol ?? `Ticker ${tickerId}`} (
                  {openAll.filter((l) => l.ticker_id === tickerId).length})
                </Link>
              ))}
            </p>
          )}
          {closed.length > 0 && (
            <>
              <h3>Recently closed</h3>
              <ul className="line-list closed">
                {closed.map((line) => (
                  <li key={line.id}>
                    <div>
                      <strong>
                        {kindText[line.kind].name} at {priceText(line.price_e8)} {unit}
                      </strong>
                      <span>{lineAmountText(line, symbol)}</span>
                      <span>{outcomeText(line)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
