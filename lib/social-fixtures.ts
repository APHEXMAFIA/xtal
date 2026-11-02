// Fictional, in-memory transport for explicitly labeled development previews only.
import {
  SocialFault,
  type FriendsSource,
  type FriendsOverview,
  type SocialPlayer,
  type PlayerLookup,
} from "./social";
const players: SocialPlayer[] = [
  { id: "demo-orbit", username: "orbit_qa", rank: "2", returnBps: "425" },
  { id: "demo-pixel", username: "pixel_qa", rank: "7", returnBps: "-100" },
  { id: "demo-solar", username: "solar_qa", rank: "11", returnBps: "20" },
  { id: "demo-nova", username: "nova_qa", rank: "4", returnBps: "300" },
];
export function createDemoFriendsSource({
  delay = 350,
  failActionOnce = false,
  empty = false,
}: {
  delay?: number;
  failActionOnce?: boolean;
  empty?: boolean;
} = {}): FriendsSource {
  const state: FriendsOverview = {
    friends: [players[0]],
    incoming: [{ id: "incoming-demo", player: players[1] }],
    outgoing: [{ id: "outgoing-demo", player: players[2] }],
    blocked: [],
  };
  if (empty) {
    state.friends = [];
    state.incoming = [];
    state.outgoing = [];
  }
  const completed = new Map<string, FriendsOverview>();
  const wait = (signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      }, delay);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  const read = () =>
    structuredClone({
      ...state,
      friends: state.friends.filter(
        (p) => !state.blocked.some((b) => b.id === p.id),
      ),
    });
  return {
    async read(signal) {
      await wait(signal);
      return read();
    },
    async find(username, signal) {
      await wait(signal);
      if (username === "limited_qa") throw new SocialFault("rate-limit");
      if (username === "expired_qa") throw new SocialFault("session");
      const player = players.find((p) => p.username === username);
      if (!player) return null;
      let relationship: PlayerLookup["relationship"] = "none",
        requestId: string | undefined;
      if (state.blocked.some((p) => p.id === player.id))
        relationship = "blocked";
      else if (state.friends.some((p) => p.id === player.id))
        relationship = "friend";
      else {
        const incoming = state.incoming.find((r) => r.player.id === player.id),
          outgoing = state.outgoing.find((r) => r.player.id === player.id);
        if (incoming) {
          relationship = "incoming";
          requestId = incoming.id;
        } else if (outgoing) {
          relationship = "outgoing";
          requestId = outgoing.id;
        }
      }
      return { player: structuredClone(player), relationship, requestId };
    },
    async act(action, signal) {
      await wait(signal);
      if (failActionOnce) {
        failActionOnce = false;
        throw new SocialFault("request");
      }
      if (completed.has(action.idempotencyKey))
        return structuredClone(completed.get(action.idempotencyKey)!);
      const p = players.find((p) => p.id === action.targetId);
      if (!p) throw new SocialFault("conflict");
      if (state.blocked.some((b) => b.id === p.id) && action.kind !== "unblock")
        throw new SocialFault("conflict");
      const clearRequests = () => {
        state.incoming = state.incoming.filter((r) => r.player.id !== p.id);
        state.outgoing = state.outgoing.filter((r) => r.player.id !== p.id);
      };
      if (action.kind === "request") {
        if (state.incoming.some((r) => r.player.id === p.id)) {
          clearRequests();
          if (!state.friends.some((f) => f.id === p.id)) state.friends.push(p);
        } else if (
          !state.friends.some((f) => f.id === p.id) &&
          !state.outgoing.some((r) => r.player.id === p.id)
        )
          state.outgoing.push({
            id: "demo-" + action.idempotencyKey,
            player: p,
          });
      } else if (action.kind === "accept") {
        if (
          !state.incoming.some(
            (r) => r.id === action.requestId && r.player.id === p.id,
          )
        )
          throw new SocialFault("conflict");
        clearRequests();
        if (!state.friends.some((f) => f.id === p.id)) state.friends.push(p);
      } else if (action.kind === "decline")
        state.incoming = state.incoming.filter(
          (r) => r.id !== action.requestId,
        );
      else if (action.kind === "cancel")
        state.outgoing = state.outgoing.filter(
          (r) => r.id !== action.requestId,
        );
      else if (action.kind === "remove")
        state.friends = state.friends.filter((f) => f.id !== p.id);
      else if (action.kind === "block") {
        if (!state.blocked.some((b) => b.id === p.id)) state.blocked.push(p);
      } else if (action.kind === "unblock")
        state.blocked = state.blocked.filter((b) => b.id !== p.id);
      const result = read();
      completed.set(action.idempotencyKey, result);
      return result;
    },
  };
}
