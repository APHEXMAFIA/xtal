import test from "node:test";
import assert from "node:assert/strict";
import { readJson } from "../lib/server/http";

test("JSON requests are bounded in bytes while reading", async () => {
  const request = (body: string) => new Request("http://localhost/", { method: "POST", headers: { "content-type": "application/json" }, body });
  assert.deepEqual(await readJson(request('{"ok":true}')), { ok: true });
  assert.equal(await readJson(request(JSON.stringify({ value: "a".repeat(4096) }))), null);
  assert.equal(await readJson(request(JSON.stringify({ value: "é".repeat(2050) }))), null);
  assert.equal(await readJson(request("{")), null);
});
