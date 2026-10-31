// Display helpers for the sell cooldown and price-band pause. The database enforces both;
// these only explain them, compared against the server's clock.
export const stillAhead = (at: string | null | undefined, now: string): at is string =>
  !!at && Date.parse(at) > Date.parse(now);

export const clockTime = (at: string) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function pausedNote(symbol: string, pausedUntil: string | null | undefined, now: string) {
  return stillAhead(pausedUntil, now)
    ? `Trading on ${symbol} is paused until ${clockTime(pausedUntil)} because its price moved too fast.`
    : null;
}

export function cooldownNote(symbol: string, sellableAt: string | null | undefined, now: string) {
  return stillAhead(sellableAt, now)
    ? `You can sell ${symbol} at ${clockTime(sellableAt)}, 5 minutes after your last buy.`
    : null;
}
