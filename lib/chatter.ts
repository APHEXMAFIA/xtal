// The made-up social feed: who posts, what they say and how fast, from how hard a coin just moved.
// Everything here is pretend. Posts are written by Claude Haiku 5.5: a starting set that ships with the app
// (lib/chatter-posts.json), plus fresh batches when the site has a key (lib/server/chatter.ts). They only ever
// react to prices the player can already see.
import pool from "./chatter-posts.json";

export type Mood = "calm" | "up" | "moon" | "down" | "crash";
export type Person = { name: string; handle: string };
export type ChatterCoin = { id: string; symbol: string; bps: number };
export type ChatterPost = {
  key: number;
  coinId: string;
  symbol: string;
  mood: Mood;
  person: Person;
  text: string;
  at: number;
  likes: number;
  reposts: number;
};

export const POSTS: Record<Mood, readonly string[]> = pool.posts;
export const PEOPLE: readonly Person[] = pool.people;

/** How far back a "just happened" move looks, and how big it has to be. */
export const MOVE_WINDOW_MS = 60_000;
export const MOVING_BPS = 400;
export const WILD_BPS = 800;

export function moodFor(bps: number): Mood {
  if (bps >= WILD_BPS) return "moon";
  if (bps >= MOVING_BPS) return "up";
  if (bps <= -WILD_BPS) return "crash";
  if (bps <= -MOVING_BPS) return "down";
  return "calm";
}

export const heat = (mood: Mood) =>
  mood === "moon" || mood === "crash" ? 2 : mood === "calm" ? 0 : 1;

export type PriceSample = { at: number; priceE8: string };

/** Adds the newest price and forgets anything over a minute old, so an old price (after the tab slept, say)
 *  can never read as a sudden jump. */
export function track(
  samples: readonly PriceSample[],
  at: number,
  priceE8: string,
): PriceSample[] {
  const kept = samples.filter((s) => s.at < at && s.at >= at - MOVE_WINDOW_MS);
  return [...kept, { at, priceE8 }];
}

/** The move from the oldest to the newest tracked price, in basis points. */
export function recentBps(samples: readonly PriceSample[]): number {
  if (samples.length < 2) return 0;
  const from = BigInt(samples[0].priceE8);
  const to = BigInt(samples[samples.length - 1].priceE8);
  return from > 0n ? Number(((to - from) * 10000n) / from) : 0;
}

/** Milliseconds until the next post: the hottest coin sets the pace. */
export function nextDelay(coins: readonly ChatterCoin[], random = Math.random) {
  const hottest = Math.max(0, ...coins.map((c) => heat(moodFor(c.bps))));
  const base = [5000, 2200, 700][hottest];
  return Math.round(base * (0.6 + random() * 0.8));
}

/** Busy coins get most of the posts. */
export function pickCoin(coins: readonly ChatterCoin[], random = Math.random) {
  const weights = coins.map((c) => [1, 4, 14][heat(moodFor(c.bps))]);
  let at = random() * weights.reduce((a, b) => a + b, 0);
  return coins.find((_, i) => (at -= weights[i]) < 0) ?? coins.at(-1);
}

const pick = <T>(list: readonly T[], random: () => number) =>
  list[Math.floor(random() * list.length)];

/** One new post about one of the coins, avoiding lines and people still on screen. */
export function makePost(
  coins: readonly ChatterCoin[],
  recent: readonly ChatterPost[],
  key: number,
  at: number,
  random = Math.random,
  latest: Partial<Record<Mood, readonly string[]>> = {},
): ChatterPost | null {
  const coin = pickCoin(coins, random);
  if (!coin) return null;
  const mood = moodFor(coin.bps);
  const size = `${Math.max(1, Math.round(Math.abs(coin.bps) / 100))}%`;
  const fill = (line: string) =>
    line.replaceAll("$SYM", `$${coin.symbol}`).replaceAll("{pct}", size);
  const shown = new Set(recent.map((p) => p.text));
  // Mostly the newest batch when there is one, with the shipped lines mixed in.
  const newest = latest[mood] ?? [];
  const lines = newest.length && random() < 0.75 ? newest : POSTS[mood];
  const unseen = lines.filter((line) => !shown.has(fill(line)));
  const busy = new Set(recent.slice(0, 8).map((p) => p.person.handle));
  const free = PEOPLE.filter((p) => !busy.has(p.handle));
  const crowd = [1, 4, 18][heat(mood)];
  const likes = Math.floor(random() * random() * 40 * crowd);
  return {
    key,
    coinId: coin.id,
    symbol: coin.symbol,
    mood,
    person: pick(free.length ? free : PEOPLE, random),
    text: fill(pick(unseen.length ? unseen : lines, random)),
    at,
    likes,
    reposts: Math.floor(likes * random() * 0.4),
  };
}

export function ago(at: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 5) return "now";
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m`;
}
