import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OperatorWorkspace, type OperatorSnapshot } from "../components/operator/operator-workspace";
import { operatorEnabled, operatorRequest } from "../lib/server/operator";
import { canonicalPayload, confirmationReady, reviewRequest, sanitizeCodes, sanitizePreview } from "../lib/operator-actions";

const snapshot: OperatorSnapshot = {
  observedAt: "2026-11-01T12:00:00Z",
  players: [{ username: "synthetic_player", status: "active", cash: "90.00 XT", netWorth: "90.00 XT", rank: "1", seasonReturn: "+0.00%", queue: "admitted", holdings: [], trades: [] }],
  engine: "disabled", trading: "enabled", admission: "See per-player admission state", jobs: "Not verified", invariants: "Not run", backup: "Not verified",
  alerts: [{ id: "4", kind: "invariant_violation", createdAt: "2026-11-01T12:00:00Z", open: true, detail: "wallet_vs_ledger" }],
  invites: { unused: "2", revoked: "0", used: "1" },
};
const handlers = { onReview: () => {}, onConfirm: () => {}, onDismiss: () => {} };

test("operator controls stay hidden until a reviewed action is waiting", () => {
  const html = renderToStaticMarkup(createElement(OperatorWorkspace, { snapshot, pending: null, notice: "", codes: [], busy: false, ...handlers }));
  assert.match(html, /synthetic_player/);
  assert.match(html, /Review pause/);
  assert.match(html, /Review suspend/);
  assert.match(html, /Review transfer/);
  assert.doesNotMatch(html, /Confirm action/);
  assert.match(html, /cannot create cash/);
});

test("confirmation stays disabled until the operator types CONFIRM", () => {
  const html = renderToStaticMarkup(createElement(OperatorWorkspace, {
    snapshot, notice: "", codes: [], busy: false, ...handlers,
    pending: {
      operationId: "11111111-1111-4111-8111-111111111111", action: "adjust_balance", reason: "correct a duplicate grant",
      payload: { from: "synthetic_player", to: "other_player", amount: "1000" },
      preview: { from: "synthetic_player", to: "other_player", amount: "1000", from_cash: "9000", from_cash_after: "8000", to_cash: "10000", to_cash_after: "11000" },
      expiresAt: "2026-11-01T12:05:00Z",
    },
  }));
  assert.match(html, /Confirm action/);
  assert.match(html, /10\.00 XT/);
  assert.match(html, /disabled=""/);
  assert.equal(confirmationReady(""), false);
  assert.equal(confirmationReady("confirm"), false);
  assert.equal(confirmationReady("CONFIRM"), true);
});

test("balance review rejects a one-sided or same-player edit", () => {
  assert.equal(reviewRequest("adjust_balance", { from: "alpha", to: "alpha", amount: "100" }, "move cash"), null);
  assert.equal(reviewRequest("adjust_balance", { from: "alpha", to: "beta", amount: "0" }, "move cash"), null);
  assert.equal(reviewRequest("adjust_balance", { from: "alpha", to: "beta", amount: "10.5" }, "move cash"), null);
  assert.equal(reviewRequest("adjust_balance", { from: "alpha", to: "beta", amount: "100" }, " "), null);
  assert.deepEqual(reviewRequest("adjust_balance", { from: "alpha", to: "beta", amount: "100" }, " fix ledger "), {
    action: "adjust_balance", payload: { amount: "100", from: "alpha", to: "beta" }, reason: "fix ledger",
  });
  assert.equal(canonicalPayload("adjust_balance", { amount: 100, from: "alpha", to: "beta" }), null);
  assert.equal(canonicalPayload("pause_trading", { halt: true }), null);
});

test("preview sanitizing drops identifiers that are not part of the contract", () => {
  assert.deepEqual(sanitizePreview({ from: "alpha", user_id: "11111111-1111-4111-8111-111111111111", nested: { secret: "x" }, checks: ["transfer_pair", "nope!"] }), {
    from: "alpha", checks: ["transfer_pair"],
  });
  assert.deepEqual(sanitizeCodes(["ABCD2345", "not-a-code"]), []);
  assert.deepEqual(sanitizeCodes(["ABCD2345"]), ["ABCD2345"]);
});

test("operator actions stay off unless the server flag is exactly true", async () => {
  const prior = process.env.XTAL_OPERATOR_ENABLED;
  const origin = process.env.XTAL_OPERATOR_ORIGIN;
  try {
    delete process.env.XTAL_OPERATOR_ENABLED;
    for (const operation of ["prepare", "commit"]) {
      const response = await operatorRequest(new Request("https://xtal.invalid/api/operator/" + operation, { method: "POST", headers: { origin: "https://xtal.invalid", "content-type": "application/json" }, body: "{}" }), operation);
      assert.equal(response.status, 404);
      assert.match(response.headers.get("cache-control")!, /no-store/);
    }
    process.env.XTAL_OPERATOR_ENABLED = "true";
    process.env.XTAL_OPERATOR_ORIGIN = "https://xtal.invalid";
    const denied = await operatorRequest(new Request("https://xtal.invalid/api/operator/prepare", {
      method: "POST", headers: { origin: "https://attacker.invalid", "content-type": "application/json" }, body: JSON.stringify({ action: "pause_trading", payload: {}, reason: "stop the market" }),
    }), "prepare");
    assert.equal(denied.status, 403);
    const invalid = await operatorRequest(new Request("https://xtal.invalid/api/operator/prepare", {
      method: "POST", headers: { origin: "https://xtal.invalid", "sec-fetch-site": "same-origin", "content-type": "application/json" },
      body: JSON.stringify({ action: "adjust_balance", payload: { from: "alpha", to: "alpha", amount: "100" }, reason: "mint cash" }),
    }), "prepare");
    assert.equal(invalid.status, 400);
    assert.equal(operatorEnabled(), true);
  } finally {
    if (prior === undefined) delete process.env.XTAL_OPERATOR_ENABLED; else process.env.XTAL_OPERATOR_ENABLED = prior;
    if (origin === undefined) delete process.env.XTAL_OPERATOR_ORIGIN; else process.env.XTAL_OPERATOR_ORIGIN = origin;
  }
});
