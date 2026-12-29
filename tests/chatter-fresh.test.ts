import assert from "node:assert/strict";
import { test } from "node:test";
import { makePost, POSTS } from "../lib/chatter";
import { screenPosts } from "../lib/chatter-screen";
import { batchRequests, feedPosts, freshPosts, refresh } from "../lib/server/chatter";

const NOW = Date.parse("2026-12-28T12:00:00Z");
const HOUR = 3_600_000;

/** Stands in for Anthropic's batch endpoints: what exists, what each returned, what was started. */
function fake(batches: { id: string; age: number; status?: string; requests?: number }[], results: Record<string, unknown[]> = {}) {
  const created: unknown[] = [];
  const api = {
    list: async () => ({
      data: batches.map((b) => ({
        id: b.id,
        created_at: new Date(NOW - b.age).toISOString(),
        processing_status: b.status ?? "ended",
        request_counts: { processing: 0, succeeded: b.requests ?? 5, errored: 0, canceled: 0, expired: 0 },
      })),
    }),
    create: async (body: unknown) => void created.push(body),
    results: async (id: string) => results[id] ?? [],
  };
  return { api: api as unknown as Parameters<typeof refresh>[0], created };
}

const line = (mood: string, posts: string[], stop = "end_turn") => ({
  custom_id: `chatter-${mood}`,
  result: {
    type: "succeeded",
    message: { stop_reason: stop, content: [{ type: "text", text: JSON.stringify({ posts }) }] },
  },
});

test("each batch asks Haiku 5.5 for all five moods", () => {
  const requests = batchRequests();
  assert.deepEqual(requests.map((r) => r.custom_id).sort(), ["calm", "crash", "down", "moon", "up"].map((m) => `chatter-${m}`));
  assert.ok(requests.every((r) => r.params.model === "claude-haiku-5-5"));
});

test("a batch is started only when the last one is an hour old", async () => {
  const none = fake([]);
  assert.equal(await refresh(none.api, NOW), null);
  assert.equal(none.created.length, 1);

  const running = fake([{ id: "a", age: 60_000, status: "in_progress" }]);
  await refresh(running.api, NOW);
  assert.equal(running.created.length, 0);

  const old = fake([{ id: "a", age: 2 * HOUR }], { a: [line("up", ["$SYM is up {pct}"])] });
  assert.deepEqual(await refresh(old.api, NOW), { up: ["$SYM is up {pct}"] });
  assert.equal(old.created.length, 1);
});

test("finished posts are screened; refusals and other people's batches are skipped", async () => {
  const { api } = fake(
    [{ id: "other", age: 1000, requests: 2 }, { id: "a", age: 2000 }],
    {
      a: [line("calm", ["waiting on $SYM", "visit www.example.com $SYM"]), line("moon", ["x $SYM"], "refusal")],
      other: [line("calm", ["from someone else $SYM"])],
    },
  );
  assert.deepEqual(await refresh(api, NOW), { calm: ["waiting on $SYM"] });
});

test("unsuitable lines never get through", () => {
  const bad = [
    "i bet $SYM on my rent",
    "$SYM or i die",
    "what the hell $SYM",
    "my teacher loves $SYM",
    "$SYM beats bitcoin",
    "follow @someone for $SYM",
    "$SYM and $OTHER",
    "$SYM {price}",
    "x".repeat(141),
    7,
    "kys $SYM holders",
    "kms if $SYM drops more",
    "$SYM holders should unalive themselves",
    "go hang yourself $SYM",
    "$SYM making me want to end it all",
    "gonna cut myself over $SYM",
    "$SYM is bullshit",
    "you absolute asshole $SYM",
    "f**k $SYM",
    "sh1t $SYM",
    "a$$ $SYM",
    "$SYM idiots",
    "dm me for $SYM signals",
    "add me on snap $SYM",
    "what's your age $SYM fam",
    "text 555-123-4567 for $SYM",
    "$SYM check xyz.app",
    "$SYM go to scam dot com",
    "$SYM will 100x, buy now",
    "cannot lose with $SYM",
    "borrow your moms card for $SYM",
    "all in on $SYM with my lunch money",
  ];
  assert.deepEqual(screenPosts("up", bad), []);
  assert.deepEqual(screenPosts("calm", ["$SYM up {pct}"]), []);
  assert.deepEqual(screenPosts("up", ["going up {pct}%", "Going up {pct} $SYM"]), ["going up {pct} $SYM"]);
  assert.deepEqual(screenPosts("up", "nope"), []);
});

test("the screen leaves ordinary posts alone", () => {
  for (const [mood, lines] of Object.entries(POSTS)) {
    const kept = screenPosts(mood as keyof typeof POSTS, [...lines]).length;
    assert.ok(kept >= lines.length * 0.95, `${mood}: only ${kept} of ${lines.length} kept`);
  }
  assert.deepEqual(screenPosts("calm", ["*refreshes* $SYM again. ok... still flat"]), ["*refreshes* $SYM again. ok... still flat"]);
});

test("a batch that cannot be started or read does not hide finished posts", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const { api } = fake([{ id: "bad", age: 2 * HOUR }, { id: "good", age: 3 * HOUR }], { good: [line("calm", ["still here $SYM"])] });
    const results = api.results.bind(api);
    Object.assign(api, {
      create: async () => {
        throw new Error("no credit");
      },
      results: async (id: string) => {
        if (id === "bad") throw new Error("download failed");
        return results(id);
      },
    });
    assert.deepEqual(await refresh(api, NOW), { calm: ["still here $SYM"] });
  } finally {
    console.error = quiet;
  }
});

test("without a key nothing is asked of Claude", async () => {
  const had = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    assert.equal(await freshPosts(NOW), null);
  } finally {
    if (had !== undefined) process.env.ANTHROPIC_API_KEY = had;
  }
});

test("a pause or a school closure stops Claude being asked for posts", async () => {
  let asked = 0;
  const write = async () => {
    asked++;
    return { calm: ["quiet $SYM"] };
  };
  assert.equal(await feedPosts({ paused: true, closed: false, reopensAt: null }, write), null);
  assert.equal(await feedPosts({ paused: false, closed: true, reopensAt: null }, write), null);
  assert.equal(asked, 0);
  assert.deepEqual(await feedPosts({ paused: false, closed: false, reopensAt: null }, write), { calm: ["quiet $SYM"] });
  assert.equal(asked, 1);
});

test("the feed uses the newest batch most of the time", () => {
  const coins = [{ id: "1", symbol: "ABC", bps: 0 }];
  const latest = { calm: ["brand new $SYM"] };
  assert.equal(makePost(coins, [], 1, NOW, () => 0.1, latest)?.text, "brand new $ABC");
  const shipped = makePost(coins, [], 2, NOW, () => 0.9, latest)?.text ?? "";
  assert.ok(POSTS.calm.some((l) => l.replaceAll("$SYM", "$ABC") === shipped));
});
