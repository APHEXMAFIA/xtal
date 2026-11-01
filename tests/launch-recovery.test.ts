import test from "node:test";
import assert from "node:assert/strict";
import { validateMarket, wireRequest, WireError } from "../lib/wire-api";
import { pageFromView, pages } from "../lib/navigation";

test("definite trade restrictions preserve their codes; uncertain responses remain protected", async () => {
  for (const code of ["SELL_COOLDOWN", "TICKER_PAUSED", "TRADE_REJECTED"]) {
    await assert.rejects(wireRequest("trade", {}, undefined, true, async () =>
      Response.json({ v: 1, error: { code } }, { status: 409 })),
    (e: unknown) => e instanceof WireError && e.code === code);
    // A 5xx must remain uncertain even if its body contains a business-code string.
    await assert.rejects(wireRequest("trade", {}, undefined, true, async () =>
      Response.json({ v: 1, error: { code } }, { status: 503 })),
    (e: unknown) => e instanceof WireError && e.code === "OUTCOME_UNKNOWN");
  }
  await assert.rejects(wireRequest("trade", {}, undefined, true, async () => { throw Error("offline"); }),
    (e: unknown) => e instanceof WireError && e.code === "OUTCOME_UNKNOWN");
});

test("optional metadata fallback preserves strict account and restriction validation", () => {
  const market = { version: "2", changed: true, season: { id: "1", status: "open" },
    pools: [{ ticker_id: "1", cash: "100", coins: "1000000" }], ticks: [], ticks_truncated: false,
    me: { cash: "9007199254740993123", holdings: [], last_receipt_id: null },
    poll_ms: -10, regime: "future-label", catchup: { step_no: "1", moves: [null] } };
  const result = validateMarket(market);
  assert.equal(result.me?.cash, market.me.cash);
  assert.equal(result.poll_ms, 60000);
  assert.equal(result.regime, undefined);
  assert.equal(result.catchup, undefined);
  assert.equal(market.regime, "future-label", "validation does not mutate broadcast input");
  assert.throws(() => validateMarket({ ...market, me: { ...market.me, cash: 42 } }));
  assert.throws(() => validateMarket({ ...market, pools: [{ ...market.pools[0], paused_until: "invalid" }] }));
  assert.throws(() => validateMarket({ ...market, me: { ...market.me, holdings: [{ ticker_id: "1", coins: "1", sellable_at: "invalid" }] } }));
});

test("unfinished sections are hidden and old direct URLs recover to Market", () => {
  assert.deepEqual(pages, ["Market", "Portfolio", "Leaderboard"]);
  for (const view of ["friends", "trades"]) assert.equal(pageFromView(view), "Market");
});
