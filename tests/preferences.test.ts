import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PREFERENCES,
  preferenceAmountError,
  preferenceKey,
  readPreferences,
  writePreferences,
  clearPreferences,
  type PreferenceStorage,
} from "../lib/preferences";
function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}
test("optional defaults validate exact positive whole units without reinterpretation", () => {
  for (const amount of ["", "1", "00025", "9223372036854775807"])
    assert.equal(preferenceAmountError(amount), null);
  for (const amount of [
    "0",
    "-1",
    "1.5",
    "1e3",
    "12abc",
    " 25",
    "9223372036854775808",
  ])
    assert.ok(preferenceAmountError(amount));
});
test("versioned persistence retains precision and separates accounts and unrelated records", () => {
  const storage = memory();
  storage.setItem("other-record", "keep");
  const a = { ...DEFAULT_PREFERENCES, defaultBuyAmount: "9007199254740993" };
  writePreferences(storage, "player:a", a);
  writePreferences(storage, "player:b", {
    ...DEFAULT_PREFERENCES,
    defaultBuyAmount: "75",
  });
  assert.deepEqual(readPreferences(storage, "player:a").preferences, a);
  assert.equal(
    readPreferences(storage, "player:b").preferences.defaultBuyAmount,
    "75",
  );
  clearPreferences(storage, "player:a");
  assert.deepEqual(
    readPreferences(storage, "player:a").preferences,
    DEFAULT_PREFERENCES,
  );
  assert.equal(
    readPreferences(storage, "player:b").preferences.defaultBuyAmount,
    "75",
  );
  assert.equal(storage.getItem("other-record"), "keep");
});
test("malformed or future data uses defaults without overwriting saved records", () => {
  const storage = memory();
  for (const raw of [
    "null",
    "{bad",
    JSON.stringify({ version: 2, preferences: DEFAULT_PREFERENCES }),
    JSON.stringify({
      version: 1,
      preferences: { ...DEFAULT_PREFERENCES, defaultBuyAmount: "1e3" },
    }),
  ]) {
    storage.setItem(preferenceKey("a"), raw);
    const result = readPreferences(storage, "a");
    assert.deepEqual(result.preferences, DEFAULT_PREFERENCES);
    assert.ok(result.warning);
    assert.equal(storage.getItem(preferenceKey("a")), raw);
  }
});
test("storage failures remain explicit and invalid writes never persist", () => {
  const blocked: PreferenceStorage = {
    getItem() {
      throw Error("blocked");
    },
    setItem() {
      throw Error("quota");
    },
    removeItem() {
      throw Error("blocked");
    },
  };
  assert.ok(readPreferences(blocked, "a").warning);
  assert.throws(() => writePreferences(blocked, "a", DEFAULT_PREFERENCES));
  assert.throws(() => clearPreferences(blocked, "a"));
  const storage = memory();
  assert.throws(() =>
    writePreferences(storage, "a", {
      ...DEFAULT_PREFERENCES,
      defaultBuyAmount: "-1",
    }),
  );
  assert.equal(storage.data.size, 0);
});
