import { test, expect } from "@playwright/test";
import { BASE, WAIT, mockMarket, nav, openTrade } from "./transport";

test("built UI: navigation, history, exact Portfolio sell, chart keyboard and dialog focus (mock transport)", async ({ page, context }, info) => {
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await mockMarket(context);
  await page.goto(BASE);
  await expect(page.getByRole("heading", { name: "Market", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Friends", exact: true })).toHaveCount(0);
  await nav(page, "Portfolio");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Portfolio", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Sell MOON", exact: true }).click();
  await expect(page.getByLabel("Coins to sell", { exact: true })).toHaveValue("1.00");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sell MOON", exact: true })).toBeFocused();
  await nav(page, "Leaderboard");
  await expect(page.locator("main")).not.toContainText(/wealth/i);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Portfolio", exact: true })).toBeVisible();
  await nav(page, "Market");
  const mobileMenu = page.getByRole("button", { name: "Open navigation", exact: true });
  if (await mobileMenu.isVisible()) await mobileMenu.click();
  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  const support = page.getByRole("link", { name: "Support", exact: true });
  await expect(support).toHaveAttribute("href", "mailto:xtalsupport@icloud.com");
  await support.focus(); await expect(support).toBeFocused(); await page.keyboard.press("Escape");
  if (await page.getByRole("button", { name: "Close navigation", exact: true }).isVisible())
    await page.getByRole("button", { name: "Close navigation", exact: true }).click();
  await openTrade(page);
  const explorer = page.locator('[role="slider"]').first();
  await explorer.focus(); await page.keyboard.press("ArrowLeft");
  await expect(explorer).toHaveAttribute("aria-valuetext", /XT/);
  await page.keyboard.press("Escape");
  await expect(page.locator(".ticker-card").first()).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
  await page.screenshot({ path: info.outputPath("market.png"), fullPage: true, animations: "disabled", timeout: 10000 });
});

test("sell all displays a short amount but submits the exact holding (mock transport)", async ({ page, context }) => {
  const state = await mockMarket(context);
  state.data.snapshot.holdings[0].coins = "1234567";
  await page.goto(BASE);
  await expect(page.getByRole("heading", { name: "Market", exact: true })).toBeVisible();
  if (page.viewportSize()!.width === 390) await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toBeVisible();
  await nav(page, "Portfolio");
  await expect(page.getByRole("row", { name: /MOON/ })).toContainText("≈1.23");
  await page.getByRole("button", { name: "Sell MOON", exact: true }).click();
  const input = page.getByLabel("Coins to sell", { exact: true });
  await expect(input).toHaveValue("1.23");
  await expect(page.getByText("The full coin amount is used for this trade; the display may be rounded.")).toBeVisible();
  await input.focus();
  await expect(input).toHaveValue("1.234567");
  await page.locator(".trade-button").click();
  await expect(page.locator(".trade-button")).toHaveText("Confirm sell");
  await page.locator(".trade-button").click();
  await expect.poll(() => state.orders.length).toBe(1);
  expect(state.orders[0].amount).toBe("1234567");
});

for (const code of ["SELL_COOLDOWN", "TICKER_PAUSED"]) {
  test(`definite ${code}: no uncertainty lock and controls recover (mocked 409 contract)`, async ({ page, context }) => {
    const state = await mockMarket(context);
    state.tradeCode = code;
    await page.goto(BASE);
    await openTrade(page);
    if (code === "SELL_COOLDOWN") {
      await page.getByRole("button", { name: "Sell", exact: true }).click();
      await page.getByLabel("Coins to sell", { exact: true }).fill("0.5");
      await page.locator(".trade-button").click();
      await expect(page.locator(".trade-button")).toHaveText("Confirm sell");
      state.onTrade = () => { state.data.snapshot.holdings[0].sellable_at = "2026-11-02T15:06:00Z"; state.data.snapshot.version = "2"; };
    } else state.onTrade = () => { state.data.snapshot.tickers[0].paused_until = "2026-11-02T15:04:00Z"; state.data.snapshot.version = "2"; };
    await page.locator(".trade-button").click();
    await expect(page.locator(".trade-guard")).toContainText(code === "SELL_COOLDOWN" ? "sell cooldown ends" : "paused until");
    await expect(page.locator(".trade-button")).toBeDisabled();
    await expect(page.getByRole("button", { name: "Check order status", exact: true })).toHaveCount(0);
    await expect(page.locator(".quote")).toContainText("No confirmed order");
    expect(state.orders).toHaveLength(1);
    expect(state.data.snapshot.player.cash).toBe("5000"); // mock model only; not a DB mutation assertion
    state.data.snapshot.server_time = "2026-11-02T15:07:00Z";
    state.data.snapshot.version = "3";
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.locator(".trade-guard")).toHaveCount(0);
    await expect(page.locator(".trade-button")).toBeEnabled();
    expect(state.orders).toHaveLength(1);
  });
}

