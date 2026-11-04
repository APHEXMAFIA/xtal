import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  COMEBACK_FLOOR,
  comebackApi,
  comebackText,
  comebackView,
  shouldCheckComeback,
  validateComebackClaim,
  validateComebackStatus,
  type ComebackStatus,
} from "../lib/comeback";
import { clockTime } from "../lib/pump-guard";
import { fromDbError } from "../lib/server/http";
import { messages, WireError } from "../lib/wire-api";
import { ComebackPanel } from "../components/comeback-card";

const nextAt = "2026-11-04T08:00:00+00:00";
const eligible: ComebackStatus = { enabled: true, floor: "1000", netWorth: "437", claimedToday: false, eligible: true, amount: "563", nextAt };
const claim = { amount: "563", walletCash: "1000", startCash: "5563", netWorth: "1000", nextAt };

test("comeback status: off needs only the floor, on needs every field, malformed fails closed", () => {
  // get_comeback with no open season (or no wallet) and with COMEBACK_FLOOR_CASH = 0.
  assert.deepEqual(validateComebackStatus({ enabled: false, floor: "1000" }), { enabled: false, floor: "1000" });
  assert.deepEqual(validateComebackStatus({ enabled: false, floor: "0", netWorth: "12", claimedToday: false, eligible: false, amount: "0", nextAt }), { enabled: false, floor: "0" });
  assert.deepEqual(validateComebackStatus({ ...eligible, extra: "ignored" }), eligible);
  const unavailable = (e: unknown) => e instanceof WireError && e.code === "UNAVAILABLE";
  for (const bad of [
    null,
    [],
    { enabled: "yes", floor: "1000" },
    { enabled: false, floor: 1000 },
    { enabled: false, floor: "-1" },
    { ...eligible, netWorth: undefined },
    { ...eligible, netWorth: "4.37" },
    { ...eligible, amount: 563 },
    { ...eligible, claimedToday: "false" },
    { ...eligible, eligible: null },
    { ...eligible, nextAt: "tomorrow" },
  ])
    assert.throws(() => validateComebackStatus(bad), unavailable, JSON.stringify(bad));
  assert.deepEqual(validateComebackClaim(claim), claim);
  for (const bad of [{ ...claim, amount: "0" }, { ...claim, startCash: null }, { ...claim, walletCash: "1e3" }, { ...claim, nextAt: 0 }])
    assert.throws(() => validateComebackClaim(bad), unavailable, JSON.stringify(bad));
});

test("comeback API reads with GET and claims with a JSON POST to /api/xtal/comeback", async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const transport = (body: unknown, status = 200): typeof fetch => async (path, init) => {
    calls.push({ path: String(path), init });
    return new Response(JSON.stringify(body), { status });
  };
  assert.deepEqual(await comebackApi.status(undefined, transport({ v: 1, comeback: eligible })), eligible);
  assert.deepEqual(await comebackApi.claim(transport({ v: 1, comeback: claim })), claim);
  assert.equal(calls[0].path, "/api/xtal/comeback");
  assert.equal(calls[0].init?.method, "GET");
  assert.equal(calls[1].path, "/api/xtal/comeback");
  assert.equal(calls[1].init?.method, "POST");
  assert.equal(calls[1].init?.body, "{}");
  assert.deepEqual(calls[1].init?.headers, { "Content-Type": "application/json" });
  for (const code of ["NOT_ELIGIBLE", "ALREADY_CLAIMED", "COMEBACK_OFF", "SEASON_CLOSED", "TRADING_HALTED"])
    await assert.rejects(comebackApi.claim(transport({ v: 1, error: { code } }, 409)), (e: unknown) => {
      assert.ok(e instanceof WireError);
      assert.equal(e.code, code);
      assert.equal(e.message, messages[code]);
      return true;
    });
  await assert.rejects(comebackApi.claim(transport({ v: 1, error: { code: "SESSION_EXPIRED" } }, 401)), (e: unknown) => e instanceof WireError && e.code === "SESSION_EXPIRED");
});

test("claim_comeback rejections map to stable public codes with their own messages", async () => {
  const raised = (code: string) => ({ code: "XT400", message: code });
  for (const [code, status] of [["NOT_ELIGIBLE", 409], ["ALREADY_CLAIMED", 409], ["COMEBACK_OFF", 409], ["SEASON_CLOSED", 409], ["TRADING_HALTED", 409], ["NOT_A_PLAYER", 403], ["ACCOUNT_SUSPENDED", 403]] as const) {
    const r = fromDbError(raised(code));
    assert.equal(r.status, status, code);
    assert.deepEqual(await r.json(), { v: 1, error: { code } });
  }
  assert.equal(fromDbError(raised("NOT_AUTHENTICATED")).status, 401);
  for (const code of ["NOT_ELIGIBLE", "ALREADY_CLAIMED", "COMEBACK_OFF"]) {
    assert.ok(messages[code], code);
    assert.doesNotMatch(messages[code], /—/);
  }
});

