import test from "node:test";
import assert from "node:assert/strict";
import { formatAmount, validAmount } from "../lib/format";
test("format preserves integer values above JS safe integer boundary", () => {
  assert.equal(
    formatAmount({ atoms: "900719925474099312345", scale: 2, unit: "CR" }),
    "9,007,199,254,740,993,123.45",
  );
  assert.equal(formatAmount({ atoms: "-1", scale: 3, unit: "COIN" }), "−0.001");
  assert.equal(
    formatAmount({ atoms: "10000", scale: 0, unit: "CR" }),
    "10,000",
  );
});
test("intent validation follows explicit backend scale without floating point", () => {
  assert.ok(validAmount("900719925474099312345", 0));
  assert.ok(validAmount("0.001", 3));
  for (const value of ["1.1", "0", "-100", "1e3", "NaN", "1,000", " 1", "1."])
    assert.equal(validAmount(value, 0), false, value);
  assert.equal(validAmount("0.0001", 3), false);
});
test("malformed scale and financial atoms are rejected", () => {
  for (const scale of [-1, 0.5, 31])
    assert.throws(() => formatAmount({ atoms: "100", scale, unit: "CR" }));
  assert.throws(() => formatAmount({ atoms: "1.5", scale: 0, unit: "CR" }));
});
