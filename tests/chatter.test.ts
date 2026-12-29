import test from "node:test";
import assert from "node:assert/strict";
import {
  ago,
  makePost,
  moodFor,
  nextDelay,
  pickCoin,
  PEOPLE,
  POSTS,
  recentBps,
  type ChatterCoin,
  type ChatterPost,
  type Mood,
} from "../lib/chatter";

const coin = (bps: number, symbol = "GOOP"): ChatterCoin => ({ id: symbol, symbol, bps });
/** A repeatable stream of numbers in [0, 1). */
function seeded(seed = 7) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

test("mood follows the size and direction of the move", () => {
  assert.equal(moodFor(0), "calm");
  assert.equal(moodFor(399), "calm");
  assert.equal(moodFor(400), "up");
  assert.equal(moodFor(800), "moon");
  assert.equal(moodFor(-400), "down");
  assert.equal(moodFor(-800), "crash");
});

test("the move is read over the last minute, and is flat without that much history", () => {
  const now = Date.parse("2027-01-01T00:02:00Z");
  const at = (seconds: number, price_e8: string) => ({ t: new Date(now - seconds * 1000).toISOString(), version: "1", price_e8 });
  assert.equal(recentBps([at(90, "100"), at(60, "200"), at(5, "220")], now, "220"), 1000);
  assert.equal(recentBps([at(30, "200")], now, "220"), 0);
  assert.equal(recentBps(undefined, now, "220"), 0);
  // An old cached chart, or one that has not caught up with the price, is not a sudden move.
  assert.equal(recentBps([at(600, "100"), at(5, "220")], now, "220"), 0);
  assert.equal(recentBps([at(90, "100"), at(60, "200")], now, "220"), 0);
});

test("posts come faster and pile onto the coin that is moving", () => {
  const middle = () => 0.5;
  assert.ok(nextDelay([coin(900)], middle) < nextDelay([coin(500)], middle));
  assert.ok(nextDelay([coin(-500)], middle) < nextDelay([coin(0)], middle));
  const random = seeded();
  const coins = [coin(0, "DULL"), coin(-1500, "WILD")];
  let wild = 0;
  for (let i = 0; i < 1000; i++) if (pickCoin(coins, random)?.symbol === "WILD") wild++;
  assert.ok(wild > 850, `${wild} of 1000`);
});

test("a post names the coin and its move, and does not repeat what is on screen", () => {
  const random = seeded();
  const recent: ChatterPost[] = [];
  for (let key = 0; key < 30; key++) {
    const post = makePost([coin(1400)], recent, key, 0, random)!;
    assert.match(post.text, /\$GOOP/);
    assert.doesNotMatch(post.text, /\$SYM|\{pct\}/);
    assert.equal(post.mood, "moon");
    recent.unshift(post);
  }
  assert.equal(new Set(recent.map((p) => p.text)).size, 30);
  assert.equal(makePost([], [], 0, 0, random), null);
});

test("every written post is usable and clean", () => {
  const moods: Mood[] = ["calm", "up", "moon", "down", "crash"];
  for (const mood of moods) {
    assert.ok(POSTS[mood].length >= 40, `${mood} has ${POSTS[mood].length}`);
    for (const line of POSTS[mood]) {
      assert.match(line, /\$SYM/, line);
      assert.ok(line.length <= 140, line);
      assert.doesNotMatch(line.replaceAll("{pct}", ""), /[{}]|\$(?!SYM)[A-Za-z]/, line);
      assert.doesNotMatch(line, /\b(die|dead|death|kill|rent|loan|gamble|gambling|casino)\b/i, line);
      if (mood === "calm") assert.doesNotMatch(line, /\{pct\}/, line);
    }
  }
  assert.ok(PEOPLE.length >= 30);
  assert.equal(new Set(PEOPLE.map((p) => p.handle)).size, PEOPLE.length);
});

test("ages read like a social feed", () => {
  assert.equal(ago(1000, 3000), "now");
  assert.equal(ago(0, 42_000), "42s");
  assert.equal(ago(0, 185_000), "3m");
});