test("comeback route rejects cross-site and non-JSON claims before reading the session", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:9";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??= "dummy";
  const { POST } = await import("../app/api/xtal/comeback/route");
  const post = (headers: Record<string, string>, body = "{}") =>
    POST(new Request("http://127.0.0.1/api/xtal/comeback", { method: "POST", headers: { host: "127.0.0.1", ...headers }, body }));
  const crossSite = await post({ origin: "https://evil.example", "content-type": "application/json" });
  assert.equal(crossSite.status, 403);
  assert.deepEqual(await crossSite.json(), { v: 1, error: { code: "FORBIDDEN" } });
  const form = await post({ origin: "http://127.0.0.1", "content-type": "application/x-www-form-urlencoded" }, "a=1");
  assert.equal(form.status, 400);
  assert.deepEqual(await form.json(), { v: 1, error: { code: "INVALID_REQUEST" } });
});

test("status is only fetched below the 10 XT floor or when the net worth is unknown", () => {
  const player = (net_worth: string | null, in_season = true) => ({ in_season, net_worth });
  assert.equal(COMEBACK_FLOOR, "1000");
  assert.equal(shouldCheckComeback(player("999"), "open"), true);
  assert.equal(shouldCheckComeback(player("0"), "open"), true);
  assert.equal(shouldCheckComeback(player("1000"), "open"), false);
  assert.equal(shouldCheckComeback(player("5000"), "open"), false);
  assert.equal(shouldCheckComeback(player(null), "open"), true);
  assert.equal(shouldCheckComeback(player("999", false), "open"), false);
  for (const status of ["closed", "halted", undefined]) assert.equal(shouldCheckComeback(player("10"), status), false);
  // Once the server's floor is known, it is the one used.
  assert.equal(shouldCheckComeback(player("1500"), "open", "2000"), true);
  assert.equal(shouldCheckComeback(player("10"), "open", "0"), false);
});

test("the card follows live prices, hides when off or above the floor, and reports the claim", () => {
  // The amount follows the net worth this tab has now, not the one the status was read at.
  assert.deepEqual(comebackView(eligible, "612", null), { kind: "eligible", netWorth: "612", amount: "388", floor: "1000" });
  assert.deepEqual(comebackView(eligible, null, null), { kind: "eligible", netWorth: "437", amount: "563", floor: "1000" });
  assert.equal(comebackView(eligible, "1000", null), null);
  assert.equal(comebackView(null, "437", null), null);
  assert.equal(comebackView({ enabled: false, floor: "1000" }, "437", null), null);
  assert.equal(comebackView({ ...eligible, eligible: false, netWorth: "1200" }, null, null), null);
  assert.deepEqual(comebackView({ ...eligible, claimedToday: true, eligible: false }, "437", null), { kind: "claimed", nextAt });
  assert.deepEqual(comebackView(eligible, "1000", claim), { kind: "added", amount: "563", startCash: "5563" });
});

test("comeback copy matches the release text and never uses an em dash", () => {
  const offer = comebackText({ kind: "eligible", netWorth: "437", amount: "563", floor: "1000" });
  assert.equal(offer.title, "Comeback cash");
  assert.equal(
    offer.body,
    "Your cash and coins are worth 4.37 XT. Once a day (Pacific time) you can top your total back up to 10 XT. The 5.63 XT counts as starting money, so your season return is measured against everything you've been given.",
  );
  assert.equal("button" in offer && offer.button, "Add 5.63 XT");
  assert.equal(comebackText({ kind: "added", amount: "563", startCash: "5563" }).body, "Added 5.63 XT. Your starting money is now 55.63 XT.");
  assert.equal(
    comebackText({ kind: "claimed", nextAt }).body,
    `You've used today's top-up. Next one after midnight Pacific (${clockTime(nextAt)}).`,
  );
  for (const view of [{ kind: "eligible", netWorth: "0", amount: "1000", floor: "1000" }, { kind: "added", amount: "1", startCash: "5001" }, { kind: "claimed", nextAt }] as const)
    assert.doesNotMatch(JSON.stringify(comebackText(view)), /—/);
});

test("comeback panel offers the top-up and announces the result in a polite status region", () => {
  const offer = renderToStaticMarkup(React.createElement(ComebackPanel, { view: { kind: "eligible", netWorth: "437", amount: "563", floor: "1000" } }));
  assert.match(offer, /<section class="comeback-card" aria-labelledby="([^"]+)"><h2 id="\1">Comeback cash<\/h2>/);
  assert.ok(offer.includes("Your cash and coins are worth 4.37 XT."));
  assert.ok(offer.includes('<p class="comeback-result" role="status"></p>'));
  assert.ok(offer.includes('<button type="button" class="button">Add 5.63 XT</button>'));
  const busy = renderToStaticMarkup(React.createElement(ComebackPanel, { view: { kind: "eligible", netWorth: "437", amount: "563", floor: "1000" }, pending: true, error: messages.NOT_ELIGIBLE }));
  assert.ok(busy.includes('disabled=""'));
  assert.ok(busy.includes(`role="alert">${messages.NOT_ELIGIBLE.replace(/'/g, "&#x27;")}</p>`));
  const done = renderToStaticMarkup(React.createElement(ComebackPanel, { view: { kind: "added", amount: "563", startCash: "5563" }, error: "old" }));
  assert.ok(done.includes('role="status">Added 5.63 XT. Your starting money is now 55.63 XT.</p>'));
  assert.doesNotMatch(done, /<button|role="alert"/);
});
