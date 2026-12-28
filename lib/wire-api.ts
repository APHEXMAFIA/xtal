import type {
  SnapshotResponse,
  WireMarket,
  WireTick,
  WireProfile,
  WireStanding,
  WireTrade,
  WireQuote,
  WireExecution,
  Intent,
  WireChart,
  WireMarketEvent,
} from "./wire";
export class WireError extends Error {
  constructor(public code: string) {
    super(messages[code] || "XTAL is unavailable. Please try again.");
  }
}
export const messages: Record<string, string> = {
  ORDER_BLOCKED: "An earlier order is unresolved in this browser. New orders are blocked. Contact Support; do not submit it again.",
  ORDER_STORAGE_UNAVAILABLE: "Order recovery storage or browser locking is unavailable. Trading is blocked before sending a new order.",
  ACCOUNT_SUSPENDED: "This account can't trade. Ask the season admin.",
  SESSION_EXPIRED: "Your session has expired. Sign in again.",
  SLIPPAGE: "The price moved. Get a new quote.",
  INSUFFICIENT_CASH: "Not enough cash.",
  INSUFFICIENT_HOLDINGS: "Not enough coins.",
  BELOW_MINIMUM: "Amount is below the trade minimum.",
  ABOVE_MAXIMUM: "Amount exceeds this ticker’s trade limit.",
  ZERO_OUTPUT: "Amount is too small to receive anything.",
  SEASON_CLOSED: "The season is closed.",
  TICKER_UNAVAILABLE: "Ticker unavailable. Refresh the market.",
  TRADING_HALTED: "Trading is halted.",
  MARKET_CLOSED: "XTAL is closed during school hours.",
  NOT_A_PLAYER: "You are not in this season.",
  RATE_LIMITED: "Wait a moment before trading again.",
  TICKER_PAUSED: "Trading on this coin is paused for a few minutes because its price moved too fast.",
  SELL_COOLDOWN: "This holding is still in its sell cooldown. Refreshing its available time…",
  TRADE_REJECTED: "The order was not placed. Refresh and try again.",
  OUTCOME_UNKNOWN:
    "The order outcome is unconfirmed. Check receipts before placing another order.",
  NOT_ELIGIBLE: "Your cash and coins are worth at least 10 XT, so there is nothing to top up.",
  ALREADY_CLAIMED: "You've already used today's top-up. The next one is after midnight Pacific.",
  COMEBACK_OFF: "Comeback cash is turned off right now.",
  // Price lines.
  LINES_OFF: "Price lines are turned off right now.",
  LINE_LIMIT: "You already have as many open price lines as allowed. Cancel one first.",
  LINE_WRONG_SIDE: "The price is already at or past that line. A take profit goes above the current price; a buy limit or stop-loss goes below it.",
  LINE_NOT_FOUND: "That line is no longer open. It may have just filled.",
  INVALID_PRICE: "Enter a price above zero with up to 4 decimal places.",
  INVALID_AMOUNT: "That amount is not valid.",
  INVALID_SIDE: "That type of order is not available.",
};
export const integer = (v: unknown): v is string =>
  typeof v === "string" && /^\d+$/.test(v);
const signed = (v: unknown): v is string =>
  typeof v === "string" && /^-?\d+$/.test(v);
const username = (v: unknown): v is string =>
  typeof v === "string" && /^[a-z0-9_]{3,20}$/.test(v);
export function record(v: unknown): Record<string, any> {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new WireError("UNAVAILABLE");
  return v as Record<string, any>;
}
function check(ok: unknown): asserts ok {
  if (!ok) throw new WireError("UNAVAILABLE");
}
const time = (v: unknown) =>
  typeof v === "string" && Number.isFinite(Date.parse(v));
