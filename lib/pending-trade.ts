import type { Intent, WireExecution } from "./wire";
import { WireError } from "./wire-api";

// Version 1 records predate server request identities and must remain locked for manual review.
// Version 2 records are persisted before posting and resolved by their server request identity.
export type PendingTrade = { v: 1 | 2; id: string; season: string; baseline: string | null;
  intent: Intent; createdAt: string; phase: "pending" | "unknown" };
export type TradeLock = <T>(name: string, action: () => Promise<T>) => Promise<T>;
const definite = new Set(["SESSION_EXPIRED", "ACCOUNT_SUSPENDED", "NOT_A_PLAYER", "INVALID_AMOUNT", "INVALID_SIDE",
  "BELOW_MINIMUM", "ABOVE_MAXIMUM", "ZERO_OUTPUT", "INSUFFICIENT_CASH", "INSUFFICIENT_HOLDINGS",
  "TICKER_UNAVAILABLE", "SEASON_CLOSED", "TRADING_HALTED", "MARKET_CLOSED", "RATE_LIMITED", "SLIPPAGE", "TICKER_PAUSED", "SELL_COOLDOWN", "TRADE_REJECTED"]);
const atoms = (v: unknown) => typeof v === "string" && /^\d{1,19}$/.test(v);
export const pendingTradeKey = (account: string) => `xtal:pending-trade:v1:${encodeURIComponent(account)}`;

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
      if (![1, 2].includes(p.v) || typeof p.id !== "string" || !p.id || !atoms(p.season) ||
        !(p.baseline === null || atoms(p.baseline)) || !["pending", "unknown"].includes(p.phase) ||
        typeof p.createdAt !== "string" || !Number.isFinite(Date.parse(p.createdAt)) || !p.intent ||
        !atoms(p.intent.tickerId) || !atoms(p.intent.amount) || !["buy", "sell"].includes(p.intent.side) ||
        (p.intent.minOut !== undefined && !atoms(p.intent.minOut))) throw Error();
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
  async send(season: string, baseline: string | null, intent: Intent,
    post: (intent: Intent, requestId: string) => Promise<WireExecution>): Promise<WireExecution> {
    let record: PendingTrade;
    try {
      record = await this.lock(this.key, async () => {
        if (this.read()) throw new WireError("ORDER_BLOCKED");
        const p: PendingTrade = { v: 2, id: this.id(), season, baseline, intent: { ...intent },
          createdAt: new Date().toISOString(), phase: "pending" };
        this.save(p);
        return p;
      });
    } catch (e) { this.changed(); throw e instanceof WireError ? e : new WireError("ORDER_STORAGE_UNAVAILABLE"); }
    try {
      const result = await post(intent, record.id);
      await this.settle(record.id);
      return result;
    } catch (e) {
      if (e instanceof WireError && definite.has(e.code)) {
        try { await this.settle(record.id); } catch { throw new WireError("OUTCOME_UNKNOWN"); }
        throw e;
      }
      try {
        await this.lock(this.key, async () => {
          if (this.read()?.id === record.id) this.save({ ...record, phase: "unknown" });
        });
      } catch { this.changed(); }
      throw new WireError("OUTCOME_UNKNOWN");
    }
  }
  async resolve(resolve: (requestId: string) => Promise<{ status: "executed"; execution: WireExecution } | { status: "not_executed" }>) {
    const record = this.read();
    if (!record || record.v !== 2) throw new WireError("ORDER_BLOCKED");
    const result = await resolve(record.id);
    if (result.status === "executed" && (result.execution.ticker_id !== record.intent.tickerId || result.execution.side !== record.intent.side))
      throw new WireError("OUTCOME_UNKNOWN");
    await this.settle(record.id);
    return result;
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
