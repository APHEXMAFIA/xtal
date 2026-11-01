import test from "node:test";
import assert from "node:assert/strict";
import { parseRequestId, tradeFailure } from "../lib/server/http";
import { WireError, messages, wireRequest } from "../lib/wire-api";

// /trade error mapping: a definite rejection must never turn into OUTCOME_UNKNOWN (which locks the
// trade box until a receipt check), and a possibly committed trade must never look like a rejection.
// The errors below have the shape supabase-js returns for PostgREST errors; backend/tests/trade-http.test.ts
// checks the same mapping against the real database through the running app.
const raised = (code: string) => ({ code: "XT400", message: code, details: null, hint: null });

async function body(r: Response) {
  return { status: r.status, body: await r.json() };
}

test("cooldown and pause are definite 409 rejections, not unknown outcomes", async () => {
  for (const code of ["SELL_COOLDOWN", "TICKER_PAUSED"]) {
    assert.deepEqual(await body(tradeFailure(raised(code))), { status: 409, body: { v: 1, error: { code } } });
  }
});

test("every business code execute_trade can raise maps to a definite response", async () => {
  // From xtal_private.launch_inner_execute_trade, public.execute_trade and evaluate_trade.
  const definite: Record<string, number> = {
    SEASON_CLOSED: 409, INVALID_SIDE: 409, INVALID_AMOUNT: 409, TICKER_UNAVAILABLE: 409, TRADING_HALTED: 409,
    TICKER_PAUSED: 409, RATE_LIMITED: 409, SELL_COOLDOWN: 409, BELOW_MINIMUM: 409, ABOVE_MAXIMUM: 409,
    ZERO_OUTPUT: 409, INSUFFICIENT_CASH: 409, INSUFFICIENT_HOLDINGS: 409, SLIPPAGE: 409,
    NOT_A_PLAYER: 403, ACCOUNT_SUSPENDED: 403, NOT_AUTHENTICATED: 401,
  };
  for (const [code, status] of Object.entries(definite)) {
    const r = await body(tradeFailure(raised(code)));
    assert.equal(r.status, status, code);
    assert.notEqual(r.body.error.code, "OUTCOME_UNKNOWN", code);
  }
});

test("a deliberate rejection with a code the site does not know yet is still definite", async () => {
  assert.deepEqual(await body(tradeFailure(raised("SOME_FUTURE_RULE"))), { status: 409, body: { v: 1, error: { code: "TRADE_REJECTED" } } });
  assert.ok(messages.TRADE_REJECTED);
});

test("anything that may have committed stays OUTCOME_UNKNOWN", async () => {
  const unknown = [
    { code: "57014", message: "canceling statement due to statement timeout" },
    { code: "40P01", message: "deadlock detected" },
    { code: "08006", message: "connection failure" },
    { code: "", message: "TypeError: fetch failed" },
    { code: "XX000", message: "ENGINE_CONSERVATION: step 1" },
    null,
  ];
  for (const e of unknown) {
    assert.deepEqual(await body(tradeFailure(e)), { status: 503, body: { v: 1, error: { code: "OUTCOME_UNKNOWN" } } }, JSON.stringify(e));
  }
});

// Client side: the trade request must surface the specific code and must not enter the receipt wait.
const respond = (status: number, payload: unknown) => async () =>
  new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });

test("client: a 409 cooldown or pause reaches the trade box as that code with its own message", async () => {
  for (const code of ["SELL_COOLDOWN", "TICKER_PAUSED", "TRADE_REJECTED"]) {
    const r = tradeFailure(raised(code === "TRADE_REJECTED" ? "SOME_FUTURE_RULE" : code));
    const payload = await r.json();
    await assert.rejects(wireRequest("trade", {}, undefined, true, respond(r.status, payload)), (e: unknown) => {
      assert.ok(e instanceof WireError);
      assert.equal(e.code, code);
      assert.equal(e.message, messages[code]);
      return true;
    });
  }
});

test("client: 503, a lost response and an unreadable body still mean OUTCOME_UNKNOWN", async () => {
  const cases: Array<() => Promise<Response>> = [
    respond(503, { v: 1, error: { code: "OUTCOME_UNKNOWN" } }),
    async () => { throw new TypeError("network"); },
    async () => new Response("not json", { status: 200 }),
    respond(502, { message: "bad gateway" }),
  ];
  for (const transport of cases) {
    await assert.rejects(wireRequest("trade", {}, undefined, true, transport), (e: unknown) => e instanceof WireError && e.code === "OUTCOME_UNKNOWN");
  }
});

test("request identity rejections are definite and keep their own codes", async () => {
  for (const code of ["REQUEST_ID_REUSED", "REQUEST_ABANDONED", "INVALID_REQUEST_ID"]) {
    assert.deepEqual(await body(tradeFailure(raised(code))), { status: 409, body: { v: 1, error: { code } } });
  }
});

test("a request id is a UUID, normalised to lower case; anything else is refused", () => {
  const id = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";
  assert.equal(parseRequestId(id), id.toLowerCase());
  for (const bad of ["", "abc", 7, null, undefined, `${id} `, id.replace(/-/g, ""), "00000000-0000-0000-0000-00000000000g"]) {
    assert.equal(parseRequestId(bad), null, String(bad));
  }
});
