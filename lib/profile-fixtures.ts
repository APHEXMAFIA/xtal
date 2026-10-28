import type { PlayerProfile } from "./profile";
// Explicitly fictional profile, loaded by server pages only in development preview.
export const demoProfileUsername = "orbit";
export const demoProfile: PlayerProfile = {
  username: demoProfileUsername,
  currentSeason: {
    id: "demo-current",
    label: "Sample season",
    rank: "7",
    returnBps: "1284",
  },
  history: [
    { id: "demo-03", label: "Season 03", rank: "12", returnBps: "640" },
    { id: "demo-02", label: "Season 02", rank: "24", returnBps: "-325" },
    { id: "demo-01", label: "Season 01", rank: "9", returnBps: "915" },
  ],
};
export const profileScenarios = [
  "default",
  "error-once",
  "missing",
  "no-season",
  "unranked",
  "empty",
  "signed-out",
  "expired",
  "long",
  "loading",
] as const;
export type ProfileScenario = (typeof profileScenarios)[number];
export function profileFixture(scenario: ProfileScenario): PlayerProfile {
  const profile = structuredClone(demoProfile);
  if (scenario === "no-season") profile.currentSeason = null;
  if (scenario === "unranked" && profile.currentSeason) {
    profile.currentSeason.rank = null;
    profile.currentSeason.returnBps = null;
  }
  if (scenario === "empty") profile.history = [];
  if (scenario === "long") {
    profile.username =
      "a_very_long_pseudonymous_username_for_layout_verification_only_00000000000000000000";
    profile.currentSeason = {
      id: "demo-current",
      label: "Sample season",
      rank: "900719925474099312345",
      returnBps: "900719925474099312345",
    };
  }
  return profile;
}
