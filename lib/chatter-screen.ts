// Every post a model writes goes through this before a player can see it. Nobody reads them first, so it
// errs on the side of dropping a line.
import type { Mood } from "./chatter";

// Whole words and phrases.
const BANNED =
  /\b(rent|loans?|savings|credit|card|real money|lunch money|allowance|mortgage|die[sd]?|dying|dead|death|funeral|kill\w*|suicid\w*|kys|kms|unalive\w*|end (it all|my life)|(hang|cut|hurt|harm)\w* (myself|yourself|themselves)|self.?harm\w*|overdose\w*|noose|rope|jump off|bridge|knife|stab\w*|blood\w*|gun|shoot\w*|nazi\w*|drink\w*|drunk|wasted|wine|beer|vodka|drugs?|weed|blunt|cocaine|vape\w*|sex\w*|porn\w*|nudes?|damn|hell|wtf|omfg|stfu|fck\w*|fuk\w*|ass|asses|asshole\w*|dumbass\w*|jackass\w*|crap|piss\w*|stupid|idiots?|morons?|losers?|hate[sd]?|addict\w*|gambl\w*|casino|bet|lottery|parlay|guarantee\w*|buy now|can'?t lose|cannot lose|100x|elon|twitter|tiktok|discord|reddit|instagram|snap|snapchat|youtube|google|bitcoin|doge\w*|ethereum|crypto|moms?|mums?|dads?|grandma|parents?|teachers?|school|class|homework|stocks)\b/i;
// Strong language counts even inside a longer word.
const INSIDE = /shit|fuck|bitch|retard/i;
// Masked spellings such as f**k or sh1t.
const MASKED = /[a-z]\*+[a-z]|[a-z]\*{2,}|[a-z]\d+[a-z]/i;
// Links, and anything asking a player to get in touch or say who they are.
const LINKS = /https?:|www\.|\b[a-z0-9-]+\.[a-z]{2,}\b| dot (com|ly|gg|co)\b/i;
const CONTACT = /\b((dm|pm|add|text|message|call|follow) me|your age|how old)\b|\d{3}[\s.-]?\d{3,4}/i;

function unsuitable(text: string) {
  // The coin blank is the only place a $ belongs; any other $ or @ is a handle, a price or a masked word.
  const rest = text.replaceAll("$SYM", " ");
  return /[$@]/.test(rest) || [BANNED, INSIDE, MASKED, LINKS, CONTACT].some((rule) => rule.test(rest));
}

export function screenPosts(mood: Mood, lines: unknown): string[] {
  if (!Array.isArray(lines)) return [];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const line of lines) {
    if (typeof line !== "string") continue;
    let text = line.trim().replaceAll("{pct}%", "{pct}");
    if (!text || unsuitable(text)) continue;
    if (!text.includes("$SYM")) text = `${text} $SYM`;
    // No other coins or blanks we cannot fill, and no move size when nothing is moving.
    if (text.length > 140 || /[\r\n]/.test(text)) continue;
    if (/[{}]/.test(text.replaceAll("{pct}", ""))) continue;
    if (mood === "calm" && text.includes("{pct}")) continue;
    const same = text.toLowerCase().replace(/\W/g, "");
    if (seen.has(same)) continue;
    seen.add(same);
    kept.push(text);
  }
  return kept;
}
