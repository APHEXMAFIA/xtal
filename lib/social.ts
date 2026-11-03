// Proposed frontend seam; no live social endpoint is wired until Claude agrees the contract.
export type PlayerSummary = {
  username: string;
  rank: string | null;
  returnBps: string | null;
};
export type SocialPlayer = PlayerSummary & { id: string };
export type FriendRequest = { id: string; player: SocialPlayer };
export type FriendsOverview = {
  friends: SocialPlayer[];
  incoming: FriendRequest[];
  outgoing: FriendRequest[];
  blocked: SocialPlayer[];
};
export type PlayerLookup = {
  player: SocialPlayer;
  relationship: "none" | "friend" | "incoming" | "outgoing" | "blocked";
  requestId?: string;
};
export type FriendAction = {
  kind:
    | "request"
    | "accept"
    | "decline"
    | "cancel"
    | "remove"
    | "block"
    | "unblock";
  targetId: string;
  requestId?: string;
  idempotencyKey: string;
};
export type FriendsSource = {
  read: (signal: AbortSignal) => Promise<FriendsOverview>;
  find: (username: string, signal: AbortSignal) => Promise<PlayerLookup | null>;
  act: (action: FriendAction, signal: AbortSignal) => Promise<FriendsOverview>;
};
export class SocialFault extends Error {
  constructor(
    public kind:
      | "unavailable"
      | "session"
      | "rate-limit"
      | "conflict"
      | "request",
    // Server rejection code when the server definitely refused (nothing changed); absent when the outcome is unknown.
    public code?: string,
  ) {
    super(kind);
  }
}
// Definite refusals of a friend command and what to tell the player. Anything else is an unknown outcome.
export const definiteRefusals: Record<string, string> = {
  PLAYER_UNAVAILABLE: "That player is unavailable.",
  UNBLOCK_FIRST: "Unblock this player first.",
  LIMIT_REACHED:
    "Limit reached: up to 100 friends, 100 sent requests and 100 blocked players.",
  RATE_LIMITED: "Too many changes. Wait a few minutes and try again.",
  INVALID_REQUEST: "That change could not be sent. Refresh and try again.",
};
export const unavailableFriendsSource: FriendsSource = {
  async read() {
    throw new SocialFault("unavailable");
  },
  async find() {
    throw new SocialFault("unavailable");
  },
  async act() {
    throw new SocialFault("unavailable");
  },
};
export const exactUsername = (s: unknown): s is string =>
  typeof s === "string" && /^[a-z0-9_]{3,20}$/.test(s);
