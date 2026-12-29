// Fresh Chatter posts from Claude Haiku 5.5, written in batches with Anthropic's Message Batches API (half the
// price of ordinary requests; a batch usually finishes within an hour). Server only: it reads ANTHROPIC_API_KEY,
// and without that key this returns null and the feed uses the posts that ship with the app.
//
// One batch covers all five moods and serves every player. About one is started an hour (two servers checking at
// the same moment could each start one), and only when someone has the feed open. Anthropic keeps the batch and
// its results, so there is nothing to store on our side.
// Nothing about players or prices is sent: the posts are written with $SYM and {pct} left blank.
import Anthropic from "@anthropic-ai/sdk";
import type { Mood } from "@/lib/chatter";
import { screenPosts } from "@/lib/chatter-screen";
import { siteUnavailable, type SiteStatus } from "../site-pause";

const MODEL = "claude-haiku-5-5";
const EVERY_MS = 60 * 60_000;
const CHECK_MS = 5 * 60_000;
const PREFIX = "chatter-";
const PER_MOOD = 40;

const SYSTEM = `You write short made-up social media posts for a game. Players trade pretend meme coins with pretend money, and your posts appear in a side panel as if other players were chatting.

Readers may be teenagers, so keep everything clean and friendly: nothing about violence, self-harm, sex, drugs, alcohol or gambling, no swearing, no insults. Leave out real people, companies, apps, brands, real cryptocurrencies, school, family and real money. Never promise what a price will do.

Write the coin as $SYM exactly; the game swaps in the coin's name. Use it once in each post. Each post is one line under 120 characters. Vary the voices the way real feeds do: some lowercase, some shouting, some dry, an emoji now and then. Make every post different from the others.`;

const PCT = "About a third of the posts should include {pct}, written exactly like that; the game swaps in a figure such as 6%.";

const SCENES: Record<Mood, string> = {
  calm: "$SYM is barely moving: bored, patient, joking about the flat line, waiting for something to happen.",
  up: `$SYM is climbing fast right now: excited, noticing it, scared of missing out. ${PCT}`,
  moon: `$SYM just shot up in under a minute: completely wild, celebrating, shouting. ${PCT}`,
  down: `$SYM is slipping: nervous, grumbling, joking through it. ${PCT}`,
  crash: `$SYM just crashed in under a minute: comic panic and dramatic despair about the game. ${PCT}`,
};

const FORMAT = {
  type: "json_schema" as const,
  schema: {
    type: "object",
    properties: { posts: { type: "array", items: { type: "string" } } },
    required: ["posts"],
    additionalProperties: false,
  },
};

const moods = Object.keys(SCENES) as Mood[];

export type FreshPosts = Partial<Record<Mood, string[]>>;

export const batchRequests = () =>
  moods.map((mood) => ({
    custom_id: `${PREFIX}${mood}`,
    params: {
      model: MODEL,
      max_tokens: 4000,
      thinking: { type: "disabled" as const },
      output_config: { format: FORMAT },
      system: SYSTEM,
      messages: [{ role: "user" as const, content: `Write ${PER_MOOD} posts. ${SCENES[mood]}` }],
    },
  }));

type Batches = Anthropic["messages"]["batches"];

/** The screened posts from one finished batch, or null if it is not one of ours or has nothing usable. */
async function read(batches: Batches, id: string): Promise<FreshPosts | null> {
  const posts: FreshPosts = {};
  for await (const { custom_id, result } of await batches.results(id)) {
    const mood = moods.find((m) => custom_id === `${PREFIX}${m}`);
    if (!mood) return null;
    if (result.type !== "succeeded" || result.message.stop_reason !== "end_turn") {
      console.error(`chatter: ${custom_id} ${result.type === "succeeded" ? result.message.stop_reason : result.type}`);
      continue;
    }
    const text = result.message.content.find((block) => block.type === "text");
    try {
      const kept = screenPosts(mood, JSON.parse(text?.type === "text" ? text.text : "").posts);
      if (kept.length) posts[mood] = kept;
    } catch {
      console.error(`chatter: ${custom_id} was not JSON`);
    }
  }
  return Object.keys(posts).length ? posts : null;
}

/** Returns the newest finished posts and starts the next batch when the last one is an hour old. */
export async function refresh(batches: Batches, now: number): Promise<FreshPosts | null> {
  const ours = (await batches.list({ limit: 20 })).data.filter(
    (batch) => Object.values(batch.request_counts).reduce((a, b) => a + b, 0) === moods.length,
  );
  // Neither a batch that cannot be started nor one that cannot be read may hide posts that are already finished.
  if (!ours.some((batch) => now - Date.parse(batch.created_at) < EVERY_MS))
    await batches.create({ requests: batchRequests() }, { maxRetries: 0 }).catch(report("could not start a batch"));
  // Archived batches (a month old) no longer have results to read.
  for (const batch of ours.filter((b) => b.processing_status === "ended" && !b.archived_at).slice(0, 3)) {
    const posts = await read(batches, batch.id).catch(report("could not read a batch"));
    if (posts) return posts;
  }
  return null;
}

/** Status and type only: enough to tell a bad key from no credit, with nothing secret in the log. */
const report = (what: string) => (error: unknown) => {
  console.error(
    `chatter: ${what}`,
    error instanceof Anthropic.APIError ? `${error.status} ${error.type}` : error instanceof Error ? error.name : "unknown",
  );
  return null;
};

/** While XTAL is paused or closed nothing is asked of Claude, so a pause also stops the spending. */
export async function feedPosts(status: SiteStatus, write: () => Promise<FreshPosts | null> = freshPosts) {
  return siteUnavailable(status) ? null : write();
}

let last: { at: number; posts: FreshPosts | null } | undefined;
let running: Promise<FreshPosts | null> | undefined;

export async function freshPosts(now = Date.now()): Promise<FreshPosts | null> {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  if (last && now - last.at < CHECK_MS) return last.posts;
  // Requests that arrive together share one check, so they cannot each start a batch.
  running ??= refresh(new Anthropic({ timeout: 20_000, maxRetries: 1 }).messages.batches, now)
    .catch((error: unknown) => {
      report("could not reach Claude")(error);
      return last?.posts ?? null;
    })
    .then((posts) => {
      last = { at: now, posts };
      return posts;
    })
    .finally(() => {
      running = undefined;
    });
  return running;
}
