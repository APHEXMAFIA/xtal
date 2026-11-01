import type { Amount, WireTicker, WireTick } from "./wire";
import { formatRoundedAmount } from "./format";
import type { MarketTicker } from "./market";
export const cash = (atoms: string): Amount => ({
  atoms,
  scale: 2,
  unit: "XT",
});
export const coins = (atoms: string, symbol: string): Amount => ({
  atoms,
  scale: 6,
  unit: symbol,
});
/** Display coin quantities to two places without presenting a small holding as zero. */
export function displayCoins(atoms: string): string {
  const amount = BigInt(atoms);
  if (amount > 0n && amount < 10000n) return "<0.01";
  const rounded = formatRoundedAmount(coins(atoms, ""));
  return amount % 10000n === 0n ? rounded : `≈${rounded}`;
}
export const price = (atoms: string): Amount => ({
  atoms,
  scale: 4,
  unit: "XT",
});
export function toAtoms(text: string, scale: number): string | null {
  if (!/^\d+(?:\.\d+)?$/.test(text) || text.length > 64) return null;
  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > scale) return null;
  const atoms = BigInt(whole + fraction.padEnd(scale, "0"));
  return atoms > 0n && atoms <= 9223372036854775807n ? atoms.toString() : null;
}
export function liveTicker(t: WireTicker, status?: string): MarketTicker {
  return {
    id: t.id,
    symbol: t.symbol,
    name: t.name,
    price: price(t.price_e8),
    seasonChange: percentText(t.change_bps),
    sampleTrend: null,
    pausedUntil: t.paused_until ?? null,
    status:
      status === "open"
        ? "open"
        : status === "halted"
          ? "halted"
          : "unavailable",
  };
}
/** Integer ratios represent display prices only, never balances, returns or execution estimates. */
export function tickCoordinates(
  ticks: readonly WireTick[],
  range: number,
  now: number,
): number[] | null {
  const selected = ticks.filter(
    (t) => Date.parse(t.at) >= now - range * 60000 && Date.parse(t.at) <= now,
  );
  if (selected.length < 2) return null;
  const values = selected.map(
    (t) => (BigInt(t.cash) * 100000000n) / BigInt(t.coins),
  );
  let low = values[0],
    high = values[0];
  for (const p of values) {
    if (p < low) low = p;
    if (p > high) high = p;
  }
  return values.map((p) =>
    high === low ? 34 : 65 - Number(((p - low) * 62000n) / (high - low)) / 1000,
  );
}
export function tickPoints(
  ticks: readonly WireTick[],
  range: number,
  now: number,
): string | null {
  const selected = ticks.filter(
    (t) => Date.parse(t.at) >= now - range * 60000 && Date.parse(t.at) <= now,
  );
  const ys = tickCoordinates(ticks, range, now);
  if (!ys) return null;
  return ys
    .map(
      (y, i) =>
        `${(320 * (Date.parse(selected[i].at) - (now - range * 60000))) / (range * 60000)},${y + 7}`,
    )
    .join(" ");
}

import type { Intent, WireQuote } from "./wire";
export function quotedIntent(
  intent: Intent,
  quote: WireQuote,
  seasonId: string,
): Intent {
  if (
    !quote.ok ||
    quote.ticker_id !== intent.tickerId ||
    quote.side !== intent.side ||
    quote.amount !== intent.amount ||
    quote.season_id !== seasonId
  )
    throw new Error("Quote no longer matches this order.");
  const minimum = intent.side === "buy" ? quote.coins : quote.net_cash;
  if (!minimum || !/^\d+$/.test(minimum) || BigInt(minimum) <= 0n)
    throw new Error("Quote has no valid output.");
  return { ...intent, minOut: ((BigInt(minimum) * 98n) / 100n).toString() };
}

/** Format integer basis points from the backend or the recorded-price window presentation. */
export function percentText(bps: string): string {
  const value = BigInt(bps),
    abs = value < 0n ? -value : value;
  return `${value > 0n ? "+" : value < 0n ? "−" : ""}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}
