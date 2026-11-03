// Live adapters for the Friends page and the cash ranking (backend contract: docs/SOCIAL_BACKEND.md).
// Responses are still checked by validateFriends / validateLookup / validateCashRanking at the call sites.
import { SocialFault, type FriendsOverview, type FriendsSource, type PlayerLookup } from "./social";
import type { CashLeaderboardSource, CashStanding } from "./cash-leaderboard";

const CONFLICT = new Set(["PLAYER_UNAVAILABLE", "UNBLOCK_FIRST", "LIMIT_REACHED", "REQUEST_ID_REUSED"]);

async function call(path: string, signal: AbortSignal, body?: unknown): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(`/api/xtal/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new SocialFault("unavailable");
  }
  const json = (await res.json().catch(() => null)) as Record<string, any> | null;
  if (res.ok && json && typeof json === "object") return json;
  const code = json?.error?.code;
  if (res.status === 401) throw new SocialFault("session");
  if (code === "RATE_LIMITED") throw new SocialFault("rate-limit");
  if (CONFLICT.has(code)) throw new SocialFault("conflict");
  if (res.status === 400) throw new SocialFault("request");
  throw new SocialFault("unavailable");
}

export const liveFriendsSource: FriendsSource = {
  async read(signal) {
    return (await call("friends", signal)).friends as FriendsOverview;
  },
  async find(username, signal) {
    return ((await call("friends/find", signal, { username })).result ?? null) as PlayerLookup | null;
  },
  async act(action, signal) {
    return (
      await call("friends", signal, {
        kind: action.kind,
        targetId: action.targetId,
        requestId: action.requestId ?? null,
        idempotencyKey: action.idempotencyKey,
      })
    ).friends as FriendsOverview;
  },
};

// Current season only: the server keeps no closing cash for past seasons.
export const liveCashLeaderboard: CashLeaderboardSource = {
  history: false,
  async read(seasonId, signal) {
    const r = await call("leaderboard/cash", signal);
    if (r.seasonId !== null && r.seasonId !== seasonId) throw Error("Cash ranking is for another season");
    return r.leaderboard as CashStanding[];
  },
};