test("genuine uncertainty retains reconciliation and never retries automatically (mock transport)", async ({ page, context }) => {
  const state = await mockMarket(context);
  state.tradeCode = "OUTCOME_UNKNOWN"; state.tradeStatus = 503;
  await page.goto(BASE); await openTrade(page);
  await page.locator(".trade-button").click();
  await expect(page.getByRole("button", { name: "Check order status", exact: true })).toBeVisible();
  await expect(page.locator(".trade-button")).toBeDisabled();
  await page.getByRole("button", { name: "Check order status", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "The order did not execute" })).toBeVisible();
  expect(state.orders[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.getByRole("button", { name: /enable new orders/ })).toHaveCount(0);
  expect(state.orders).toHaveLength(1);
});

test("unresolved order survives Inspect/Profile/Settings/reload and resolves with identity (mock transport)", async ({ page, context }) => {
  const state = await mockMarket(context);
  state.tradeCode = "OUTCOME_UNKNOWN"; state.tradeStatus = 503;
  await page.goto(BASE); await openTrade(page); await page.locator(".trade-button").click();
  await expect(page.getByRole("button", { name: "Check order status", exact: true })).toBeVisible();
  const key = "xtal:pending-trade:v1:orbit_synthetic";
  const original = await page.evaluate(k => localStorage.getItem(k), key);
  expect(original).toBeTruthy();
  for (const path of ["/inspect/1", "/profile", "/settings"]) {
    await page.goto(`${BASE}${path}`);
    expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe(original);
  }
  await expect(page.getByLabel("Default trade amount").locator("..")).toContainText("XT");
  await page.goto(BASE); await page.reload();
  await page.locator(".ticker-card").first().click();
  await expect(page.locator(".trade-button")).toBeDisabled();
  state.trades = [{ receipt_id: "99", ticker_id: "1", side: "buy", gross_cash: "123", fee: "2", net_cash: "121", coins: "9999", executed_at: "2026-11-02T15:02:00Z" }];
  await page.getByRole("button", { name: "Check order status", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "The order did not execute" })).toBeVisible();
  await expect(page.getByRole("button", { name: /enable new orders/ })).toHaveCount(0);
  const other = await context.newPage(); await other.goto(BASE);
  await other.locator(".ticker-card").first().click();
  await expect(other.locator(".trade-button")).toBeEnabled();
  expect(state.orders).toHaveLength(1);
});

test("unwritable recovery storage prevents trade POST (mock transport)", async ({ page, context }) => {
  const state = await mockMarket(context);
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw Error("storage blocked"); }; });
  await page.goto(BASE); await openTrade(page); await page.locator(".trade-button").click();
  await expect(page.locator("#live-trade-error")).toContainText("recovery storage");
  expect(state.orders).toHaveLength(0);
});

test("repeated confirmation during a slow rejection sends one order (mock transport)", async ({ page, context }) => {
  const state = await mockMarket(context); state.hold = true; state.tradeCode = "RATE_LIMITED";
  await page.goto(BASE); await openTrade(page);
  await page.locator(".trade-button").click();
  await expect.poll(() => state.orders.length).toBe(1);
  await expect(page.locator(".uncertain-order")).toHaveCount(0);
  await page.locator(".trade-area form").evaluate(form => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(state.orders).toHaveLength(1); state.release();
  await expect(page.locator("#live-trade-error")).toContainText("Wait a moment");
  await expect(page.locator(".trade-button")).toBeEnabled();
});

test("price movement re-quotes once and requires another review (mock transport)", async ({ page, context }) => {
  const state = await mockMarket(context); state.tradeCode = "SLIPPAGE";
  await page.goto(BASE); await openTrade(page); await page.locator(".trade-button").click();
  await expect(page.locator("#live-trade-error")).toContainText("Price moved");
  expect(state.calls.filter(c => c === "quote")).toHaveLength(1);
  expect(state.orders).toHaveLength(1);
});

test("new definite TRADE_REJECTED response refreshes without uncertainty (mock transport)", async ({ page, context }) => {
  const state = await mockMarket(context); state.tradeCode = "TRADE_REJECTED";
  await page.goto(BASE); await openTrade(page); await page.locator(".trade-button").click();
  await expect(page.locator("#live-trade-error")).toContainText("order was not placed");
  await expect(page.locator(".trade-button")).toHaveText("Buy");
  await expect(page.getByRole("button", { name: "Check order status", exact: true })).toHaveCount(0);
  expect(state.orders).toHaveLength(1);
});

test("expired session returns to sign-in; rules are linked and keyboard reachable (mock transport)", async ({ page, context }) => {
  const state = await mockMarket(context);
  await page.goto(BASE); await expect(page.locator(".ticker-card")).toHaveCount(1);
  state.marketStatus = 401;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page).toHaveURL(`${BASE}/sign-in`);
  await expect(page.getByRole("link", { name: "Privacy", exact: true })).toHaveAttribute("href", "/privacy");
  const rules = page.getByRole("link", { name: "Rules", exact: true });
  await rules.focus(); await expect(rules).toBeFocused(); await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Rules", exact: true })).toBeVisible();
  await expect(page.locator("main")).toContainText("wait two minutes after your latest buy");
  await expect(page.locator("main")).toContainText("three-minute pause");
});

