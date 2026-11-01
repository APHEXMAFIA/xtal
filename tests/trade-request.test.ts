import test from "node:test";
import assert from "node:assert/strict";
import { PendingTradeStore, type TradeLock } from "../lib/pending-trade";
import { applyOptimisticTrade, shownAmount, type OptimisticBooks } from "../lib/trade-outcome";
import { liveApi, WireError } from "../lib/wire-api";
import { quotedIntent } from "../lib/live-display";
import type { Intent, WireExecution, WireQuote } from "../lib/wire";

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NEXT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const intent: Intent = { tickerId: "1", side: "buy", amount: "500", minOut: "300000" };
const at = "2026-11-01T20:00:00Z";
const execution: WireExecution = {
  receipt_id: "8",
  season_id: "2",
  ticker_id: "1",
  side: "buy",
  gross_cash: "1250",
  fee: "12",
  net_cash: "1238",
  coins: "500000",
  wallet_cash: "3750",
  holding_coins: "1500000",
  pool_cash: "28738",
  pool_coins: "99500000",
  executed_at: at,
};
const quote: WireQuote = {
  ok: true,
  code: "OK",
  season_id: "2",
  ticker_id: "1",
  side: "buy",
  amount: "500",
  gross_cash: "500",
  fee: "5",
  net_cash: "495",
  coins: "300000",
  pool_cash: "27500",
  pool_coins: "100000000",
  quoted_at: at,
};

function world(ids: string[] = [ID, NEXT]) {
  const values = new Map<string, string>();
  const storage = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => { values.set(k, v); },
    removeItem: (k: string) => { values.delete(k); },
  };
  let serial: Promise<unknown> = Promise.resolve();
  const lock: TradeLock = (_name, action) => {
    const next = serial.then(action, action);
    serial = next.catch(() => {});
    return next;
  };
  let n = 0;
  const store = new PendingTradeStore("orbit_test", storage, lock, () => {}, () => ids[n++]);
  return { storage, store, taken: () => n };
}

const books = (cash = "5000", holdingCoins = "1000000"): OptimisticBooks => ({
  cash, holdingCoins, tickerId: "1", receiptIds: [],
});

test("one request id is stored before the post and reused when that intent is retried", async () => {
  const w = world();
  let posts = 0;
  const sentIds: string[] = [];
  const resolved: string[] = [];
  const post = async (sent: Intent) => {
    posts++;
    sentIds.push(sent.requestId!);
    const saved = w.store.read();
    assert.equal(saved?.requestId, sent.requestId);
    assert.equal(saved?.intent.requestId, sent.requestId);
    assert.equal(sent.requestId, ID);
    throw new WireError("OUTCOME_UNKNOWN");
  };
  const resolve = async (requestId: string) => {
    resolved.push(requestId);
    throw new WireError("UNAVAILABLE");
  };
  const sleep = async () => {};
  await assert.rejects(w.store.send("2", "6", intent, post, resolve, sleep), (e: unknown) => e instanceof WireError && e.code === "OUTCOME_UNKNOWN");
  await assert.rejects(w.store.send("2", "6", intent, post, resolve, sleep), (e: unknown) => e instanceof WireError && e.code === "OUTCOME_UNKNOWN");
  assert.equal(w.taken(), 1);
  assert.deepEqual(sentIds, [ID]);
  assert.equal(posts, 1);
  assert.ok(resolved.length >= 2);
  assert.ok(resolved.every((id) => id === ID));
});

test("a second submit of an in-flight intent does not allocate an id or post again", async () => {
  const w = world();
  let posted = 0;
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((r) => { entered = r; });
  const first = w.store.send("2", null, intent, async (sent) => {
    posted++;
    assert.equal(sent.requestId, ID);
    entered();
    await new Promise<void>((r) => { release = r; });
    return { execution, replayed: false };
  });
  await started;
  await assert.rejects(
    w.store.send("2", null, intent, async () => { posted++; return { execution, replayed: false }; }),
    (e: unknown) => e instanceof WireError && e.code === "ORDER_BLOCKED",
  );
  assert.equal(posted, 1);
  assert.equal(w.taken(), 1);
  release();
  const result = await first;
  assert.equal(result.replayed, false);
  assert.equal(result.execution.receipt_id, "8");
});

test("a lost response resolves that request id and never submits a fresh trade", async () => {
  const w = world();
  let posts = 0;
  let seen = "";
  const sleeps: number[] = [];
  const result = await w.store.send("2", "6", intent, async (sent) => {
    posts++;
    seen = sent.requestId!;
    throw new TypeError("network down");
  }, async (requestId) => {
    assert.equal(requestId, seen);
    return { status: "executed", execution };
  }, async (ms) => { sleeps.push(ms); });
  assert.equal(posts, 1);
  assert.equal(w.taken(), 1);
  assert.deepEqual(sleeps, []);
  assert.equal(result.execution, execution);
  assert.equal(result.replayed, true);
  assert.equal(w.store.read(), null);
});

