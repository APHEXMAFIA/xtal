import test from "node:test";
import assert from "node:assert/strict";
import { withSeasonNumbers } from "../lib/season-numbers";
import { seasonLabel } from "../lib/wire";
import { validateProfileWire } from "../lib/wire-api";

const at = "2026-11-02T02:01:00Z";
const profile = {
  username: "orbit_test",
  current: { season: { id: "3", starts_at: at, ends_at: "2026-11-16T02:00:00Z", status: "open" }, ranked: false, rank: null, pct_return_bps: null, players: "4" },
  history: [
    { season_id: "2", starts_at: at, ends_at: "2026-11-09T02:00:00Z", rank: "3", pct_return_bps: "1250", players: "21" },
    { season_id: "7", starts_at: at, ends_at: at, rank: "1", pct_return_bps: "0", players: "4" },
  ],
};
const seasons = [
  { id: "3", starts_at: at, ends_at: "2026-11-16T02:00:00Z", status: "open", number: 2 },
  { id: "2", starts_at: at, ends_at: "2026-11-09T02:00:00Z", status: "closed", number: 1 },
];

test("the profile names seasons by their display number, the way the leaderboard does", () => {
  const p = validateProfileWire(withSeasonNumbers(profile, seasons));
  assert.equal(seasonLabel(p.current.season!), "Season 2");
  assert.equal(seasonLabel({ id: p.history[0].season_id, number: p.history[0].number }), "Season 1");
  // A season missing from the list keeps its id.
  assert.equal(p.history[1].number, null);
  assert.equal(seasonLabel({ id: p.history[1].season_id, number: p.history[1].number }), "Season 7");
});

test("without a season list the profile is unchanged and labels fall back to the id", () => {
  assert.equal(withSeasonNumbers(profile, null), profile);
  const p = validateProfileWire(profile);
  assert.equal(seasonLabel(p.current.season!), "Season 3");
});

test("a malformed display number is rejected", () => {
  const bad = { ...profile, history: [{ ...profile.history[0], number: "1" }] };
  assert.throws(() => validateProfileWire(bad));
});
