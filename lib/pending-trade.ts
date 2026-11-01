import type { Intent, TradeReceipt, TradeResolution, WireExecution } from "./wire";
import { WireError } from "./wire-api";

// One request id per attempt, written down before the order is sent. A retry of that
// attempt reuses the id. An unknown outcome is settled with /trade/resolve, not a new order.
export type PendingTrade = {
  v: 1;
  id: string;
  requestId?: string;
  season: string;
  baseline: string | null;
  intent: Intent;
  createdAt: string;
  phase: "pending" | "unknown";
};
export type TradeLock = <T>(name: string, action: () => Promise<T>) => Promise<T>;
export type TradePoster = (intent: Intent) => Promise<TradeReceipt | WireExecution>;
export type TradeResolver = (requestId: string) => Promise<TradeResolution>;
const definite = new Set(["SESSION_EXPIRED", "ACCOUNT_SUSPENDED", "NOT_A_PLAYER", "INVALID_AMOUNT", "INVALID_SIDE",
  "BELOW_MINIMUM", "ABOVE_MAXIMUM", "ZERO_OUTPUT", "INSUFFICIENT_CASH", "INSUFFICIENT_HOLDINGS",
  "TICKER_UNAVAILABLE", "SEASON_CLOSED", "TRADING_HALTED", "RATE_LIMITED", "SLIPPAGE", "TICKER_PAUSED", "SELL_COOLDOWN", "TRADE_REJECTED",
  "INVALID_REQUEST_ID", "REQUEST_ID_REUSED", "REQUEST_ABANDONED"]);
const atoms = (v: unknown) => typeof v === "string" && /^\d{1,19}$/.test(v);
const uuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const RESOLVE_ATTEMPTS = 3;
const RESOLVE_BACKOFF_MS = [200, 400];
const posting = new Set<string>();
export const tradePostInFlight = (id: string) => posting.has(id);
export const pendingTradeKey = (account: string) => `xtal:pending-trade:v1:${encodeURIComponent(account)}`;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function sameIntent(record: PendingTrade, season: string, intent: Intent) {
  return record.season === season && record.intent.tickerId === intent.tickerId && record.intent.side === intent.side
    && record.intent.amount === intent.amount && (record.intent.minOut ?? undefined) === (intent.minOut ?? undefined);
}

function asReceipt(value: TradeReceipt | WireExecution): TradeReceipt {
  if (value && typeof value === "object" && "execution" in value && "replayed" in value) return value;
  return { execution: value as WireExecution, replayed: false };
}

async function resolveTradeRequest(requestId: string, resolve: TradeResolver, sleep: (ms: number) => Promise<void>): Promise<TradeResolution> {
  let last: unknown;
  for (let attempt = 0; attempt < RESOLVE_ATTEMPTS; attempt++) {
    try {
      const outcome = await resolve(requestId);
      if (outcome.status === "executed" || outcome.status === "not_executed") return outcome;
      last = new WireError("UNAVAILABLE");
    } catch (e) {
      last = e;
      if (!(e instanceof WireError) || e.code !== "UNAVAILABLE") throw e;
    }
    if (attempt < RESOLVE_ATTEMPTS - 1) await sleep(RESOLVE_BACKOFF_MS[attempt] ?? 400);
  }
  throw last instanceof WireError ? last : new WireError("OUTCOME_UNKNOWN");
}