test("two visible tabs elect one polling leader (mock transport, real BroadcastChannel)", async ({ page, context }) => {
  const state = await mockMarket(context);
  await page.goto(BASE);
  const other = await context.newPage(); await other.goto(BASE);
  await expect(other.locator(".ticker-card")).toHaveCount(1);
  await page.waitForTimeout(1200); // allow the documented election/heartbeat lease to settle
  state.marketOwners.clear();
  await expect.poll(() => [...state.marketOwners.values()].reduce((a, b) => a + b, 0), { timeout: 15000 }).toBeGreaterThanOrEqual(2);
  expect(state.marketOwners.size).toBe(1);
  await other.close();
});

test("offline recovery refreshes prices in place without snapshot or ticks refetch (mock transport)", async ({ page, context }) => {
  const state = await mockMarket(context);
  await page.goto(BASE); await expect(page.locator(".ticker-card")).toHaveCount(1);
  await expect.poll(() => state.calls.filter(c => c === "market").length).toBeGreaterThan(0);
  const reads = state.calls.filter(c => c === "snapshot" || c === "ticks").length;
  state.offline = true;
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("alert").filter({ hasText: "Market updates unavailable" })).toBeVisible();
  state.data.snapshot.version = "2";
  state.data.snapshot.tickers[0].pool_cash = "160000";
  state.offline = false;
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator(".ticker-card")).toContainText("16.00");
  await expect(page.getByRole("alert").filter({ hasText: "Market updates unavailable" })).toHaveCount(0);
  expect(state.calls.filter(c => c === "snapshot" || c === "ticks")).toHaveLength(reads);
});

test("privacy exposes the approved contact and explains retained records (built page)", async ({ page }) => {
  await page.goto(`${BASE}/privacy`);
  await expect(page.getByRole("heading", { name: "Privacy", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "xtalsupport@icloud.com", exact: true }).first()).toHaveAttribute("href", "mailto:xtalsupport@icloud.com");
  await expect(page.locator("main")).toContainText("Never send a password or invitation code");
  await expect(page.locator("main")).toContainText("ownership must be verified");
  await expect(page.locator("main")).toContainText("Pseudonymized accounting records");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("queue position survives refresh and zero countdown does not assert admission (mock transport)", async ({ page, context }, info) => {
  await context.route("**/api/xtal/queue", route => route.fulfill({ contentType: "application/json", body: JSON.stringify({ v: 1, queue: {
    position: 7, ahead: 2, admitted: false, server_time: "2026-11-02T15:01:00Z", launch_at: "2026-11-02T15:00:00Z",
  } }) }));
  await page.goto(WAIT);
  await expect(page.getByText("Queue position: 7")).toBeVisible();
  await expect(page.getByText("Waiting for admission…")).toBeVisible();
  await expect(page.getByRole("link", { name: "Support", exact: true })).toHaveAttribute("href", "mailto:xtalsupport@icloud.com");
  await expect(page.getByRole("heading", { name: "Market", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Queue position: 7")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("waiting.png"), fullPage: true });
});

test("returning during an aborted queue request restarts the check (mock transport, visibility events)", async ({ page, context }) => {
  let calls = 0;
  await context.route("**/api/xtal/queue", route => {
    calls++;
    if (calls === 1) return; // leave the first request pending until the client aborts it
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ v: 1, queue: {
      position: 7, ahead: 2, admitted: false, server_time: "2026-11-01T20:00:00Z", launch_at: "2026-11-02T15:00:00Z",
    } }) });
  });
  await page.goto(WAIT); await expect.poll(() => calls).toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByText("Queue position: 7")).toBeVisible();
  expect(calls).toBeGreaterThanOrEqual(2);
});
