import { formatAmount, formatRoundedAmount } from "./format";
import { cash, coins, toAtoms } from "./live-display";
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
  const quantity = BigInt(atoms);
  if (quantity < 10000n) return { text: "<0.01", rounded: true };
  const display = formatRoundedAmount(coins(atoms, "")).replaceAll(",", "");
  return { text: display, rounded: toAtoms(display, 6) !== atoms };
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
