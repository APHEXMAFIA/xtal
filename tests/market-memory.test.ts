import assert from "node:assert/strict";
import { test } from "node:test";
import { forgetMarket, recallMarket, rememberMarket, REMEMBER_MS } from "../lib/market-memory";
import type { SnapshotResponse } from "../lib/wire";

test("the last market is kept briefly and forgotten on sign-in or sign-out", () => {
  const data = { snapshot: {} } as SnapshotResponse;
  rememberMarket(data, {}, 1000);
  assert.equal(recallMarket(1000 + REMEMBER_MS - 1)?.data, data);
  assert.equal(recallMarket(1000 + REMEMBER_MS), null);
  forgetMarket();
  assert.equal(recallMarket(1001), null);
});
