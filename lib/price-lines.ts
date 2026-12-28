// Price lines: a player sets a price on a coin and the database trades for them when the coin reaches it
// (public.get_price_lines / place_price_line / cancel_price_line). Nothing here decides what fills or at what price:
// this is validation, input parsing and presentation. Prices are price_e8 integer strings (XT per coin = e8 / 10^4).
// A buy line's amount is cash in hundredths of XT; a sell line's amount is coins in millionths.
import type { ChartObservation } from "./chart-display";
import { formatAmount } from "./format";
import { cash, displayCoins, toAtoms } from "./live-display";
import { integer, record, WireError, wireRequest } from "./wire-api";

export const lineKinds = ["buy_limit", "take_profit", "stop_loss"] as const;
export type LineKind = (typeof lineKinds)[number];
export type LineStatus = "open" | "filled" | "cancelled";
export type PriceLine = {
  id: string;
  ticker_id: string;
  kind: LineKind;
  price_e8: string;
  amount: string;
  status: LineStatus;
  /** USER, NO_COINS, NOT_ENOUGH_CASH, TOO_SMALL or SEASON_ENDED; an unknown code only loses its explanation. */
  reason: string | null;
  /** The latest fill. Also set on an open sell line after part of it sold. */
  receipt_id: string | null;
  created_at: string;
  closed_at: string | null;
};
export type PriceLines = { max_open: number; lines: PriceLine[] };
export type NewPriceLine = { tickerId: string; kind: LineKind; priceE8: string; amount: string };
export type PriceLinesSource = {
  list: (signal?: AbortSignal) => Promise<PriceLines>;
  place: (line: NewPriceLine) => Promise<PriceLine>;
  cancel: (lineId: string) => Promise<PriceLine>;
};

export const kindText: Record<LineKind, { name: string; explain: string }> = {
  buy_limit: { name: "Buy limit", explain: "Buys if the price falls to your line." },
  take_profit: { name: "Take profit", explain: "Sells if the price rises to your line, to lock in a gain." },
  stop_loss: { name: "Stop-loss", explain: "Sells if the price falls to your line, to limit a loss." },
};
export const isLineKind = (v: unknown): v is LineKind => (lineKinds as readonly unknown[]).includes(v);

function check(ok: unknown): asserts ok {
  if (!ok) throw new WireError("UNAVAILABLE");
}
const time = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));
export function validateLine(v: unknown): PriceLine {
  const l = record(v);
  check(
    integer(l.id) &&
      integer(l.ticker_id) &&
      isLineKind(l.kind) &&
      integer(l.price_e8) &&
      integer(l.amount) &&
      ["open", "filled", "cancelled"].includes(l.status) &&
      (l.reason === null || typeof l.reason === "string") &&
      (l.receipt_id === null || integer(l.receipt_id)) &&
      time(l.created_at) &&
      (l.closed_at === null || time(l.closed_at)),
  );
  return l as PriceLine;
}
export function validatePriceLines(v: unknown): PriceLines {
  const r = record(v);
  check(Number.isInteger(r.max_open) && r.max_open >= 0 && Array.isArray(r.lines));
  r.lines.forEach(validateLine);
  return r as PriceLines;
}

export const priceLinesApi = {
  list: async (signal?: AbortSignal, transport?: typeof fetch) =>
    validatePriceLines((await wireRequest("lines", undefined, signal, false, transport)).priceLines),
  place: async (line: NewPriceLine, transport?: typeof fetch) =>
    validateLine((await wireRequest("lines", line, undefined, false, transport)).line),
  cancel: async (lineId: string, transport?: typeof fetch) =>
    validateLine((await wireRequest("lines/cancel", { lineId }, undefined, false, transport)).line),
};

/** A line as typed, in the app's price units (XT per coin, up to four decimals), as an exact price_e8. */
export const parsePrice = (text: string) => toAtoms(text, 4);

/** The exact line price: two decimals at least, four when the line needs them. */
export const priceText = (priceE8: string) =>
  formatAmount({ atoms: priceE8, scale: 4, unit: "" }).replace(/(\.\d\d\d*?)0+$/, "$1");

const sellsUp = (kind: LineKind) => kind === "take_profit";
/** True once the price is at or past the line. A new line must not already be reached. */
export function lineReached(kind: LineKind, linePriceE8: string, currentE8: string): boolean {
  const line = BigInt(linePriceE8), current = BigInt(currentE8);
  return sellsUp(kind) ? current >= line : current <= line;
}
export const sideRule = (kind: LineKind) =>
  `A ${kindText[kind].name.toLowerCase()} line goes ${sellsUp(kind) ? "above" : "below"} the current price.`;

export const sellParts = [25, 50, 100] as const;
export type SellPart = (typeof sellParts)[number];
/** Part of a holding in coin atoms, rounded down; All is the exact holding. */
export const sellAmount = (held: string, part: SellPart) => ((BigInt(held) * BigInt(part)) / 100n).toString();

export const lineAmountText = (line: Pick<PriceLine, "kind" | "amount">, symbol: string) =>
  line.kind === "buy_limit"
    ? `Spend ${formatAmount(cash(line.amount))} XT`
    : `Sell ${displayCoins(line.amount)} ${symbol}`;

