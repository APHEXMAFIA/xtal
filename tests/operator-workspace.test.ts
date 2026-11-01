import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OperatorWorkspace } from "../components/operator/operator-workspace";

test("operator presentation renders supplied data without mutation controls", () => {
  const snapshot = { observedAt: "2026-11-01T12:00:00Z", players: [{ username: "synthetic_player", status: "Active", cash: "50.00 XT", netWorth: "50.00 XT", rank: "1", seasonReturn: "+0.00%", queue: "Admitted", holdings: [], trades: [] }], engine: "On", trading: "Open", admission: "Waiting", jobs: "Healthy", invariants: "Clear", backup: "Unverified" };
  const html = renderToStaticMarkup(createElement(OperatorWorkspace, { snapshot }));
  assert.match(html, /synthetic_player/);
  assert.match(html, /50\.00 XT/);
  assert.match(html, /Actions unavailable/);
  assert.doesNotMatch(html, /(?:Halt|Suspend|Delete|Adjust balance)/);
  assert.match(html, /aria-expanded="false"/);
});
