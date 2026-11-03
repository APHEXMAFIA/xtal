// Comeback cash: a player whose cash plus the after-fee sale value of their coins is below the floor (10 XT) can top
// it back up to the floor once per Pacific day. The top-up is new starting money (wallets.start_cash), so the
// season return is measured against everything the player was given. The database decides eligibility and the
// amount at claim time; this file only reads the status, sends the claim and words the result.
import { formatAmount } from "./format";
import { cash } from "./live-display";
import { clockTime } from "./pump-guard";
import { integer, record, wireRequest, WireError } from "./wire-api";
import type { WirePlayer } from "./wire";

/** The production floor, 10 XT in hundredths. Used before the server's own value is known. */
export const COMEBACK_FLOOR = "1000";

export type ComebackStatus =
  | { enabled: false; floor: string }
  | { enabled: true; floor: string; netWorth: string; claimedToday: boolean; eligible: boolean; amount: string; nextAt: string };
export type ComebackClaim = { amount: string; walletCash: string; startCash: string; netWorth: string; nextAt: string };

function check(ok: unknown): asserts ok {
  if (!ok) throw new WireError("UNAVAILABLE");
}
const time = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

export function validateComebackStatus(v: unknown): ComebackStatus {
  const r = record(v);
  check(typeof r.enabled === "boolean" && integer(r.floor));
  // Off, or no open season or wallet: the other fields are absent or meaningless.
  if (!r.enabled) return { enabled: false, floor: r.floor };
  check(integer(r.netWorth) && typeof r.claimedToday === "boolean" && typeof r.eligible === "boolean" && integer(r.amount) && time(r.nextAt));
  return { enabled: true, floor: r.floor, netWorth: r.netWorth, claimedToday: r.claimedToday, eligible: r.eligible, amount: r.amount, nextAt: r.nextAt };
}

export function validateComebackClaim(v: unknown): ComebackClaim {
  const r = record(v);
  check(integer(r.amount) && BigInt(r.amount) > 0n && integer(r.walletCash) && integer(r.startCash) && integer(r.netWorth) && time(r.nextAt));
  return { amount: r.amount, walletCash: r.walletCash, startCash: r.startCash, netWorth: r.netWorth, nextAt: r.nextAt };
}

export const comebackApi = {
  status: async (signal?: AbortSignal, transport?: typeof fetch) =>
    validateComebackStatus((await wireRequest("comeback", undefined, signal, false, transport)).comeback),
  claim: async (transport?: typeof fetch) =>
    validateComebackClaim((await wireRequest("comeback", {}, undefined, false, transport)).comeback),
};

/** Ask the server only when the net worth the client already has is below the floor, or is missing. */
export function shouldCheckComeback(player: Pick<WirePlayer, "in_season" | "net_worth">, seasonStatus: string | undefined, floor = COMEBACK_FLOOR) {
  if (!player.in_season || seasonStatus !== "open") return false;
  if (!integer(player.net_worth)) return true;
  return BigInt(player.net_worth) < BigInt(floor);
}

export type ComebackView =
  | { kind: "eligible"; netWorth: string; amount: string; floor: string }
  | { kind: "claimed"; nextAt: string }
  | { kind: "added"; amount: string; startCash: string };

/** What the card shows. `netWorth` is the client's current valuation (it moves with every poll), so the amount on
 *  the button follows the prices; the claim result reports what was actually added. */
export function comebackView(status: ComebackStatus | null, netWorth: string | null, added: ComebackClaim | null): ComebackView | null {
  if (added) return { kind: "added", amount: added.amount, startCash: added.startCash };
  if (!status?.enabled) return null;
  if (status.claimedToday) return { kind: "claimed", nextAt: status.nextAt };
  const worth = integer(netWorth) ? netWorth : status.eligible ? status.netWorth : null;
  if (worth === null) return null;
  const amount = BigInt(status.floor) - BigInt(worth);
  return amount > 0n ? { kind: "eligible", netWorth: worth, amount: amount.toString(), floor: status.floor } : null;
}

/** Hundredths of XT as shown in the card: "4.37"; whole amounts such as the floor drop ".00" ("10"). */
export const xt = (atoms: string) => formatAmount(cash(atoms));
export const wholeXt = (atoms: string) => xt(atoms).replace(/\.00$/, "");

export function comebackText(view: ComebackView) {
  switch (view.kind) {
    case "eligible":
      return {
        title: "Comeback cash",
        body: `Your cash and coins are worth ${xt(view.netWorth)} XT. Once a day (Pacific time) you can top your total back up to ${wholeXt(view.floor)} XT. The ${xt(view.amount)} XT counts as starting money, so your season return is measured against everything you've been given.`,
        button: `Add ${xt(view.amount)} XT`,
      };
    case "added":
      return { title: "Comeback cash", body: `Added ${xt(view.amount)} XT. Your starting money is now ${xt(view.startCash)} XT.` };
    case "claimed":
      return { title: "Comeback cash", body: `You've used today's top-up. Next one after midnight Pacific (${clockTime(view.nextAt)}).` };
  }
}
