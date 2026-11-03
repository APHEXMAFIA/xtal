import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDemoFriendsSource } from "../lib/social-fixtures";
import {
  friendActionMessage,
  SocialFault,
  validateFriends,
  validateLookup,
  type FriendsOverview,
  type SocialPlayer,
} from "../lib/social";
import { validateCashRanking } from "../lib/cash-leaderboard";
import { signInDestination } from "../lib/auth-client";
import {
  readPreferences,
  writePreferences,
  preferenceKey,
} from "../lib/preferences";
const signal = () => new AbortController().signal;
test("public projections reject financial/account fields and invalid types (frontend validation only)", () => {
  const player = {
    id: "one",
    username: "sample_qa",
    rank: "1",
    returnBps: "100",
  };
  const base: FriendsOverview = {
    friends: [player],
    incoming: [],
    outgoing: [],
    blocked: [],
  };
  assert.deepEqual(validateFriends(base), base);
  for (const extra of [
    { cash: "100" },
    { holdings: [] },
    { email: "not_a_profile_field" },
    { trades: [] },
  ])
    assert.throws(
      () =>
        validateFriends({
          ...base,
          friends: [{ ...player, ...extra } as SocialPlayer],
        }),
      SocialFault,
    );
  assert.throws(
    () =>
      validateFriends({
        ...base,
        friends: [{ ...player, rank: 1 as unknown as string }],
      }),
    SocialFault,
  );
  assert.throws(
    () => validateLookup({ player, relationship: "incoming" }),
    SocialFault,
  );
});
test("a request is pending until acceptance; an idempotency replay cannot duplicate it (mock transport)", async () => {
  const source = createDemoFriendsSource({ delay: 0 }),
    lookup = await source.find("nova_qa", signal());
  assert.ok(lookup);
  const command = {
    kind: "request" as const,
    targetId: lookup.player.id,
    idempotencyKey: randomUUID(),
  };
  const first = await source.act(command, signal()),
    again = await source.act(command, signal());
  assert.deepEqual(first, again);
  assert.equal(
    first.outgoing.filter((r) => r.player.id === lookup.player.id).length,
    1,
  );
  assert.ok(!first.friends.some((p) => p.id === lookup.player.id));
  assert.equal(
    friendActionMessage("request", lookup.player.id, first),
    "Request sent.",
  );
});
test("accept, decline, cancel and remove use confirmed transport state (mock)", async () => {
  const source = createDemoFriendsSource({ delay: 0 });
  let state = await source.read(signal());
  const request = state.incoming[0];
  state = await source.act(
    {
      kind: "accept",
      targetId: request.player.id,
      requestId: request.id,
      idempotencyKey: randomUUID(),
    },
    signal(),
  );
  assert.ok(state.friends.some((p) => p.id === request.player.id));
  assert.equal(state.incoming.length, 0);
  state = await source.act(
    {
      kind: "remove",
      targetId: request.player.id,
      idempotencyKey: randomUUID(),
    },
    signal(),
  );
  assert.ok(!state.friends.some((p) => p.id === request.player.id));
  const sent = state.outgoing[0];
  state = await source.act(
    {
      kind: "cancel",
      targetId: sent.player.id,
      requestId: sent.id,
      idempotencyKey: randomUUID(),
    },
    signal(),
  );
  assert.equal(state.outgoing.length, 0);
  const other = createDemoFriendsSource({ delay: 0 }),
    pending = (await other.read(signal())).incoming[0];
  assert.equal(
    (
      await other.act(
        {
          kind: "decline",
          targetId: pending.player.id,
          requestId: pending.id,
          idempotencyKey: randomUUID(),
        },
        signal(),
      )
    ).incoming.length,
    0,
  );
});
test("crossed requests report actual friendship rather than falsely claiming a pending request (mock)", async () => {
  const source = createDemoFriendsSource({ delay: 0 }),
    pending = (await source.read(signal())).incoming[0];
  const next = await source.act(
    {
      kind: "request",
      targetId: pending.player.id,
      idempotencyKey: randomUUID(),
    },
    signal(),
  );
  assert.equal(
    friendActionMessage("request", pending.player.id, next),
    "You are friends.",
  );
});
test("block hides a friend and prevents requests; unblock restores the existing friendship without accepting new requests (mock)", async () => {
  const source = createDemoFriendsSource({ delay: 0 }),
    friend = (await source.read(signal())).friends[0];
  const blocked = validateFriends(
    await source.act(
      { kind: "block", targetId: friend.id, idempotencyKey: randomUUID() },
      signal(),
    ),
  );
  assert.ok(!blocked.friends.some((p) => p.id === friend.id));
  assert.ok(blocked.blocked.some((p) => p.id === friend.id));
  await assert.rejects(
    source.act(
      { kind: "request", targetId: friend.id, idempotencyKey: randomUUID() },
      signal(),
    ),
    SocialFault,
  );
  const unblocked = await source.act(
    { kind: "unblock", targetId: friend.id, idempotencyKey: randomUUID() },
    signal(),
  );
  assert.ok(unblocked.friends.some((p) => p.id === friend.id));
  assert.equal(unblocked.incoming.length, 1);
});
test("unavailable players, rate limits, session expiry and mutation failures remain errors (mock)", async () => {
  const source = createDemoFriendsSource({ delay: 0, failActionOnce: true });
  assert.equal(await source.find("gone_qa", signal()), null);
  await assert.rejects(
    source.find("limited_qa", signal()),
    (e: unknown) => e instanceof SocialFault && e.kind === "rate-limit",
  );
  await assert.rejects(
    source.find("expired_qa", signal()),
    (e: unknown) => e instanceof SocialFault && e.kind === "session",
  );
  const target = (await source.read(signal())).friends[0];
  await assert.rejects(
    source.act(
      { kind: "remove", targetId: target.id, idempotencyKey: randomUUID() },
      signal(),
    ),
    SocialFault,
  );
  assert.ok(
    (await source.read(signal())).friends.some((p) => p.id === target.id),
  );
});
test("cash ranking preserves supplied ranks and exact atoms; it does not sort or infer wealth", () => {
  const rows = [
    {
      username: "orbit_qa",
      rank: "2",
      cashAtoms: "9223372036854775807",
      isYou: false,
    },
    { username: "sample_qa", rank: "1", cashAtoms: "5000", isYou: true },
  ];
  assert.deepEqual(validateCashRanking(rows), rows);
  assert.throws(() => validateCashRanking([{ ...rows[0], cashAtoms: "5.00" }]));
  assert.throws(() => validateCashRanking([rows[0], rows[0]]));
});
test("old browser preferences survive new optional chart/density controls", () => {
  const map = new Map<string, string>(),
    storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  const legacy = {
    defaultBuyAmount: "25",
    motion: "reduce" as const,
    sidebar: "expanded" as const,
  };
  map.set(
    preferenceKey("one"),
    JSON.stringify({ version: 1, preferences: legacy }),
  );
  assert.deepEqual(readPreferences(storage, "one"), {
    preferences: legacy,
    warning: "",
  });
  writePreferences(storage, "one", {
    ...legacy,
    defaultChartRange: 1440,
    density: "compact",
  });
  assert.equal(
    readPreferences(storage, "one").preferences.defaultChartRange,
    1440,
  );
  assert.equal(readPreferences(storage, "one").preferences.density, "compact");
  writePreferences(storage, "one", { ...legacy, accent: "blue" });
  assert.equal(readPreferences(storage, "one").preferences.accent, "blue");
  // An unknown accent is rejected, and a bad stored value falls back to the defaults with a warning.
  assert.throws(() =>
    writePreferences(storage, "one", { ...legacy, accent: "purple" as "blue" }),
  );
  map.set(
    preferenceKey("one"),
    JSON.stringify({ version: 1, preferences: { ...legacy, accent: "neon" } }),
  );
  assert.equal(readPreferences(storage, "one").preferences.accent, "graphite");
  assert.match(readPreferences(storage, "one").warning, /could not be read/);
});
test("session return links allow only the approved internal account pages", () => {
  for (const page of ["/profile", "/settings", "/friends", "/inbox"])
    assert.equal(signInDestination(page), page);
  for (const page of [
    "//outside.invalid",
    "https://outside.invalid",
    "javascript:alert(1)",
    "/friends?next=other",
  ])
    assert.equal(signInDestination(page), "/");
});

test("stale action responses do not claim acceptance, decline, or cancellation", () => {
  const p = {
    id: "pending",
    username: "pending_qa",
    rank: null,
    returnBps: null,
  };
  const next: FriendsOverview = {
    friends: [],
    incoming: [{ id: "in", player: p }],
    outgoing: [{ id: "out", player: p }],
    blocked: [],
  };
  for (const kind of ["accept", "decline", "cancel"] as const)
    assert.equal(
      friendActionMessage(kind, p.id, next),
      "List updated. The request is still pending.",
    );
});
