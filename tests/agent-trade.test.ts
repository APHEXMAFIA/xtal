import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { SupabaseClient } from "@supabase/supabase-js";
import { POST as quote } from "../app/api/agent/quote/route";
import { GET as market } from "../app/api/agent/market/route";
import { POST as trade } from "../app/api/agent/trade/route";
import { GET as trades } from "../app/api/agent/trades/route";
import { GET as wallet } from "../app/api/agent/wallet/route";

// The agent API must never report a refused order as a fill, never report a possibly committed trade as a
// rejection, and never send raw database text to the client. The server_agent_* functions exist only in
// production, so PostgREST is faked at fetch: the routes and supabase-js are real, no database is involved.
const AGENT = { id: "k1", user_id: "u1", label: "Test", can_trade: true, max_trade_cash: "1000" };
const RECEIPT = { id: "42", side: "buy", cash: "500", coins: "1230000" };
const RAW = 'relation "xtal_private.secret_table" does not exist';

const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };
let calls: { fn: string; args: Record<string, unknown> }[] = [];

type Reply = () => Response | Promise<Response>;
const json = (status: number, body: unknown): Reply => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const dbError = (code: string, message: string, status = 400) => json(status, { code, message, details: RAW, hint: null });
const raised = (code: string) => dbError("XT400", code);

/** Answers key authentication itself and gives every other database call `reply`. */
function database(reply: Reply) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    assert.equal(url.host, "127.0.0.1:9", "tests must not reach a real database");
    const fn = url.pathname.split("/").pop()!;
    if (fn === "server_agent_auth") return json(200, AGENT)();
    calls.push({ fn, args: JSON.parse(String(init?.body)) });
    return reply();
  }) as typeof fetch;
}

beforeEach(() => {
  calls = [];
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9";
  process.env.SUPABASE_SECRET_KEY = "dummy";
});
afterEach(() => {
  mock.restoreAll();
  globalThis.fetch = realFetch;
  process.env = { ...savedEnv };
});

const headers = { authorization: `Bearer xtal_${"a".repeat(48)}`, "content-type": "application/json" };
const post = (path: string) =>
  new Request(`http://localhost/api/agent/${path}`, {
    method: "POST", headers, body: JSON.stringify({ ticker_id: "7", side: "buy", amount: "500", min_out: "1" }),
  });
const get = (path: string) => new Request(`http://localhost/api/agent/${path}`, { headers });
const read = async (r: Response) => ({ status: r.status, body: await r.json() });

test("a normal fill is 200 with the receipt, and the key's cap is passed to the database", async () => {
  database(json(200, RECEIPT));
  assert.deepEqual(await read(await trade(post("trade"))), { status: 200, body: { ok: true, result: RECEIPT } });
  assert.deepEqual(calls, [{
    fn: "server_agent_trade",
    args: { p_user_id: "u1", p_ticker_id: "7", p_side: "buy", p_amount: "500", p_min_out: "1", p_max_trade_cash: "1000" },
  }]);
});

test("an order above the key's cap is a 409 failure, not a fill", async () => {
  database(json(200, { ok: false, code: "ABOVE_KEY_LIMIT", max_trade_cash: "1000" }));
  assert.deepEqual(await read(await trade(post("trade"))), {
    status: 409, body: { ok: false, code: "ABOVE_KEY_LIMIT", max_trade_cash: "1000" },
  });
});

test("any other returned refusal is a failure too, and only known codes are passed on", async () => {
  database(json(200, { ok: false, code: "SLIPPAGE" }));
  assert.deepEqual(await read(await trade(post("trade"))), { status: 409, body: { ok: false, code: "SLIPPAGE" } });
  database(json(200, { ok: false, code: RAW }));
  assert.deepEqual(await read(await trade(post("trade"))), { status: 409, body: { ok: false, code: "TRADE_REJECTED" } });
});

test("a business rejection is definite and keeps its own code", async () => {
  const cases: [string, number, string][] = [
    ["INSUFFICIENT_CASH", 409, "INSUFFICIENT_CASH"],
    ["TICKER_PAUSED", 409, "TICKER_PAUSED"],
    ["NOT_A_PLAYER", 403, "NOT_A_PLAYER"],
    ["ACCOUNT_SUSPENDED", 403, "ACCOUNT_SUSPENDED"],
    ["SOME_FUTURE_RULE", 409, "TRADE_REJECTED"],
  ];
  for (const [message, status, code] of cases) {
    database(raised(message));
    assert.deepEqual(await read(await trade(post("trade"))), { status, body: { ok: false, code } }, message);
  }
});

test("a timeout, lost connection, unexpected error or empty answer is OUTCOME_UNKNOWN and is not retried", async () => {
  const cases: Record<string, Reply> = {
    "statement timeout": dbError("57014", "canceling statement due to statement timeout", 500),
    "connection failure": dbError("08006", "connection failure", 503),
    "internal error": dbError("42P01", RAW, 404),
    "gateway page": () => new Response("<html>504 Gateway Time-out</html>", { status: 504 }),
    "lost connection": () => { throw new TypeError("fetch failed"); },
    "empty answer": json(200, null),
  };
  for (const [name, reply] of Object.entries(cases)) {
    calls = [];
    database(reply);
    assert.deepEqual(await read(await trade(post("trade"))), { status: 503, body: { ok: false, code: "OUTCOME_UNKNOWN" } }, name);
    assert.equal(calls.length, 1, name);
  }
});

test("a thrown RPC call is OUTCOME_UNKNOWN", async () => {
  database(json(200, RECEIPT));
  const rpc = SupabaseClient.prototype.rpc;
  mock.method(SupabaseClient.prototype, "rpc", function (this: SupabaseClient, ...args: Parameters<typeof rpc>) {
    if (args[0] === "server_agent_trade") throw new Error(RAW);
    return rpc.apply(this, args);
  });
  assert.deepEqual(await read(await trade(post("trade"))), { status: 503, body: { ok: false, code: "OUTCOME_UNKNOWN" } });
});

test("the other agent routes return known codes and never raw database text", async () => {
  const routes: [string, () => Promise<Response>, number, string][] = [
    ["quote", () => quote(post("quote")), 400, "QUOTE_FAILED"],
    ["wallet", () => wallet(get("wallet")), 500, "UNAVAILABLE"],
    ["market", () => market(get("market")), 500, "UNAVAILABLE"],
    ["trades", () => trades(get("trades")), 500, "UNAVAILABLE"],
  ];
  for (const [name, call, status, code] of routes) {
    database(dbError("42P01", RAW, 404));
    assert.deepEqual(await read(await call()), { status, body: { ok: false, code } }, name);
    database(raised("NOT_A_PLAYER"));
    assert.deepEqual(await read(await call()), { status: 403, body: { ok: false, code: "NOT_A_PLAYER" } }, name);
  }
});
