import test from "node:test";
import assert from "node:assert/strict";
import { heldNotice, holdLabel, readNotices } from "../lib/notices";

test("notices: malformed entries are dropped; hold is clamped to 0..60; paragraphs only when all strings", () => {
  const list = readNotices([
    { id: "1", title: "A", body: "b", at: "2026-11-03T22:00:00Z" },
    { id: "2", title: "School", body: "short", at: "2026-11-03T21:00:00Z", holdSeconds: 15, paragraphs: ["p1", "p2"] },
    { id: "3", title: "Big", body: "x", at: "2026-11-03T23:00:00Z", holdSeconds: 999, paragraphs: ["ok", 5] },
    { id: 4, title: "bad id", body: "x" }, null, "nope",
  ]);
  assert.deepEqual(list.map((n) => [n.id, n.holdSeconds, n.paragraphs]), [["1", 0, null], ["2", 15, ["p1", "p2"]], ["3", 60, null]]);
  assert.deepEqual(readNotices({}), []);
});

test("the oldest held notice is shown first, and the button counts down then unlocks", () => {
  const list = readNotices([
    { id: "late", title: "L", body: "b", at: "2026-11-03T23:00:00Z", holdSeconds: 5 },
    { id: "plain", title: "P", body: "b", at: "2026-11-03T20:00:00Z" },
    { id: "early", title: "E", body: "b", at: "2026-11-03T21:00:00Z", holdSeconds: 15 },
  ]);
  assert.equal(heldNotice(list)?.id, "early");
  assert.equal(heldNotice(readNotices([{ id: "p", title: "P", body: "b", at: "" }])), null);
  assert.equal(holdLabel(15), "Continue in 15");
  assert.equal(holdLabel(1), "Continue in 1");
  assert.equal(holdLabel(0), "I understand");
});
