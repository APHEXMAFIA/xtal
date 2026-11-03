// Live Friends / cash-ranking adapters: request shapes and how each server answer becomes a SocialFault.
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { liveCashLeaderboard, liveFriendsSource } from "../lib/social-live";
import { SocialFault, definiteRefusals } from "../lib/social";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const calls: { url: string; init: RequestInit }[] = [];
function answer(status: number, body: unknown) {
  calls.length = 0;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const signal = () => new AbortController().signal;
const action = { kind: "accept" as const, targetId: "6f1c2a4e-0d0b-4c3e-9b55-1f7f0d3e7a10", requestId: "0b8a6c2e-5f44-4d1a-8f0e-2b6d1c9e3a77", idempotencyKey: "a3d9e1b2-7c4f-4e8a-b5d6-9f0e1c2d3b4a" };
async function fault(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof SocialFault);
    return [e.kind, e.code ?? null];
  }
  return "NO_ERROR";
}

test("requests go to the agreed routes with the agreed bodies", async () => {
  const overview = { friends: [], incoming: [], outgoing: [], blocked: [] };
  answer(200, { v: 1, friends: overview });
  assert.deepEqual(await liveFriendsSource.read(signal()), overview);
  assert.equal(calls[0].url, "/api/xtal/friends");
  assert.equal(calls[0].init.method, "GET");
  answer(200, { v: 1, friends: overview });
  await liveFriendsSource.act(action, signal());
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), action);
  answer(200, { v: 1, result: null });
  assert.equal(await liveFriendsSource.find("bravo_two", signal()), null);
  assert.equal(calls[0].url, "/api/xtal/friends/find");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { username: "bravo_two" });
});

test("server answers map to definite or unknown faults", async () => {
  const cases: [number, unknown, unknown][] = [
    [401, { error: { code: "SESSION_EXPIRED" } }, ["session", "SESSION_EXPIRED"]],
    [409, { error: { code: "RATE_LIMITED" } }, ["rate-limit", "RATE_LIMITED"]],
    [409, { error: { code: "PLAYER_UNAVAILABLE" } }, ["conflict", "PLAYER_UNAVAILABLE"]],
    [409, { error: { code: "UNBLOCK_FIRST" } }, ["conflict", "UNBLOCK_FIRST"]],
    [409, { error: { code: "LIMIT_REACHED" } }, ["conflict", "LIMIT_REACHED"]],
    [409, { error: { code: "REQUEST_ID_REUSED" } }, ["conflict", "REQUEST_ID_REUSED"]],
    [400, { error: { code: "INVALID_REQUEST" } }, ["request", "INVALID_REQUEST"]],
    [403, { error: { code: "ACCOUNT_SUSPENDED" } }, ["unavailable", "ACCOUNT_SUSPENDED"]],
    [503, { error: { code: "UNAVAILABLE" } }, ["request", null]],
    [500, "not json", ["request", null]],
  ];
  for (const [status, body, expected] of cases) {
    answer(status, body);
    assert.deepEqual(await fault(liveFriendsSource.act(action, signal())), expected, `${status} ${JSON.stringify(body)}`);
  }
  globalThis.fetch = (async () => {
    throw new TypeError("network down");
  }) as typeof fetch;
  assert.deepEqual(await fault(liveFriendsSource.read(signal())), ["request", null], "network failure is an unknown outcome");
});

test("every definite refusal shown to players has a message; REQUEST_ID_REUSED stays an unknown outcome", () => {
  for (const code of ["PLAYER_UNAVAILABLE", "UNBLOCK_FIRST", "LIMIT_REACHED", "RATE_LIMITED", "INVALID_REQUEST"])
    assert.ok(definiteRefusals[code], code);
  assert.equal(definiteRefusals.REQUEST_ID_REUSED, undefined);
});

test("cash ranking: current season only; another season is refused, a closed gate is unavailable", async () => {
  const rows = [{ rank: "1", username: "alpha_one", cashAtoms: "5000", isYou: true }];
  answer(200, { v: 1, seasonId: "2", leaderboard: rows });
  assert.deepEqual(await liveCashLeaderboard.read("2", signal()), rows);
  assert.equal(calls[0].url, "/api/xtal/leaderboard/cash");
  await assert.rejects(liveCashLeaderboard.read("1", signal()));
  answer(409, { error: { code: "SEASON_CLOSED" } });
  assert.deepEqual(await fault(liveCashLeaderboard.read("2", signal())), ["unavailable", "SEASON_CLOSED"]);
  assert.equal(liveCashLeaderboard.history, false);
});
