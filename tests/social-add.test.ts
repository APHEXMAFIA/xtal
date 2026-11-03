// One-tap Add friend from a player card, and the tolerant username box.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addFriend,
  usernameFromInput,
  type FriendAction,
  type FriendsOverview,
  type FriendsSource,
  type PlayerLookup,
} from "../lib/social";

const signal = () => new AbortController().signal;
const bravo = { id: "ref-bravo", username: "bravo_two", rank: "2", returnBps: "150" };
const empty: FriendsOverview = { friends: [], incoming: [], outgoing: [], blocked: [] };

function source(lookup: PlayerLookup | null, after: FriendsOverview) {
  const acts: FriendAction[] = [];
  const s: FriendsSource = {
    read: async () => empty,
    find: async () => lookup,
    act: async (a) => {
      acts.push(a);
      return after;
    },
  };
  return { s, acts };
}

test("usernameFromInput accepts @name, spaces and capitals", () => {
  assert.equal(usernameFromInput("  @Bravo_Two "), "bravo_two");
  assert.equal(usernameFromInput("@@bravo_two"), "bravo_two");
  assert.equal(usernameFromInput("bravo_two"), "bravo_two");
});

test("Add friend sends a request and reports it from the server's answer", async () => {
  const { s, acts } = source({ player: bravo, relationship: "none" }, { ...empty, outgoing: [{ id: "r1", player: bravo }] });
  assert.equal(await addFriend(s, "bravo_two", signal()), "sent");
  assert.equal(acts.length, 1);
  assert.equal(acts[0].kind, "request");
  assert.equal(acts[0].targetId, "ref-bravo");
  assert.match(acts[0].idempotencyKey, /^[0-9a-f-]{36}$/);
});

test("when they already asked you, Add friend makes you friends", async () => {
  const { s } = source({ player: bravo, relationship: "incoming", requestId: "r9" }, { ...empty, friends: [bravo] });
  assert.equal(await addFriend(s, "bravo_two", signal()), "friends");
});

test("no request is sent when you're already friends, already asked, blocked them, or they're unavailable", async () => {
  for (const [rel, outcome] of [["friend", "already-friends"], ["outgoing", "already-sent"], ["blocked", "blocked-by-you"]] as const) {
    const { s, acts } = source({ player: bravo, relationship: rel, ...(rel === "outgoing" ? { requestId: "r1" } : {}) }, empty);
    assert.equal(await addFriend(s, "bravo_two", signal()), outcome, rel);
    assert.equal(acts.length, 0, rel);
  }
  const { s, acts } = source(null, empty);
  assert.equal(await addFriend(s, "bravo_two", signal()), "unavailable");
  assert.equal(acts.length, 0);
});

test("a request the server didn't record is not reported as sent", async () => {
  const { s } = source({ player: bravo, relationship: "none" }, empty);
  assert.equal(await addFriend(s, "bravo_two", signal()), "unavailable");
});
