import { test, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { mockMarket, BASE, at } from "./transport";
import type { WireChartPoint } from "../../lib/wire";
const epoch = Date.parse(at);
const time = (ms: number) => new Date(epoch + ms).toISOString();
async function graphWorld(context: BrowserContext) {
  const state = await mockMarket(context);
  const t = state.data.snapshot.tickers[0];
  Object.assign(t, { pool_cash: "1040000", price_e8: "1040000", seed_cash: "2000000", change_bps: "-4800" });
  state.data.snapshot.tickers.push({ ...t, id: "2", symbol: "PIXL", name: "Synthetic Pixel", pool_cash: "960000", price_e8: "960000", seed_cash: "500000", change_bps: "9200" });
  Object.assign(state.data.snapshot.player, { cash: "5000", net_worth: "5000", pct_return_bps: "0" });
  state.data.snapshot.holdings = []; state.data.snapshot.version = "100";
  const histories: Record<string, WireChartPoint[]> = {
    "1": [{ t: time(-3600000), version: "1", price_e8: "1000000" }, { t: time(-600000), version: "50", price_e8: "1300000" }, { t: at, version: "100", price_e8: "1040000" }],
    "2": [{ t: time(-3600000), version: "2", price_e8: "1000000" }, { t: at, version: "99", price_e8: "960000" }],
  };
  const waits = new Map<string, Promise<void>>();
  await context.route("**/api/xtal/chart?**", async route => {
    const u = new URL(route.request().url()), id = u.searchParams.get("ticker")!, minutes = Number(u.searchParams.get("minutes"));
    await waits.get(`${id}:${minutes}`);
    const end = Date.parse(state.data.snapshot.server_time), from = end - minutes * 60000;
    const all = histories[id], anchor = all.findLastIndex(p => Date.parse(p.t) <= from);
    const points = anchor >= 0 ? all.slice(anchor) : all;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ v: 1, chart: { ticker_id: id, minutes, bucket_seconds: 15,
      from: new Date(from).toISOString(), to: state.data.snapshot.server_time, market_version: state.data.snapshot.version, points } }) });
  });
  let version = 100, elapsed = 0;
  async function move(page: Page, prices: string[], missing = false) {
    const ticks = prices.map(cash => {
      elapsed += 1000; version++;
      histories["1"].push({ t: time(elapsed), version: String(version), price_e8: cash });
      return { ticker_id: "1", version: String(version), at: time(elapsed), cash, coins: "100000000" };
    });
    state.data.snapshot.version = String(version); state.data.snapshot.server_time = time(elapsed);
    state.data.snapshot.tickers[0].pool_cash = prices.at(-1)!;
    state.ticks = missing ? [] : ticks;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
  }
  return { state, histories, waits, move };
}
async function appearance(container: Locator, text: string, color: "positive" | "negative" | "neutral") {
  await expect(container.locator(".change").first()).toContainText(text);
  await expect(container.locator(".change").first()).toHaveClass(new RegExp(`\\b${color}\\b`));
  const svg = container.locator("svg.trend").first();
  await expect(svg).toBeVisible();
  expect(color === "positive" ? ["rgb(8, 123, 72)", "rgb(70, 208, 143)"] : color === "negative" ? ["rgb(189, 48, 48)", "rgb(255, 122, 122)"] : ["rgb(105, 105, 105)"]).toContain(await svg.evaluate(el => getComputedStyle(el).color));
  const line = svg.locator('path[stroke="currentColor"]').first();
  await expect(line).toHaveAttribute("d", /L/);
}

test("ticker percentages and actual chart colours share the range through jumps, falls and crossings (mock backend)", async ({ page, context }, info) => {
  const w = await graphWorld(context); await page.goto(BASE);
  const moon = page.locator(".ticker-card", { hasText: "MOON" }), pixel = page.locator(".ticker-card", { hasText: "PIXL" });
  await appearance(moon, "+4.00%", "positive"); await appearance(pixel, "−4.00%", "negative");
  await moon.locator("svg.trend").evaluate(el => el.setAttribute("data-integrity-instance", "original"));
  for (const [prices, label, color] of [
    [["960000"], "−4.00%", "negative"], [["1000000"], "0.00%", "neutral"],
    [["1100000", "1060000"], "+6.00%", "positive"], [["900000", "940000"], "−6.00%", "negative"],
    [["999999"], "0.00%", "neutral"], [["1000001"], "0.00%", "neutral"], [["1040000"], "+4.00%", "positive"],
  ] as const) {
    await w.move(page, [...prices]); await appearance(moon, label, color);
    await expect(moon.locator("svg.trend")).toHaveAttribute("data-integrity-instance", "original");
  }
  await moon.click(); await appearance(page.locator("dialog[open]"), "+4.00%", "positive");
  await w.move(page, ["960000"]); await appearance(page.locator("dialog[open]"), "−4.00%", "negative");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("range-colours.png"), animations: "disabled", timeout: 10000 });
});

test("range switch waits for its own reference; a missing delta is repaired without mixing old chart and new return (mock backend)", async ({ page, context }) => {
  const w = await graphWorld(context); await page.goto(BASE);
  const moon = page.locator(".ticker-card", { hasText: "MOON" }); await appearance(moon, "+4.00%", "positive");
  let release!: () => void; w.waits.set("1:10", new Promise(r => release = r));
  await page.getByRole("button", { name: "10 minutes", exact: true }).click();
  await expect(moon.locator(".change")).toContainText("Change unavailable");
  await expect(moon.locator(".change")).not.toContainText("+4.00%");
  release(); await appearance(moon, "−20.00%", "negative");
  await page.getByRole("button", { name: "1 hour", exact: true }).click(); await appearance(moon, "+4.00%", "positive");
  const before = w.state.calls.filter(c => c === "snapshot" || c === "ticks").length;
  let refill!: () => void; w.waits.set("1:60", new Promise(r => refill = r));
  await w.move(page, ["960000"], true);
  await expect(moon.locator(".change")).toContainText("Updating history");
  await expect(moon.locator("svg.trend")).toHaveCount(0);
  refill(); await appearance(moon, "−4.00%", "negative");
  expect(w.state.calls.filter(c => c === "snapshot" || c === "ticks")).toHaveLength(before);
});

test("ticker switching while history is pending never carries another ticker's return (mock backend)", async ({ page, context }) => {
  const w = await graphWorld(context); await page.goto(`${BASE}/inspect/1`);
  await appearance(page.locator(".inspect-content"), "+4.00%", "positive");
  let release!: () => void; w.waits.set("2:60", new Promise(r => release = r));
  await page.goto(`${BASE}/inspect/2`);
  await expect(page.getByRole("heading", { name: "PIXL", exact: true })).toBeVisible();
  await expect(page.locator(".change")).toContainText("Change unavailable");
  await expect(page.locator(".change")).not.toContainText("+4.00%");
  release(); await appearance(page.locator(".inspect-content"), "−4.00%", "negative");
});
