import type { PriceBand } from "./price-chart";
import type { WireTrade } from "./wire";

/** Your latest buy of one coin: what you paid per coin, fee included, on the chart's price scale (XT × 10^4). */
export type LastBuy = { price_e8: string; at: string };

/** `trades` arrive newest first. */
export function lastBuy(trades: WireTrade[], tickerId: string): LastBuy | null {
  const trade = trades.find((t) => t.side === "buy" && t.ticker_id === tickerId && BigInt(t.coins) > 0n);
  return trade ? { price_e8: String((BigInt(trade.gross_cash) * 100000000n) / BigInt(trade.coins)), at: trade.executed_at } : null;
}

/** Where the buy sits in the 320 × 80 plot. Null means outside it: y is off the price scale, x is before the window. */
export function placeLastBuy(buy: LastBuy, band: PriceBand, minutes: number, now: number) {
  const y = 72 - Number(((BigInt(buy.price_e8) - band.low) * 62000n) / (band.high - band.low)) / 1000;
  const x = (320 * (Date.parse(buy.at) - (now - minutes * 60000))) / (minutes * 60000);
  return { y: y >= 0 && y <= 80 ? y : null, x: x >= 0 && x <= 320 ? x : null };
}