const reasons: Record<string, string> = {
  USER: "You cancelled it.",
  NO_COINS: "You had no coins left to sell.",
  NOT_ENOUGH_CASH: "You did not have enough cash when the price reached it.",
  TOO_SMALL: "The trade would have been below the minimum size.",
  SEASON_ENDED: "The season ended.",
};
export function outcomeText(line: PriceLine): string {
  if (line.status === "filled") return line.receipt_id ? `Filled, receipt #${line.receipt_id}.` : "Filled.";
  const why = line.reason ? reasons[line.reason] : undefined;
  return why ? `Cancelled. ${why}` : "Cancelled.";
}

/** This season's lines, or null while the feature has to stay hidden: not read yet, from an earlier season, or off. */
export function activeLines(fetched: { season: string; data: PriceLines } | null, season: string): PriceLines | null {
  return fetched && fetched.season === season && fetched.data.max_open > 0 ? fetched.data : null;
}

/** Puts a line the server just returned into the list, ahead of the next read. */
export const withLine = (data: PriceLines, line: PriceLine): PriceLines => ({
  ...data,
  lines: [line, ...data.lines.filter((l) => l.id !== line.id)],
});

export type LineMark = { id: string; kind: LineKind; label: string; y: number; column: number };

/** Places open lines on a price chart drawn by priceChartPoints (y = 72 at band.low, 10 at band.high, in an 80-high
 *  box). A line within one band height of the band (at least 2% of the price) widens the scale so it shows; a line
 *  farther off is returned in `outside` rather than flattening the price history. */
export function fitPriceLines(
  points: ChartObservation[],
  band: { low: bigint; high: bigint } | undefined,
  lines: readonly PriceLine[],
  unit = "XT",
): { points: ChartObservation[]; marks: LineMark[]; outside: PriceLine[] } {
  if (!band || !points.length || !lines.length) return { points, marks: [], outside: [] };
  const height = band.high - band.low, floor = BigInt(points.at(-1)!.atoms) / 50n;
  const reach = height > floor ? height : floor;
  const near: PriceLine[] = [], outside: PriceLine[] = [];
  let low = band.low, high = band.high;
  for (const line of lines) {
    const price = BigInt(line.price_e8);
    if (price < band.low - reach || price > band.high + reach) {
      outside.push(line);
      continue;
    }
    near.push(line);
    if (price < low) low = price;
    if (price > high) high = price;
  }
  const y = (price: string) => 72 - Number(((BigInt(price) - low) * 62000n) / (high - low || 1n)) / 1000;
  const scaled = low === band.low && high === band.high ? points : points.map((p) => ({ ...p, y: y(p.atoms) }));
  const marks: LineMark[] = [];
  for (const line of [...near].sort((a, b) => (BigInt(a.price_e8) > BigInt(b.price_e8) ? -1 : 1))) {
    const at = y(line.price_e8), above = marks.at(-1);
    marks.push({
      id: line.id,
      kind: line.kind,
      label: `${kindText[line.kind].name} ${priceText(line.price_e8)} ${unit}`,
      y: at,
      // Labels of lines close together sit side by side instead of on top of each other.
      column: above && at - above.y < 10 ? (above.column + 1) % 3 : 0,
    });
  }
  return { points: scaled, marks, outside };
}

/** Development preview only (?preview=1): lines around the sample price, kept in memory. */
export function previewPriceLines(tickerId: string, currentE8: string, now = Date.now()): PriceLinesSource {
  const price = (percent: bigint) => {
    const value = (BigInt(currentE8) * percent) / 100n;
    return (value > 0n ? value : 1n).toString();
  };
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60000).toISOString();
  const line = (
    id: string, kind: LineKind, percent: bigint, amount: string, status: LineStatus = "open",
    reason: string | null = null, receipt: string | null = null,
  ): PriceLine => ({
    id, ticker_id: tickerId, kind, price_e8: price(percent), amount, status, reason, receipt_id: receipt,
    created_at: at(180), closed_at: status === "open" ? null : at(status === "filled" ? 20 : 45),
  });
  const maxOpen = 5;
  let next = 100;
  let lines = [
    line("1", "take_profit", 102n, "390000"),
    line("2", "buy_limit", 98n, "500"),
    line("3", "stop_loss", 80n, "780000"),
    line("4", "take_profit", 99n, "200000", "filled", null, "12"),
    line("5", "buy_limit", 97n, "1000", "cancelled", "NOT_ENOUGH_CASH"),
  ];
  return {
    list: async () => ({ max_open: maxOpen, lines: [...lines] }),
    place: async (input) => {
      if (lines.filter((l) => l.status === "open").length >= maxOpen) throw new WireError("LINE_LIMIT");
      if (lineReached(input.kind, input.priceE8, currentE8)) throw new WireError("LINE_WRONG_SIDE");
      const made: PriceLine = {
        id: String(next++), ticker_id: input.tickerId, kind: input.kind, price_e8: input.priceE8, amount: input.amount,
        status: "open", reason: null, receipt_id: null, created_at: new Date().toISOString(), closed_at: null,
      };
      lines = [made, ...lines];
      return made;
    },
    cancel: async (id) => {
      const found = lines.find((l) => l.id === id && l.status === "open");
      if (!found) throw new WireError("LINE_NOT_FOUND");
      const closed: PriceLine = { ...found, status: "cancelled", reason: "USER", closed_at: new Date().toISOString() };
      lines = lines.map((l) => (l.id === id ? closed : l));
      return closed;
    },
  };
}