export function validateSummary(value: PlayerSummary): PlayerSummary {
  if (
    !value ||
    typeof value.username !== "string" ||
    !exactUsername(value.username) ||
    (value.rank !== null &&
      (typeof value.rank !== "string" ||
        value.rank.length > 32 ||
        !/^[1-9]\d*$/.test(value.rank))) ||
    (value.returnBps !== null &&
      (typeof value.returnBps !== "string" ||
        value.returnBps.length > 32 ||
        !/^-?\d+$/.test(value.returnBps)))
  )
    throw new SocialFault("request");
  return {
    username: value.username,
    rank: value.rank,
    returnBps: value.returnBps,
  };
}
function player(p: SocialPlayer): SocialPlayer {
  if (!p || typeof p.id !== "string" || !p.id || p.id.length > 128)
    throw new SocialFault("request");
  const allowed = new Set(["id", "username", "rank", "returnBps"]);
  if (Object.keys(p).some((k) => !allowed.has(k)))
    throw new SocialFault("request");
  return { id: p.id, ...validateSummary(p) };
}
export function validateFriends(data: FriendsOverview): FriendsOverview {
  if (!data) throw new SocialFault("request");
  for (const list of [data.friends, data.incoming, data.outgoing, data.blocked])
    if (!Array.isArray(list) || list.length > 100)
      throw new SocialFault("request");
  const requests = (list: FriendRequest[]) => {
    const ids = new Set<string>(),
      targets = new Set<string>();
    return list.map((r) => {
      if (
        !r ||
        !r.id ||
        typeof r.id !== "string" ||
        r.id.length > 128 ||
        ids.has(r.id) ||
        targets.has(r.player?.id)
      )
        throw new SocialFault("request");
      ids.add(r.id);
      targets.add(r.player.id);
      return { id: r.id, player: player(r.player) };
    });
  };
  const blocked = data.blocked.map(player),
    hidden = new Set(blocked.map((p) => p.id));
  return {
    friends: data.friends.map(player).filter((p) => !hidden.has(p.id)),
    incoming: requests(data.incoming).filter((r) => !hidden.has(r.player.id)),
    outgoing: requests(data.outgoing).filter((r) => !hidden.has(r.player.id)),
    blocked,
  };
}
export function validateLookup(
  result: PlayerLookup | null,
): PlayerLookup | null {
  if (result === null) return null;
  if (
    !result ||
    !["none", "friend", "incoming", "outgoing", "blocked"].includes(
      result.relationship,
    )
  )
    throw new SocialFault("request");
  if (
    ["incoming", "outgoing"].includes(result.relationship) &&
    (!result.requestId || typeof result.requestId !== "string")
  )
    throw new SocialFault("request");
  return {
    player: player(result.player),
    relationship: result.relationship,
    requestId: result.requestId,
  };
}
export function friendActionMessage(
  kind: FriendAction["kind"],
  id: string,
  next: FriendsOverview,
): string {
  if (kind === "request")
    return next.friends.some((p) => p.id === id)
      ? "You are friends."
      : next.outgoing.some((r) => r.player.id === id)
        ? "Request sent."
        : "List updated. No request is pending.";
  if (kind === "accept")
    return next.friends.some((p) => p.id === id)
      ? "Friend request accepted."
      : next.incoming.some((r) => r.player.id === id)
        ? "List updated. The request is still pending."
        : "The request is no longer pending. List updated.";
  if (kind === "block")
    return next.blocked.some((p) => p.id === id)
      ? "Player blocked."
      : "List updated.";
  if (kind === "unblock")
    return next.blocked.some((p) => p.id === id)
      ? "List updated."
      : "Player unblocked.";
  if (kind === "remove")
    return next.friends.some((p) => p.id === id)
      ? "List updated."
      : "Friend removed.";
  if (kind === "decline")
    return next.incoming.some((r) => r.player.id === id)
      ? "List updated. The request is still pending."
      : "Request declined.";
  return next.outgoing.some((r) => r.player.id === id)
    ? "List updated. The request is still pending."
    : "Request is no longer pending.";
}
// What a player types into a username box: tolerate "@name", spaces and capitals; the server matches exactly.
export const usernameFromInput = (s: string) =>
  s.trim().replace(/^@+/, "").trim().toLowerCase();

export type AddFriendOutcome =
  | "sent"
  | "friends"
  | "already-friends"
  | "already-sent"
  | "blocked-by-you"
  | "unavailable";
export const addFriendMessages: Record<AddFriendOutcome, string> = {
  sent: "Friend request sent.",
  friends: "You are now friends.",
  "already-friends": "You are already friends.",
  "already-sent": "Request already sent. Waiting for them to accept.",
  "blocked-by-you": "You blocked this player. Unblock them on Friends first.",
  unavailable: "This player can’t be added right now.",
};
// One tap from a player card: look the player up, then send a request. If they already asked you, the
// server turns the request into an acceptance, so this also accepts. Outcomes come from the server's answer.
export async function addFriend(
  source: FriendsSource,
  username: string,
  signal: AbortSignal,
): Promise<AddFriendOutcome> {
  const look = validateLookup(await source.find(username, signal));
  if (!look) return "unavailable";
  if (look.relationship === "friend") return "already-friends";
  if (look.relationship === "outgoing") return "already-sent";
  if (look.relationship === "blocked") return "blocked-by-you";
  const next = validateFriends(
    await source.act(
      { kind: "request", targetId: look.player.id, idempotencyKey: crypto.randomUUID() },
      signal,
    ),
  );
  if (next.friends.some((p) => p.id === look.player.id)) return "friends";
  if (next.outgoing.some((r) => r.player.id === look.player.id)) return "sent";
  return "unavailable";
}
