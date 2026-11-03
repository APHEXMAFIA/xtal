// Big-move alerts on the market cards. /market sends each coin's current engine event as a warning (the move starts
// in about five minutes) or as active (under way, with its end time). The direction is never sent, so nothing here
// may suggest one: no rising or falling words and no gain or loss colours.
import type { WireMarketEvent } from "./wire";
import { clockTime } from "./pump-guard";

/** The newest flags from /market and the server clock minus this device's clock when they arrived. */
export type MarketEvents = { items: WireMarketEvent[]; offset: number };
export const NO_EVENTS: MarketEvents = { items: [], offset: 0 };

/** A warning whose start has passed reads as under way for this long, until the next poll reports the move. */
export const START_GRACE_MS = 60_000;

export type MoveBadge = {
  phase: "warning" | "active";
  /** Visible label. */
  text: string;
  /** Visible secondary text, if any. */
  detail: string | null;
  /** Screen-reader announcement. Fixed for each phase, so a minute countdown is not read out every minute. */
  announce: string;
  /** Server-clock time (ms) when the label next changes or the badge disappears. */
  nextChange: number;
};

export function sameEvents(a: readonly WireMarketEvent[], b: readonly WireMarketEvent[]) {
  return a.length === b.length && a.every((e, i) => e.ticker_id === b[i].ticker_id && e.phase === b[i].phase && e.until === b[i].until);
}

/** The event to show for one coin at `now`: one under way first, otherwise the soonest warning. */
export function currentMove(items: readonly WireMarketEvent[], tickerId: string, now: number): WireMarketEvent | null {
  let best: WireMarketEvent | null = null;
  for (const e of items) {
    if (e.ticker_id !== tickerId) continue;
    const until = Date.parse(e.until);
    if (!(e.phase === "active" ? until > now : until + START_GRACE_MS > now)) continue;
    const under = (x: WireMarketEvent) => x.phase === "active" || Date.parse(x.until) <= now;
    if (!best || (under(e) && !under(best)) || (under(e) === under(best) && until < Date.parse(best.until))) best = e;
  }
  return best;
}

export function moveBadge(items: readonly WireMarketEvent[], tickerId: string, symbol: string, now: number): MoveBadge | null {
  const e = currentMove(items, tickerId, now);
  if (!e) return null;
  const until = Date.parse(e.until);
  if (e.phase === "active") {
    const end = clockTime(e.until);
    return { phase: "active", text: `Big move now · until ${end}`, detail: null, announce: `${symbol}: big move now, until ${end}.`, nextChange: until };
  }
  if (until <= now)
    // Keep the warning's announcement until the poll reports the move, so its start is announced once, not twice.
    return { phase: "active", text: "Big move now", detail: null, announce: `${symbol}: big move expected at ${clockTime(e.until)}, direction unknown.`, nextChange: until + START_GRACE_MS };
  const minutes = Math.max(1, Math.ceil((until - now) / 60_000));
  return {
    phase: "warning",
    text: `Big move in ${minutes} min`,
    detail: "direction unknown",
    announce: `${symbol}: big move expected at ${clockTime(e.until)}, direction unknown.`,
    // The label drops to the next whole minute at until - (minutes - 1) minutes.
    nextChange: until - (minutes - 1) * 60_000,
  };
}
