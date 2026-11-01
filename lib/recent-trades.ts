const DAY_MS = 24 * 60 * 60 * 1000;

/** Display only recent receipts; the server retains its accounting records. */
export function recentTrades<T extends { executed_at: string }>(trades: readonly T[], now: number): T[] {
  return trades.filter((trade) => {
    const time = Date.parse(trade.executed_at);
    return Number.isFinite(time) && time <= now && now - time < DAY_MS;
  });
}

export function nextTradeExpiry(trades: readonly { executed_at: string }[], now: number): number | null {
  const expiries = recentTrades(trades, now).map((trade) => Date.parse(trade.executed_at) + DAY_MS);
  return expiries.length ? Math.min(...expiries) : null;
}