test("resolve retries a short backoff and then reports the stored execution", async () => {
  const w = world();
  let posts = 0;
  let attempts = 0;
  const sleeps: number[] = [];
  const result = await w.store.send("2", null, intent, async () => {
    posts++;
    throw new WireError("OUTCOME_UNKNOWN");
  }, async () => {
    attempts++;
    if (attempts < 3) throw new WireError("UNAVAILABLE");
    return { status: "executed", execution };
  }, async (ms) => { sleeps.push(ms); });
  assert.equal(posts, 1);
  assert.equal(attempts, 3);
  assert.deepEqual(sleeps, [200, 400]);
  assert.equal(result.execution.receipt_id, execution.receipt_id);
  assert.equal(w.store.read(), null);
});

test("not_executed clears the attempt and does not submit another trade", async () => {
  const w = world();
  let posts = 0;
  await assert.rejects(w.store.send("2", null, intent, async () => {
    posts++;
    throw new WireError("OUTCOME_UNKNOWN");
  }, async () => ({ status: "not_executed" }), async () => {}), (e: unknown) => e instanceof WireError && e.code === "ORDER_NOT_EXECUTED");
  assert.equal(posts, 1);
  assert.equal(w.store.read(), null);
  assert.equal(w.taken(), 1);
  const again = await w.store.send("2", null, intent, async (sent) => {
    posts++;
    assert.equal(sent.requestId, NEXT);
    return { execution, replayed: false };
  });
  assert.equal(posts, 2);
  assert.equal(again.execution, execution);
  assert.equal(again.replayed, false);
  assert.equal(w.taken(), 2);
});

test("a replayed receipt is success and an optimistic book records it once", async () => {
  const w = world();
  let posts = 0;
  const result = await w.store.send("2", null, intent, async (sent) => {
    posts++;
    assert.equal(sent.requestId, ID);
    return { execution, replayed: true };
  });
  assert.equal(posts, 1);
  assert.equal(result.replayed, true);
  const once = applyOptimisticTrade(books(), result.execution, result.replayed);
  const twice = applyOptimisticTrade(once, result.execution, true);
  assert.equal(twice, once);
  assert.deepEqual(once.receiptIds, [execution.receipt_id]);
  assert.equal(once.cash, execution.wallet_cash);
  assert.equal(once.holdingCoins, execution.holding_coins);
  assert.notEqual(once.cash, String(BigInt(execution.wallet_cash) - BigInt(execution.gross_cash)));
  assert.equal(shownAmount("5000", null, once), execution.wallet_cash);
  assert.equal(shownAmount(execution.wallet_cash, execution.receipt_id, once), execution.wallet_cash);
  assert.equal(shownAmount("3750", execution.receipt_id, twice), "3750");
});

test("quoted intent keeps the request id already chosen for the attempt", () => {
  const chosen = { ...intent, requestId: ID };
  assert.equal(quotedIntent(chosen, quote, "2").requestId, ID);
});

test("the trade client sends requestId and returns replayed without a second order", async () => {
  const original = globalThis.fetch;
  const bodies: unknown[] = [];
  globalThis.fetch = async (path, init) => {
    const url = String(path);
    assert.equal(init?.method, "POST");
    bodies.push(JSON.parse(String(init?.body)));
    if (url.endsWith("/trade/resolve")) {
      return new Response(JSON.stringify({ v: 1, resolution: { status: "executed", execution } }));
    }
    return new Response(JSON.stringify({ v: 1, execution, replayed: true }));
  };
  try {
    const receipt = await liveApi.trade({ ...intent, requestId: ID });
    assert.equal(bodies.length, 1);
    assert.equal((bodies[0] as Intent).requestId, ID);
    assert.equal(receipt.replayed, true);
    assert.equal(receipt.execution.receipt_id, "8");
    const resolved = await liveApi.resolveTrade(ID);
    assert.equal(resolved.status, "executed");
    if (resolved.status === "executed") assert.equal(resolved.execution.receipt_id, "8");
    globalThis.fetch = async () => new Response(JSON.stringify({ v: 1, resolution: { status: "not_executed" } }));
    assert.deepEqual(await liveApi.resolveTrade(ID), { status: "not_executed" });
    globalThis.fetch = async () => new Response(JSON.stringify({ v: 1, error: { code: "UNAVAILABLE" } }), { status: 503 });
    await assert.rejects(liveApi.resolveTrade(ID), (e: unknown) => e instanceof WireError && e.code === "UNAVAILABLE");
  } finally {
    globalThis.fetch = original;
  }
});
