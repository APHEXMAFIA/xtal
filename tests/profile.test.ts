import test from "node:test";
import assert from "node:assert/strict";
import {
  formatRank,
  formatReturn,
  returnDirection,
  validateProfile,
  unavailableProfileSource,
} from "../lib/profile";
import { profileFixture } from "../lib/profile-fixtures";

test("rank and backend return formatting preserve large integers exactly", () => {
  assert.equal(
    formatRank("900719925474099312345"),
    "#900,719,925,474,099,312,345",
  );
  assert.equal(
    formatReturn("900719925474099312345"),
    "+9,007,199,254,740,993,123.45%",
  );
  assert.equal(formatReturn("-325"), "−3.25%");
  assert.equal(formatReturn("0"), "0.00%");
  assert.equal(formatRank(null), "Unranked");
  assert.equal(formatReturn(null), "Unavailable");
  assert.equal(returnDirection(null), "neutral");
  assert.equal(returnDirection("-1"), "negative");
});
test("profile validation rejects internal addresses and malformed authoritative results", () => {
  const fixture = profileFixture("default");
  assert.equal(validateProfile(fixture), fixture);
  assert.throws(() =>
    validateProfile({ ...fixture, username: "private@internal.invalid" }),
  );
  assert.throws(() =>
    validateProfile({
      ...fixture,
      currentSeason: { ...fixture.currentSeason!, rank: "1.5" },
    }),
  );
  assert.throws(() =>
    validateProfile({
      ...fixture,
      currentSeason: { ...fixture.currentSeason!, returnBps: "1e3" },
    }),
  );
  assert.throws(() =>
    validateProfile({
      ...fixture,
      history: [fixture.history[0], fixture.history[0]],
    }),
  );
});
test("missing seasons, unranked and empty history retain distinct meaning", () => {
  assert.equal(
    validateProfile(profileFixture("no-season")).currentSeason,
    null,
  );
  assert.equal(
    validateProfile(profileFixture("unranked")).currentSeason?.rank,
    null,
  );
  assert.equal(validateProfile(profileFixture("empty")).history.length, 0);
});
test("unconnected source cannot fake a profile or successful sign-out", async () => {
  assert.equal(unavailableProfileSource.signOut, undefined);
  await assert.rejects(
    unavailableProfileSource.read(new AbortController().signal),
  );
});