const nullable = (v: unknown, p: (v: unknown) => boolean) => v === null || p(v);
export function validateStanding(v: unknown): WireStanding {
  const r = record(v);
  if (r.trades !== undefined) check(integer(r.trades));
  check(
    integer(r.rank) &&
      BigInt(r.rank) > 0n &&
      username(r.username) &&
      signed(r.pct_return_bps) &&
      typeof r.is_you === "boolean",
  );
  return r as WireStanding;
}
export function validateTick(v: unknown): WireTick {
  const r = record(v);
  check(
    integer(r.version) &&
      integer(r.cash) &&
      integer(r.coins) &&
      BigInt(r.coins) > 0n &&
      time(r.at),
  );
  return r as WireTick;
}
function seasonNumber(v: unknown) {
  if (v !== undefined)
    check(v === null || (typeof v === "number" && Number.isInteger(v)));
}
function season(v: unknown) {
  const s = record(v);
  check(
    integer(s.id) &&
      time(s.starts_at) &&
      time(s.ends_at) &&
      ["open", "closed", "halted", "pending", "none"].includes(s.status),
  );
  seasonNumber(s.number);
  return s;
}
export function validateSnapshot(v: unknown): SnapshotResponse {
  const r = record(v),
    s = record(r.snapshot),
    p = record(s.player),
    rules = record(s.rules);
  check(
    integer(s.version) &&
      time(s.server_time) &&
      username(p.username) &&
      typeof p.in_season === "boolean",
  );
  for (const key of [
    "cash",
    "start_cash",
    "net_worth",
    "rank",
    "last_receipt_id",
  ])
    check(nullable(p[key], integer));
  check(nullable(p.pct_return_bps, signed));
  if (p.in_season)
    for (const key of ["cash", "net_worth", "pct_return_bps"])
      check(p[key] !== null);
  for (const key of ["fee_bps", "min_trade_cash", "max_trade_pct_bps"])
    check(integer(rules[key]));
  if (rules.max_trade_floor_cash !== undefined) check(integer(rules.max_trade_floor_cash));
  if (s.season !== null) season(s.season);
  check(
    Array.isArray(s.tickers) &&
      Array.isArray(s.holdings) &&
      Array.isArray(r.leaderboard) &&
      Array.isArray(r.seasons),
  );
  const ids = new Set();
  for (const t of s.tickers) {
    check(
      integer(t.id) &&
        !ids.has(t.id) &&
        typeof t.symbol === "string" &&
        /^[A-Z0-9_]{1,20}$/.test(t.symbol) &&
        typeof t.name === "string" &&
        !/[@\u0000-\u001f]/.test(t.name),
    );
    ids.add(t.id);
    check(signed(t.change_bps));
    if (t.paused_until != null) check(time(t.paused_until));
    for (const key of [
      "pool_cash",
      "pool_coins",
      "price_e8",
      "max_trade_cash",
      "seed_cash",
      "seed_coins",
    ])
      check(integer(t[key]));
  }
  for (const h of s.holdings) {
    check(
      integer(h.ticker_id) && integer(h.coins) && integer(h.liquidation_value),
    );
    if (h.sellable_at != null) check(time(h.sellable_at));
  }
  r.leaderboard.forEach(validateStanding);
  r.seasons.forEach(season);
  return r as SnapshotResponse;
}
export function validateMarket(v: unknown): WireMarket {
  const r = { ...record(v) };
  check(integer(r.version) && typeof r.changed === "boolean");
  if (r.season !== null) {
    const s = record(r.season);
    check(
      integer(s.id) &&
        ["open", "closed", "halted", "pending", "none"].includes(s.status),
    );
    seasonNumber(s.number);
  }
  if (r.server_time !== undefined) check(time(r.server_time));
  // The server tunes these in its config; accept its whole allowed range rather than a fixed list.
  // Optional presentation/cadence metadata must not discard valid balances or prices.
  // Keep financial fields and restriction timestamps strict below.
  if (r.poll_ms !== undefined && !(Number.isInteger(r.poll_ms) && r.poll_ms >= 3000 && r.poll_ms <= 120000)) r.poll_ms = 60000;
  if (r.regime !== undefined && !["active", "after_hours", "quiet"].includes(r.regime)) delete r.regime;
  if (r.changed) {
    check(Array.isArray(r.pools) && Array.isArray(r.ticks) && typeof r.ticks_truncated === "boolean");
    for (const p of r.pools) check(integer(p.ticker_id) && integer(p.cash) && BigInt(p.cash) > 0n && integer(p.coins) && BigInt(p.coins) > 0n && (p.paused_until == null || time(p.paused_until)));
    for (const t of r.ticks) { validateTick(t); check(integer(t.ticker_id)); if (t.catchup !== undefined) check(typeof t.catchup === "boolean"); }
    if (r.me !== undefined && r.me !== null) {
      const me = record(r.me);
      check(integer(me.cash) && nullable(me.last_receipt_id, integer) && Array.isArray(me.holdings));
      me.holdings.forEach((h: any) => check(integer(h.ticker_id) && integer(h.coins) && (h.sellable_at == null || time(h.sellable_at))));
    }
  }
  if (r.catchup !== undefined && r.catchup !== null) {
    const c = r.catchup;
    if (!c || typeof c !== "object" || !integer(c.step_no) || !Array.isArray(c.moves) ||
      !c.moves.every((m: any) => m && integer(m.ticker_id) && Number.isInteger(m.bps) && m.bps > -10000 && m.bps <= 1000000)) delete r.catchup;
  }
  if (r.events !== undefined) r.events = marketEvents(r.events);
  return r as WireMarket;
}
/** Big-move flags are presentation only: a malformed list or entry is dropped, never a reason to reject the poll. */
export function marketEvents(v: unknown): WireMarketEvent[] {
  if (!Array.isArray(v)) return [];
  const events: WireMarketEvent[] = [];
  for (const e of v.slice(0, 100)) {
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    if (!integer(e.ticker_id) || (e.phase !== "warning" && e.phase !== "active") || !time(e.until)) continue;
    events.push({ ticker_id: e.ticker_id, phase: e.phase, until: e.until });
  }
  return events;
}
export function validateChart(v: unknown): WireChart {
  const c = record(v);
  check(integer(c.ticker_id) && [10,30,60,1440,10080].includes(c.minutes) && Number.isInteger(c.bucket_seconds) && c.bucket_seconds > 0 && time(c.from) && time(c.to) && integer(c.market_version) && Array.isArray(c.points) && c.points.length <= 242);
  let last = -1n, at = -Infinity;
  for (const p of c.points) {
    check(time(p.t) && integer(p.version) && integer(p.price_e8));
    if (p.catchup !== undefined) check(typeof p.catchup === "boolean");
    check(BigInt(p.version) > last && BigInt(p.version) <= BigInt(c.market_version) && Date.parse(p.t) >= at && Date.parse(p.t) <= Date.parse(c.to));
    last = BigInt(p.version); at = Date.parse(p.t);
  }
  return c as WireChart;
}
export function validateProfileWire(v: unknown): WireProfile {
  const p = record(v),
    c = record(p.current);
  check(
    username(p.username) &&
      typeof c.ranked === "boolean" &&
      nullable(c.rank, integer) &&
      nullable(c.pct_return_bps, signed) &&
      integer(c.players) &&
      Array.isArray(p.history),
  );
  if (c.season !== null) season(c.season);
  if (c.ranked) check(c.rank !== null && c.pct_return_bps !== null);
  for (const h of p.history)
    check(
      integer(h.season_id) &&
        integer(h.rank) &&
        signed(h.pct_return_bps) &&
        integer(h.players) &&
        time(h.starts_at) &&
        time(h.ends_at),
    );
  for (const h of p.history) seasonNumber(h.number);
  return p as WireProfile;
}
export function validateTrade(v: unknown): WireTrade {
  const t = record(v);
  for (const k of [
    "receipt_id",
    "ticker_id",
    "gross_cash",
    "fee",
    "net_cash",
    "coins",
  ])
    check(integer(t[k]));
  check(["buy", "sell"].includes(t.side) && time(t.executed_at));
  return t as WireTrade;
}
export function validateQuote(v: unknown): WireQuote {
  const q = record(v);
  check(typeof q.ok === "boolean" && typeof q.code === "string");
  if (q.ok) {
    for (const k of [
      "season_id",
      "ticker_id",
      "amount",
      "gross_cash",
      "fee",
      "net_cash",
      "coins",
      "pool_cash",
      "pool_coins",
    ])
      check(integer(q[k]));
    check(["buy", "sell"].includes(q.side) && time(q.quoted_at));
  }
  return q as WireQuote;
}
export function validateExecution(v: unknown): WireExecution {
  const e = validateTrade(v) as WireExecution;
  for (const k of [
    "season_id",
    "wallet_cash",
    "holding_coins",
    "pool_cash",
    "pool_coins",
  ] as const)
    check(integer(e[k]));
  return e;
}
export async function wireRequest(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  trade = false,
  transport: typeof fetch = (input, init) => fetch(input, init),
): Promise<Record<string, any>> {
  let response: Response;
  try {
    response = await transport(`/api/xtal/${path}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers:
        body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    });
  } catch {
    throw new WireError(trade ? "OUTCOME_UNKNOWN" : "UNAVAILABLE");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401) throw new WireError("SESSION_EXPIRED");
    if (trade && response.status >= 500) throw new WireError("OUTCOME_UNKNOWN");
    throw new WireError(
      typeof data?.error?.code === "string" ? data.error.code : "UNAVAILABLE",
    );
  }
  if (!data || data.v !== 1)
    throw new WireError(trade ? "OUTCOME_UNKNOWN" : "UNAVAILABLE");
  return record(data);
}
export const liveApi = {
  chart: async (id: string, minutes: number, signal?: AbortSignal) => {
    const result = validateChart((await wireRequest(`chart?ticker=${encodeURIComponent(id)}&minutes=${minutes}`, undefined, signal)).chart);
    check(result.ticker_id === id && result.minutes === minutes);
    return result;
  },
  snapshot: async (signal?: AbortSignal) =>
    validateSnapshot(await wireRequest("snapshot", undefined, signal)),
  profile: async (signal?: AbortSignal) =>
    validateProfileWire(
      (await wireRequest("profile", undefined, signal)).profile,
    ),
  market: async (since: string, signal?: AbortSignal) =>
    validateMarket(
      (
        await wireRequest(
          `market?since=${encodeURIComponent(since)}`,
          undefined,
          signal,
        )
      ).market,
    ),
  ticks: async (id: string, after = "0", signal?: AbortSignal) => {
    const r = await wireRequest(
      `ticks?ticker=${encodeURIComponent(id)}&after=${encodeURIComponent(after)}`,
      undefined,
      signal,
    );
    check(Array.isArray(r.ticks));
    return r.ticks.map(validateTick);
  },
  // Usernames on the leaderboard who are online right now (green dot).
  online: async (signal?: AbortSignal) => {
    const r = await wireRequest("online", undefined, signal);
    check(Array.isArray(r.online) && r.online.every((u: unknown) => typeof u === "string" && /^[a-z0-9_]{1,40}$/.test(u)));
    return new Set<string>(r.online as string[]);
  },
  leaderboard: async (id: string, signal?: AbortSignal, sort: "return" | "trades" = "return") => {
    const r = await wireRequest(
      `leaderboard?season=${encodeURIComponent(id)}&sort=${sort}`,
      undefined,
      signal,
    );
    check(Array.isArray(r.leaderboard));
    return r.leaderboard.map(validateStanding);
  },
  trades: async (id?: string, signal?: AbortSignal) => {
    const r = await wireRequest(
      id ? `trades?season=${encodeURIComponent(id)}` : "trades",
      undefined,
      signal,
    );
    check(Array.isArray(r.trades));
    return r.trades.map(validateTrade);
  },
  quote: async (intent: Intent, signal?: AbortSignal) =>
    validateQuote((await wireRequest("quote", intent, signal)).quote),
  trade: async (intent: Intent, requestId?: string) => {
    const r = await wireRequest("trade", requestId ? { ...intent, requestId } : intent, undefined, true);
    try {
      const execution = validateExecution(r.execution);
      if (
        execution.ticker_id !== intent.tickerId ||
        execution.side !== intent.side
      )
        throw new WireError("OUTCOME_UNKNOWN");
      return execution;
    } catch {
      throw new WireError("OUTCOME_UNKNOWN");
    }
  },
  resolveTrade: async (requestId: string): Promise<{ status: "executed"; execution: WireExecution } | { status: "not_executed" }> => {
    const r = await wireRequest("trade/resolve", { requestId });
    const resolution = r.resolution as Record<string, unknown> | null;
    check(resolution !== null && typeof resolution === "object");
    if (resolution!.status === "not_executed") return { status: "not_executed" };
    check(resolution!.status === "executed");
    return { status: "executed", execution: validateExecution(resolution!.execution) };
  },
  signOut: async () => {
    const r = await wireRequest("sign-out", {});
    check(r.signedOut === true);
  },
};
export function handleSession(error: unknown, next?: "/profile" | "/settings" | "/friends") {
  if (error instanceof WireError && error.code === "SESSION_EXPIRED") {
    window.location.replace(next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in");
    return true;
  }
  return false;
}
