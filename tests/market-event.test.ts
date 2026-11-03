import { test } from "node:test";
import assert from "node:assert/strict";
import { readMarketEvent } from "../lib/market-event";
const start = Date.parse("2026-11-03T06:00:00Z");
const event = {
  symbol: "LOSI",
  target: "50.00",
  startsAt: new Date(start).toISOString(),
  endsAt: new Date(start + 900_000).toISOString(),
};
test("event disclosure accepts only the approved target and fifteen-minute window, and expires locally", () => {
  assert.deepEqual(readMarketEvent(event, start), event);
  assert.equal(readMarketEvent(event, start + 900_000), null);
  for (const x of [
    null,
    {},
    { ...event, symbol: "OTHER" },
    { ...event, target: "25.00" },
    { ...event, endsAt: "invalid" },
    { ...event, endsAt: new Date(start + 3600_000).toISOString() },
  ])
    assert.equal(readMarketEvent(x, start), null);
  assert.deepEqual(
    readMarketEvent({ ...event, internal: "never forward" }, start),
    event,
  );
});
