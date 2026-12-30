// What the M5Stack shows besides prices: Claude's answers to the ready-made questions, and lines for the made-up
// chatter feed. Its font has only plain ASCII, so everything sent to it goes through plain().
import Anthropic from "@anthropic-ai/sdk";
import { PEOPLE, POSTS, type Mood } from "@/lib/chatter";
import type { DeviceQuestion } from "@/lib/device-questions";
import type { FreshPosts } from "./chatter";

const MODEL = "claude-haiku-5-5";
export const MAX_ANSWER = 240;

const SYSTEM = `You answer a player of XTAL, a game with pretend meme coins and pretend money (XT). Your answer appears on a tiny screen.

Answer in at most 35 words of plain text: no lists, no markdown, no emoji. Say the answer first. Use only the facts given, and copy numbers exactly as written there. Every change is since the season started, not since today: say "this season" when you mention one. You cannot see why a price moved, what the player paid, or what happens next, so never claim to know; call any pick a guess. You cannot trade for the player.

The player may be a teenager. Keep it clean and friendly, also when joking: tease the wallet, never the person. Leave out real money, real companies and real cryptocurrencies.`;

/** Printable ASCII only: curly quotes, dashes and accents become their plain forms, and anything else is dropped. */
export function plain(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u2260/g, "!=")
    .replace(/(\d)(?=[\u00BC-\u00BE\u2150-\u215E])/g, "$1 ") // 1\u00BD is 1 1/2, not 11/2
    .normalize("NFKD")
    .replace(/\u2044/g, "/")
    .replace(/\s+/g, " ")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

/** Cuts at the end of a sentence, or else of a word, so the text fits. */
export function fit(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const sentence = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  if (sentence > max / 2) return head.slice(0, sentence + 1);
  const word = text.slice(0, max - 2).lastIndexOf(" ");
  return `${text.slice(0, word > 0 ? word : max - 3)}...`;
}

/** An integer string in units of 10^-scale as a decimal, exactly. */
function decimal(value: string, scale: number): string {
  const negative = value.startsWith("-");
  const digits = (negative ? value.slice(1) : value).padStart(scale + 1, "0");
  const whole = digits.slice(0, -scale).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${whole}.${digits.slice(-scale)}`;
}
const percent = (bps: string) => `${BigInt(bps) > 0n ? "+" : ""}${decimal(bps, 2)}%`;
const share = (part: string, whole: string) =>
  BigInt(whole) > 0n ? `${decimal(String((BigInt(part) * 1000n) / BigInt(whole)), 1)}%` : "0.0%";

/** The parts of server_agent_wallet used here. Integers are strings: see docs/backend-contract.md for the units. */
export type DeviceWallet = {
  player: { in_season: boolean; cash: string; net_worth: string; pct_return_bps: string; rank: string | null };
  tickers: { id: string; symbol: string; price_e8: string; change_bps: string; paused_until: string | null }[];
  holdings: { ticker_id: string; coins: string; liquidation_value: string }[];
};

/** What Claude sees. The player's name and account are left out on purpose. */
export function facts({ player, tickers, holdings }: DeviceWallet) {
  return {
    cash_xt: decimal(player.cash, 2),
    cash_share_of_total: share(player.cash, player.net_worth),
    total_worth_xt: decimal(player.net_worth, 2),
    wallet_change_this_season: percent(player.pct_return_bps),
    rank: player.rank,
    my_coins: holdings
      .filter((h) => BigInt(h.coins) > 0n)
      .flatMap((h) => {
        const ticker = tickers.find((t) => t.id === h.ticker_id);
        return ticker
          ? [{
              coin: ticker.symbol,
              value_xt: decimal(h.liquidation_value, 2),
              share_of_total: share(h.liquidation_value, player.net_worth),
              price_change_this_season: percent(ticker.change_bps),
            }]
          : [];
      }),
    all_coins: tickers.map((t) => ({
      coin: t.symbol,
      price_xt: decimal(t.price_e8, 4),
      price_change_this_season: percent(t.change_bps),
      ...(t.paused_until ? { trading: "paused for a moment" } : {}),
    })),
  };
}

/** Claude's answer, ready for the screen, or null when there is no usable one. */
export async function answer(
  messages: Pick<Anthropic["messages"], "create">,
  question: DeviceQuestion,
  wallet: DeviceWallet,
): Promise<string | null> {
  const reply = await messages.create({
    model: MODEL,
    max_tokens: 2000, // thinking counts too; the answer itself is under 100
    output_config: { effort: "low" },
    system: SYSTEM,
    messages: [{ role: "user", content: `${JSON.stringify(facts(wallet))}\n\n${question.ask}` }],
  });
  if (reply.stop_reason !== "end_turn") {
    console.error(`device question: ${reply.stop_reason}`);
    return null;
  }
  const text = reply.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(" ");
  return fit(plain(text.replace(/[*_#`]/g, "")), MAX_ANSWER) || null;
}

// ---- Chatter ----

const MAX_LINE = 110;
// Most of the time nothing is moving, so calm needs the most lines. 52 in all: kMaxLines in the firmware is 56.
const LINES: Record<Mood, number> = { calm: 20, up: 8, moon: 8, down: 8, crash: 8 };
const HANDLES = 24;

function sample<T>(list: readonly T[], count: number, random: () => number): T[] {
  const rest = [...list];
  return Array.from({ length: Math.min(count, rest.length) }, () => rest.splice(Math.floor(random() * rest.length), 1)[0]);
}

/** A random handful of lines for each mood, still with $SYM and {pct} blank: the device fills them from its live prices. */
export function chatterLines(fresh: FreshPosts | null, random = Math.random) {
  const lines = Object.fromEntries(
    (Object.keys(LINES) as Mood[]).map((mood) => {
      const all = [...new Set([...(fresh?.[mood] ?? []), ...POSTS[mood]].map(plain))];
      return [mood, sample(all.filter((l) => l.includes("$SYM") && l.length <= MAX_LINE), LINES[mood], random)];
    }),
  ) as Record<Mood, string[]>;
  const handles = PEOPLE.map((p) => p.handle).filter((h) => /^[\x21-\x7E]{1,20}$/.test(h));
  return { lines, handles: sample(handles, HANDLES, random) };
}
