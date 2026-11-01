// MOCKED transport: exercises the real built UI, never constitutes backend integration.
import { expect, type BrowserContext, type Page } from "@playwright/test";
import type { SnapshotResponse, WireTick } from "../../lib/wire";
export const BASE = "http://127.0.0.1:3410";
export const WAIT = "http://127.0.0.1:3411";
export const at = "2026-11-02T15:01:00Z";
export function snapshot(): SnapshotResponse {
  return { snapshot: { server_time: at, version: "1", season: { id: "2", starts_at: "2026-11-02T02:01:00Z", ends_at: "2026-11-09T02:00:00Z", status: "open" },
    rules: { fee_bps: "100", min_trade_cash: "100", max_trade_pct_bps: "500", max_trade_floor_cash: "5000" },
    player: { username: "orbit_synthetic", display_name: "", in_season: true, cash: "5000", start_cash: "5000", net_worth: "6470", pct_return_bps: "2940", rank: "1", last_receipt_id: null },
    tickers: [{ id: "1", symbol: "MOON", name: "Synthetic Moon", pool_cash: "150000", pool_coins: "100000000", price_e8: "150000", seed_cash: "150000", seed_coins: "100000000", change_bps: "0", max_trade_cash: "7500" }],
    holdings: [{ ticker_id: "1", coins: "1000000", liquidation_value: "1470" }] },
    leaderboard: [{ rank: "1", username: "orbit_synthetic", pct_return_bps: "2940", is_you: true, trades: "0" }],
    seasons: [{ id: "2", starts_at: "2026-11-02T02:01:00Z", ends_at: "2026-11-09T02:00:00Z", status: "open" }] };
}
export async function mockMarket(context: BrowserContext) {
  const state = { data: snapshot(), trades: [] as Record<string, unknown>[], tradeCode: "SELL_COOLDOWN", tradeStatus: 409,
    calls: [] as string[], ticks: [] as WireTick[], marketOwners: new Map<Page, number>(), orders: [] as Record<string, unknown>[], hold: false, release: () => {}, marketStatus: 200, marketDelay: 0, offline: false, onTrade: () => {} };
  await context.route("**/api/xtal/**", async route => {
    const url = new URL(route.request().url()), name = url.pathname.split("/").at(-1)!;
    state.calls.push(name);
    const send = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ v: 1, ...body as object }) });
    if (name === "snapshot") return send(state.data);
    if (name === "profile") return send({ profile: { username: "orbit_synthetic", current: {
      season: state.data.snapshot.season, ranked: true, rank: "1", pct_return_bps: "2940", players: "1",
    }, history: [] } });
    if (name === "market") {
      if (state.offline) return route.abort("internetdisconnected");
      const owner = route.request().frame().page();
      state.marketOwners.set(owner, (state.marketOwners.get(owner) ?? 0) + 1);
      if (state.marketDelay) await new Promise(r => setTimeout(r, state.marketDelay));
      if (state.marketStatus !== 200) return send({ error: { code: "SESSION_EXPIRED" } }, state.marketStatus);
      const s = state.data.snapshot;
      return send({ market: { version: s.version, changed: true, season: { id: "2", status: "open" }, server_time: s.server_time, poll_ms: 3000, regime: "active",
        pools: s.tickers.map(t => ({ ticker_id: t.id, cash: t.pool_cash, coins: t.pool_coins, paused_until: t.paused_until ?? null })), ticks: state.ticks, ticks_truncated: false,
        me: { cash: s.player.cash, holdings: s.holdings, last_receipt_id: s.player.last_receipt_id } } });
    }
    if (name === "chart") return send({ chart: { ticker_id: "1", minutes: Number(url.searchParams.get("minutes")), bucket_seconds: 15, from: "2026-11-02T14:01:00Z", to: at, market_version: state.data.snapshot.version,
      points: [{ t: "2026-11-02T14:01:00Z", version: "0", price_e8: "140000" }, { t: at, version: "1", price_e8: "150000" }] } });
    if (name === "leaderboard") return send({ leaderboard: state.data.leaderboard });
    if (name === "trades") return send({ trades: state.trades });
    if (name === "resolve") return send({ resolution: { status: "not_executed" } });
    if (name === "trade") {
      state.orders.push(route.request().postDataJSON());
      state.onTrade();
      if (state.hold) await new Promise<void>(resolve => { state.release = resolve; });
      return send({ error: { code: state.tradeCode } }, state.tradeStatus);
    }
    if (name === "quote") return send({ quote: { ok: false, code: "SELL_COOLDOWN", sellable_at: "2026-11-02T15:06:00Z" } });
    if (name === "sign-out") return send({ signedOut: true });
    return send({ error: { code: "SESSION_EXPIRED" } }, 401);
  });
  return state;
}
export async function nav(page: Page, name: string) {
  const menu = page.getByRole("button", { name: "Open navigation", exact: true });
  if (await menu.isVisible()) await menu.click();
  await page.locator("[data-nav]", { hasText: name }).click();
  await expect(page.getByRole("heading", { name, exact: true, level: 1 })).toBeVisible();
}
export async function openTrade(page: Page) {
  await page.locator(".ticker-card").first().click();
  await expect(page.locator("dialog[open]")).toBeVisible();
  await page.getByLabel("Cash to spend", { exact: true }).fill("5");
  await page.locator(".trade-button").click();
  await expect(page.locator(".trade-button")).toHaveText("Confirm buy");
}
