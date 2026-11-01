import type { Intent, WireExecution } from "./wire";
import { WireError } from "./wire-api";

// Write-ahead guard, NOT server idempotency. Records never expire automatically.
// An unrelated receipt cannot clear one. No new field is sent to the server.
export type PendingTrade = { v: 1; id: string; season: string; baseline: string | null;
  intent: Intent; createdAt: string; phase: "pending" | "unknown" };
export type TradeLock = <T>(name: string, action: () => Promise<T>) => Promise<T>;
const definite = new Set(["SESSION_EXPIRED", "ACCOUNT_SUSPENDED", "NOT_A_PLAYER", "INVALID_AMOUNT", "INVALID_SIDE",
  "BELOW_MINIMUM", "ABOVE_MAXIMUM", "ZERO_OUTPUT", "INSUFFICIENT_CASH", "INSUFFICIENT_HOLDINGS",
  "TICKER_UNAVAILABLE", "SEASON_CLOSED", "TRADING_HALTED", "RATE_LIMITED", "SLIPPAGE", "TICKER_PAUSED", "SELL_COOLDOWN", "TRADE_REJECTED"]);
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
      if (p.v !== 1 || typeof p.id !== "string" || !p.id || !atoms(p.season) ||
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
    post: (intent: Intent) => Promise<WireExecution>): Promise<WireExecution> {
    let record: PendingTrade;
    try {
      record = await this.lock(this.key, async () => {
        if (this.read()) throw new WireError("ORDER_BLOCKED");
        const p: PendingTrade = { v: 1, id: this.id(), season, baseline, intent: { ...intent },
          createdAt: new Date().toISOString(), phase: "pending" };
        this.save(p);
        return p;
      });
    } catch (e) { this.changed(); throw e instanceof WireError ? e : new WireError("ORDER_STORAGE_UNAVAILABLE"); }
    try {
      const result = await post(intent);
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
