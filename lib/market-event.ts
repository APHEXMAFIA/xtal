/** Narrow projection for the explicitly approved, one-time LOSI event. No future engine targets. */
export type MarketEvent = {
  symbol: "LOSI";
  target: "50.00";
  startsAt: string;
  endsAt: string;
};
export function readMarketEvent(
  value: unknown,
  now = Date.now(),
): MarketEvent | null {
  if (!value || typeof value !== "object") return null;
  const e = value as Record<string, unknown>;
  if (
    e.symbol !== "LOSI" ||
    e.target !== "50.00" ||
    typeof e.startsAt !== "string" ||
    typeof e.endsAt !== "string"
  )
    return null;
  const start = Date.parse(e.startsAt),
    end = Date.parse(e.endsAt);
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end - start !== 900_000 ||
    end <= now
  )
    return null;
  return {
    symbol: "LOSI",
    target: "50.00",
    startsAt: e.startsAt,
    endsAt: e.endsAt,
  };
}
