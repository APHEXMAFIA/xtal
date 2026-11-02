import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OperatorWorkspace } from "../components/operator/operator-workspace";

test("operator presentation renders supplied data and keeps confirmation closed", () => {
  const snapshot = { observedAt: "2026-11-01T12:00:00Z", players: [{ username: "synthetic_player", status: "active", cash: "50.00 XT", netWorth: "50.00 XT", rank: "1", seasonReturn: "+0.00%", queue: "Admitted", holdings: [], trades: [] }], engine: "On", trading: "Open", admission: "Waiting", jobs: "Healthy", invariants: "Clear", backup: "Unverified", alerts: [], invites: { unused: "0", revoked: "0", used: "0" } };
  const html = renderToStaticMarkup(createElement(OperatorWorkspace, { snapshot, pending: null, notice: "", codes: [], busy: false, onReview: () => {}, onConfirm: () => {}, onDismiss: () => {} }));
  assert.match(html, /synthetic_player/);
  assert.match(html, /50\.00 XT/);
  assert.match(html, /Review pause/);
  assert.doesNotMatch(html, /Confirm action/);
  assert.match(html, /aria-expanded="false"/);
});
