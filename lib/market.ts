import type { Amount } from "./contracts";

/** Frontend display model. Not an agreed live API contract. */
export type MarketTicker = {
  id: string;
  symbol: string;
  name: string;
  price: Amount | null;
  seasonChange: string | null;
  /** Normalized illustrative chart coordinates, never financial inputs. */
  sampleTrend: readonly number[] | null;
  status: "open" | "halted" | "unavailable";
  /** Live coins only: when player trading resumes after a price-band pause. */
  pausedUntil?: string | null;
};
export type MarketFilter = "all" | "popular";
export function direction(
  change: string | null,
): "positive" | "negative" | "neutral" {
  if (!change || !/^[+−-]?\d+(\.\d+)?$/.test(change)) return "neutral";
  if (!/[1-9]/.test(change)) return "neutral";
  return /^[−-]/.test(change) ? "negative" : "positive";
}
export function filterTickers(
  tickers: readonly MarketTicker[],
  query: string,
  filter: MarketFilter,
  popularIds: readonly string[] = [],
) {
  const search = query.trim().toLocaleLowerCase();
  return tickers.filter((ticker) => {
    return (
      `${ticker.symbol} ${ticker.name}`.toLocaleLowerCase().includes(search) &&
      (filter === "all" || popularIds.includes(ticker.id))
    );
  });
}
export function amountIssue(input: string): string | null {
  if (!input) return "Enter an amount.";
  if (input.length > 19 || !/^\d+$/.test(input))
    return "Enter a positive whole-number amount, up to 19 digits.";
  const amount = BigInt(input);
  if (amount === 0n) return "Enter an amount greater than zero.";
  if (amount > 9223372036854775807n)
    return "This amount exceeds the supported integer range.";
  return null;
}
