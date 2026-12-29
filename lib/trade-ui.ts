import { formatAmount, formatRoundedAmount } from "./format";
import { cash, coins, coinText, toAtoms } from "./live-display";
import type { Side, WireQuote, WireSnapshot } from "./wire";
import { calcSell } from "./economy";

/** Decimal input text, without grouping or Number conversion. */
export function atomsToInput(atoms: string, scale: number): string {
  const digits = BigInt(atoms).toString().padStart(scale + 1, "0");
  if (!scale) return digits;
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return digits.slice(0, -scale) + (fraction ? `.${fraction}` : "");
}

/** Short display for a sell input. The original decimal text remains the order amount. */
export function sellInputDisplay(text: string): { text: string; rounded: boolean } {
  const atoms = toAtoms(text, 6);
  if (!atoms) return { text, rounded: false };
  const { text: display, exact } = coinText(atoms);
  return { text: display.replaceAll(",", ""), rounded: !exact };
}

export function tradeLimitMessage(quote: WireQuote | null, side: Side): string | null {
  if (quote?.code !== "ABOVE_MAXIMUM" || !quote.max_cash) return null;
  const limit = `${formatAmount(cash(quote.max_cash))} XT`;
  return side === "buy"
    ? `Maximum per trade is ${limit}, even when your available cash is higher.`
    : `This sale exceeds the ${limit} per-trade limit. Sell fewer coins.`;
}

/** Find a display-only sell prefill within both the holding and the existing cash-basis cap. */
export function maxSellAtoms(snapshot: WireSnapshot, tickerId: string): string {
  const ticker = snapshot.tickers.find(t => t.id === tickerId);
  if (!ticker) return "0";
  let low = 0n, high = BigInt(snapshot.holdings.find(h => h.ticker_id === tickerId)?.coins ?? "0");
  const cap = BigInt(ticker.max_trade_cash);
  while (low < high) {
    const middle = (low + high + 1n) / 2n;
    const sale = calcSell(BigInt(ticker.pool_cash), BigInt(ticker.pool_coins), middle, BigInt(snapshot.rules.fee_bps));
    if (sale.gross <= cap) low = middle; else high = middle - 1n;
  }
  return low.toString();
}

/** Pure BigInt buy preset (percent of available cash, capped at the ticker's per-trade max). */
export function buyPresetAtoms(snapshot: WireSnapshot, tickerId: string, percent: number): string {
  const rawCash = snapshot.player.cash;
  const ticker = snapshot.tickers.find(t => t.id === tickerId);
  if (!rawCash || !ticker) return "0";
  const available = BigInt(rawCash);
  const cap = BigInt(ticker.max_trade_cash);
  if (available <= 0n || cap <= 0n) return "0";
  const share = percent >= 100 ? available : (available * BigInt(percent)) / 100n;
  const amount = share > cap ? cap : share;
  return amount > 0n ? amount.toString() : "0";
}

/** Pure BigInt sell preset (percent of held coins). */
export function sellPresetAtoms(heldCoins: string, percent: number): string {
  const held = BigInt(heldCoins);
  if (held <= 0n) return "0";
  const amount = percent >= 100 ? held : (held * BigInt(percent)) / 100n;
  return amount > 0n ? amount.toString() : "0";
}
