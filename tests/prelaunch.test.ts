import assert from "node:assert/strict";
import { test } from "node:test";
import { BETA_END_INSTANT, countdownParts, LAUNCH_INSTANT } from "../lib/prelaunch";

test("launch instant is November 2 at 7 AM Pacific after the DST transition", () => {
  const date = new Date(LAUNCH_INSTANT);
  assert.equal(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", dateStyle: "short", timeStyle: "short" }).format(date), "11/2/26, 7:00 AM");
});

test("beta closes Sunday at 6 PM Pacific, before Monday's opening", () => {
  const betaEnd = new Date(BETA_END_INSTANT);
  assert.equal(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", dateStyle: "short", timeStyle: "short" }).format(betaEnd), "11/1/26, 6:00 PM");
  assert.ok(betaEnd.getTime() < Date.parse(LAUNCH_INSTANT));
});

test("countdown counts down and never becomes negative", () => {
  const target = Date.parse(LAUNCH_INSTANT);
  assert.deepEqual(countdownParts(target - 90061000, target), { days: 1, hours: 1, minutes: 1, seconds: 1 });
  assert.deepEqual(countdownParts(target + 1000, target), { days: 0, hours: 0, minutes: 0, seconds: 0 });
});