export class PendingTradeStore {
  readonly key: string;
  constructor(account: string, private storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
    private lock: TradeLock, private changed: () => void = () => {}, private id: () => string = () => crypto.randomUUID()) {
    this.key = pendingTradeKey(account);
  }
  read(): PendingTrade | null {
    try {
      const raw = this.storage.getItem(this.key);
      if (raw === null) return null;
      if (raw.length > 4096) throw Error();
      const p = JSON.parse(raw);
      if (p.v !== 1 || typeof p.id !== "string" || !p.id || !atoms(p.season) ||
        !(p.baseline === null || atoms(p.baseline)) || !["pending", "unknown"].includes(p.phase) ||
        typeof p.createdAt !== "string" || !Number.isFinite(Date.parse(p.createdAt)) || !p.intent ||
        !atoms(p.intent.tickerId) || !atoms(p.intent.amount) || !["buy", "sell"].includes(p.intent.side) ||
        (p.intent.minOut !== undefined && !atoms(p.intent.minOut))) throw Error();
      if (p.requestId !== undefined && !uuid(p.requestId)) throw Error();
      if (p.intent.requestId !== undefined && (!uuid(p.intent.requestId) || (p.requestId !== undefined && p.intent.requestId.toLowerCase() !== String(p.requestId).toLowerCase()))) throw Error();
      return p;
    } catch { throw new WireError("ORDER_STORAGE_UNAVAILABLE"); }
  }
  private save(p: PendingTrade) {
    this.storage.setItem(this.key, JSON.stringify(p));
    if (this.read()?.id !== p.id) throw new WireError("ORDER_STORAGE_UNAVAILABLE");
    this.changed();
  }
  private async settle(id: string) {
    await this.lock(this.key, async () => {
      if (this.read()?.id !== id) throw new WireError("ORDER_BLOCKED");
      this.storage.removeItem(this.key);
      if (this.read() !== null) throw new WireError("ORDER_STORAGE_UNAVAILABLE");
      this.changed();
    });
  }
  private async markUnknown(record: PendingTrade) {
    if (record.phase === "unknown") return;
    try {
      await this.lock(this.key, async () => {
        const current = this.read();
        if (current?.id === record.id && current.phase !== "unknown") this.save({ ...record, phase: "unknown" });
      });
    } catch { this.changed(); }
  }
  private async conclude(record: PendingTrade, resolve: TradeResolver, sleep: (ms: number) => Promise<void>): Promise<TradeReceipt | { status: "not_executed" }> {
    await this.markUnknown(record);
    try {
      const outcome = await resolveTradeRequest(record.requestId!, resolve, sleep);
      if (outcome.status === "executed") {
        await this.settle(record.id);
        return { execution: outcome.execution, replayed: true };
      }
      await this.settle(record.id);
      return { status: "not_executed" };
    } catch (e) {
      if (e instanceof WireError && (e.code === "REQUEST_ABANDONED" || e.code === "INVALID_REQUEST_ID")) {
        try { await this.settle(record.id); } catch { throw new WireError("OUTCOME_UNKNOWN"); }
        return { status: "not_executed" };
      }
      if (e instanceof WireError && e.code === "SESSION_EXPIRED") throw e;
      throw new WireError("OUTCOME_UNKNOWN");
    }
  }
  async send(season: string, baseline: string | null, intent: Intent, post: TradePoster, resolve?: TradeResolver, sleep: (ms: number) => Promise<void> = delay): Promise<TradeReceipt> {
    let record: PendingTrade;
    let resumeOnly = false;
    try {
      record = await this.lock(this.key, async () => {
        const existing = this.read();
        if (existing) {
          if (!existing.requestId || existing.phase === "pending" || !sameIntent(existing, season, intent)) throw new WireError("ORDER_BLOCKED");
          resumeOnly = true;
          return existing;
        }
        const requestId = (intent.requestId && uuid(intent.requestId) ? intent.requestId : this.id()).toLowerCase();
        const stored: Intent = { ...intent, requestId };
        const created: PendingTrade = {
          v: 1, id: requestId, requestId, season, baseline, intent: stored,
          createdAt: new Date().toISOString(), phase: "pending",
        };
        this.save(created);
        return created;
      });
    } catch (e) { this.changed(); throw e instanceof WireError ? e : new WireError("ORDER_STORAGE_UNAVAILABLE"); }
    posting.add(record.id);
    try {
      if (!resumeOnly) {
        try {
          const result = asReceipt(await post({ ...record.intent, requestId: record.requestId }));
          await this.settle(record.id);
          return result;
        } catch (e) {
          if (e instanceof WireError && definite.has(e.code)) {
            try { await this.settle(record.id); } catch { throw new WireError("OUTCOME_UNKNOWN"); }
            throw e;
          }
          if (!record.requestId || !resolve) {
            await this.markUnknown(record);
            throw new WireError("OUTCOME_UNKNOWN");
          }
        }
      }
      if (!resolve || !record.requestId) {
        await this.markUnknown(record);
        throw new WireError("OUTCOME_UNKNOWN");
      }
      const outcome = await this.conclude(record, resolve, sleep);
      if ("status" in outcome) throw new WireError("ORDER_NOT_EXECUTED");
      return outcome;
    } finally {
      posting.delete(record.id);
    }
  }
  /** Reload path: ask what happened to an attempt this tab is not currently posting. Never places a new order. */
  async resume(resolve: TradeResolver, sleep: (ms: number) => Promise<void> = delay): Promise<TradeReceipt | { status: "not_executed" } | null> {
    const record = this.read();
    if (!record?.requestId || posting.has(record.id)) return null;
    posting.add(record.id);
    try {
      return await this.conclude(record, resolve, sleep);
    } finally {
      posting.delete(record.id);
    }
  }
}

export function browserPendingTrades(account: string) {
  if (!navigator.locks) throw new WireError("ORDER_STORAGE_UNAVAILABLE");
  async function locked<T>(name: string, action: () => Promise<T>): Promise<T> {
    return await navigator.locks.request(name, { mode: "exclusive" }, action);
  }
  return new PendingTradeStore(account, window.localStorage,
    locked,
    () => window.dispatchEvent(new Event("xtal:pending-trade")));
}
