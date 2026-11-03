// Player inbox (GET/POST /api/xtal/inbox, migration 20261103060000): trade receipts, friend events and season
// results from the last 30 days. Nothing pops up; the bell shows the unread count, which arrives with the
// once-a-minute banner check (components/site-notices.tsx) and is shared through this module.
import { useSyncExternalStore } from "react";
import { formatAmount } from "./format";
import { cash, displayCoins } from "./live-display";
import { formatRank, formatReturn } from "./profile";
import { wireRequest, WireError } from "./wire-api";

export type InboxItem =
  | { id: string; kind: "trade"; at: string; unread: boolean; receipt: string; side: "buy" | "sell"; symbol: string; cash: string; coins: string; fee: string }
  | { id: string; kind: "friend_request" | "friend_accepted"; at: string; unread: boolean; player: string }
  | { id: string; kind: "season_result"; at: string; unread: boolean; season: string; rank: string; players: string; pct_return_bps: string };
export type Inbox = { unread: number; items: InboxItem[] };

const integer = (v: unknown) => typeof v === "string" && /^-?\d{1,19}$/.test(v);
const time = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v));
function fail(): never {
  throw new WireError("UNAVAILABLE");
}
export function validateInboxItem(raw: unknown): InboxItem {
  const i = raw as Record<string, unknown>;
  if (!i || typeof i !== "object" || typeof i.id !== "string" || !time(i.at) || typeof i.unread !== "boolean") fail();
  if (i.kind === "trade") {
    if ((i.side !== "buy" && i.side !== "sell") || typeof i.symbol !== "string" || ![i.receipt, i.cash, i.coins, i.fee].every(integer)) fail();
  } else if (i.kind === "friend_request" || i.kind === "friend_accepted") {
    if (typeof i.player !== "string" || !/^[a-z0-9_]{3,20}$/.test(i.player)) fail();
  } else if (i.kind === "season_result") {
    if (![i.season, i.rank, i.players, i.pct_return_bps].every(integer)) fail();
  } else fail();
  return i as InboxItem;
}
export function validateInbox(raw: unknown): Inbox {
  const r = raw as Record<string, unknown>;
  if (!r || !Number.isInteger(r.unread) || (r.unread as number) < 0 || !Array.isArray(r.items)) fail();
  return { unread: r.unread as number, items: r.items.map(validateInboxItem) };
}

/** One line for the item, a smaller second line, and where tapping it goes. */
export function inboxText(item: InboxItem): { text: string; detail: string; href: string | null } {
  switch (item.kind) {
    case "trade":
      return {
        text: item.side === "buy"
          ? `Bought ${displayCoins(item.coins)} ${item.symbol} for ${formatAmount(cash(item.cash))} XT`
          : `Sold ${displayCoins(item.coins)} ${item.symbol} for ${formatAmount(cash(item.cash))} XT`,
        detail: `Fee ${formatAmount(cash(item.fee))} XT · receipt #${item.receipt}`,
        href: "/?view=portfolio",
      };
    case "friend_request":
      return { text: `${item.player} sent you a friend request`, detail: "Accept or decline in Friends", href: "/friends" };
    case "friend_accepted":
      return { text: `${item.player} accepted your friend request`, detail: "You're now friends", href: "/friends" };
    case "season_result":
      return {
        text: `Season ${item.season} ended: you finished ${formatRank(item.rank)} of ${item.players}`,
        detail: `Season return ${formatReturn(item.pct_return_bps)}`,
        href: "/profile",
      };
  }
}

export const inboxApi = {
  read: async (before: string | null, signal?: AbortSignal) =>
    validateInbox((await wireRequest(`inbox${before ? `?before=${encodeURIComponent(before)}` : ""}`, undefined, signal)).inbox),
  markRead: async (through: string) => {
    const r = await wireRequest("inbox", { through });
    if (!Number.isInteger(r.unread)) fail();
    return r.unread as number;
  },
};

// The unread count, shared between the banner check that fetches it and the bells that show it.
let unread = 0;
const listeners = new Set<() => void>();
export function setInboxUnread(n: unknown) {
  const next = Number.isInteger(n) && (n as number) >= 0 ? Math.min(n as number, 99) : 0;
  if (next === unread) return;
  unread = next;
  for (const l of listeners) l();
}
export function useInboxUnread() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => unread,
    () => 0,
  );
}
export const unreadLabel = (n: number) => (n === 0 ? "Inbox" : `Inbox, ${n >= 99 ? "99 or more" : n} unread`);
