import test from "node:test";
import assert from "node:assert/strict";
import { PendingTradeStore, type TradeLock } from "../lib/pending-trade";
import { WireError } from "../lib/wire-api";
import type { WireExecution } from "../lib/wire";
const intent = { tickerId: "1", side: "buy" as const, amount: "500", minOut: "300000" };
const execution = { receipt_id: "7" } as WireExecution;
function world() {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } };
  let serial: Promise<unknown> = Promise.resolve();
  const lock: TradeLock = (name, action) => { const next = serial.then(action, action); serial = next.catch(() => {}); return next; };
  const create = (account = "orbit_test") => new PendingTradeStore(account, storage, lock);
  return { values, storage, lock, create };
}
test("durable intent exists before POST; direct confirmed success clears only that record", async () => {
  const w = world(), store = w.create();
  const result = await store.send("2", "6", intent, async sent => {
    const saved = w.create().read();
    assert.equal(saved?.intent.tickerId, intent.tickerId);
    assert.equal(saved?.intent.side, intent.side);
    assert.equal(saved?.intent.amount, intent.amount);
    assert.equal(saved?.intent.minOut, intent.minOut);
    assert.equal(sent.requestId, saved?.requestId);
    assert.match(sent.requestId ?? "", /^[0-9a-f-]{36}$/);
    return execution;
  });
  assert.equal(result.execution, execution);
  assert.equal(result.replayed, false);
  assert.equal(store.read(), null);
});
test("independent instances serialize claims; unknown result survives reload and season change", async () => {
  const w = world(), a = w.create(), b = w.create();
  let finish!: () => void, entered!: () => void, posts = 0;
  const started = new Promise<void>(r => entered = r);
  const first = a.send("2", "6", intent, async () => {
    posts++; entered(); await new Promise<void>(r => finish = r); throw new WireError("OUTCOME_UNKNOWN");
  });
  await started;
  await assert.rejects(b.send("2", "6", intent, async () => { posts++; return execution; }), (e: unknown) => e instanceof WireError && e.code === "ORDER_BLOCKED");
  finish(); await assert.rejects(first);
  assert.equal(posts, 1);
  assert.equal(w.create().read()?.phase, "unknown");
  await assert.rejects(w.create().send("3", "999", intent, async () => { posts++; return execution; }));
  assert.equal(posts, 1);
  assert.equal(w.create("other_test").read(), null);
});
test("definite rejected orders release the guard; ambiguous errors do not", async () => {
  for (const code of ["SELL_COOLDOWN", "TICKER_PAUSED", "SLIPPAGE", "INSUFFICIENT_CASH", "SESSION_EXPIRED", "ACCOUNT_SUSPENDED", "TRADE_REJECTED"]) {
    const s = world().create();
    await assert.rejects(s.send("2", null, intent, async () => { throw new WireError(code); }));
    assert.equal(s.read(), null, code);
  }
  const s = world().create();
  await assert.rejects(s.send("2", null, intent, async () => { throw Error("response lost"); }));
  assert.equal(s.read()?.phase, "unknown");
});
test("blocked, corrupt or unwritable storage prevents POST", async () => {
  const w = world(); let posts = 0;
  const post = async () => { posts++; return execution; };
  w.storage.setItem(w.create().key, "corrupt");
  await assert.rejects(w.create().send("2", null, intent, post));
  w.values.clear();
  for (const storage of [
    { ...w.storage, getItem: () => { throw Error("blocked"); } },
    { ...w.storage, setItem: () => { throw Error("full"); } },
  ]) await assert.rejects(new PendingTradeStore("orbit_test", storage, w.lock).send("2", null, intent, post));
  assert.equal(posts, 0);
});
