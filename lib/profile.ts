import { formatAmount } from "./format";

/** Own-profile view model; the live adapter reads the documented authenticated profile endpoint. */
export type SeasonResult = {
  id: string;
  label: string;
  rank: string | null;
  returnBps: string | null;
};
export type PlayerProfile = {
  username: string;
  currentSeason: SeasonResult | null;
  history: SeasonResult[];
};
export type ProfileResult =
  | { kind: "ready"; profile: PlayerProfile }
  | { kind: "signed-out" | "expired" | "missing" };
export type ProfileSource = {
  read: (signal: AbortSignal) => Promise<ProfileResult>;
  /** Supply only a real session revocation function, never a mock success. */
  signOut?: () => Promise<void>;
  /** Optional bridge to the real auth provider's session-change notifications. */
  subscribe?: (onSessionChange: () => void) => () => void;
};
export class ProfileFault extends Error {
  constructor(public kind: "unavailable" | "request") {
    super(kind);
  }
}
export const unavailableProfileSource: ProfileSource = {
  async read() {
    throw new ProfileFault("unavailable");
  },
};
export function validateProfile(profile: PlayerProfile): PlayerProfile {
  if (
    !profile ||
    typeof profile.username !== "string" ||
    !profile.username.trim() ||
    /[@\u0000-\u001f\u007f]/.test(profile.username)
  )
    throw new ProfileFault("request");
  if (!Array.isArray(profile.history)) throw new ProfileFault("request");
  const ids = new Set<string>();
  for (const result of [
    ...(profile.currentSeason ? [profile.currentSeason] : []),
    ...profile.history,
  ]) {
    if (
      !result ||
      typeof result.id !== "string" ||
      !result.id ||
      ids.has(result.id) ||
      typeof result.label !== "string" ||
      !result.label.trim()
    )
      throw new ProfileFault("request");
    ids.add(result.id);
    if (
      result.rank !== null &&
      (typeof result.rank !== "string" || !/^[1-9]\d*$/.test(result.rank))
    )
      throw new ProfileFault("request");
    if (
      result.returnBps !== null &&
      (typeof result.returnBps !== "string" ||
        !/^-?\d+$/.test(result.returnBps))
    )
      throw new ProfileFault("request");
  }
  return profile;
}
export function formatRank(rank: string | null) {
  return rank === null
    ? "Unranked"
    : `#${formatAmount({ atoms: rank, scale: 0, unit: "" })}`;
}
export function formatReturn(bps: string | null) {
  if (bps === null) return "Unavailable";
  return `${BigInt(bps) > 0n ? "+" : ""}${formatAmount({ atoms: bps, scale: 2, unit: "" })}%`;
}
export function returnDirection(bps: string | null) {
  return bps === null || BigInt(bps) === 0n
    ? "neutral"
    : BigInt(bps) > 0n
      ? "positive"
      : "negative";
}
