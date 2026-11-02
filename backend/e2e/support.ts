// Shared helpers: database access (local only), synthetic players through the real UI, console/network watchers.
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type pg from 'pg';
import { addCode, admit, setLaunchClock, connect, closeAll as closeHelpers, ref, wipe } from '../tests/helpers.ts';

export { ref };
export const BASE = process.env.XTAL_E2E_URL ?? 'http://127.0.0.1:3300';
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) throw new Error('E2E tests refuse any target but localhost');

let db: pg.Client | undefined;
const ownedContexts: BrowserContext[] = [];
// Spec files share one worker; drop the cached connection when a file closes it so the next file reconnects.
export async function closeAll() { await Promise.all(ownedContexts.splice(0).map(ctx => ctx.close().catch(() => {}))); await closeHelpers(); db = undefined; }
export async function sql() { return (db ??= await connect()); }
export async function q<T = any>(text: string, params: unknown[] = []): Promise<T[]> { return (await (await sql()).query(text, params)).rows as T[]; }
export async function q1<T = any>(text: string, params: unknown[] = []): Promise<T> { return (await q<T>(text, params))[0]; }

// Production-like world: 4 named tickers, 50 XT players, 1,500 XT pools, 2 s trade spacing. Engine on or off.
export async function seedWorld(opts: { engine: boolean; interval?: number } = { engine: false }) {
  const c = await sql();
  await wipe(c);
  // Age the controlled launch with the mature historical fixture; this keeps
  // the public season newer than its beta cutoff without changing the real Auth clock.
  await setLaunchClock(c, new Date(Date.now()-3*86400_000), new Date(Date.now()-2.5*86400_000));
  await c.query(`update public.config set value = case key when 'START_BALANCE' then 5000 when 'TRADE_MIN_INTERVAL_MS' then $1
                   when 'JOIN_RATE_LIMIT' then 500 when 'POOL_SEED_CASH' then 150000 else value end`, [opts.interval ?? 2000]);
  for (const [sym, name, price] of [['MOON', 'Moon test', 2345], ['PIXL', 'Pixel test', 810], ['GOOB', 'Goob test', 125], ['YAWN', 'Yawn test', 5200]] as const) {
    const id = (await c.query('select xtal_private.admin_add_ticker($1, $2, $3) id', [sym, name, price])).rows[0].id;
    await c.query('select xtal_private.admin_set_ticker_approved($1, true)', [id]);
  }
  await c.query(`select xtal_private.admin_start_first_season(now() + interval '4 days')`);
  // Mature synthetic history, matching the reset-before-opening launch scenario.
  // Move the original seed observation; do not fabricate window-start prices in UI code.
  await c.query(`update public.seasons set starts_at=now()-interval '2 days' where status='open';
    update xtal_private.price_ticks set created_at=(select starts_at from public.seasons where status='open')
      where source='seed' and season_id=(select id from public.seasons where status='open')`);
  await c.query('update xtal_private.engine_config set engine_enabled = $1', [opts.engine]);
  // Match the verified hosted quiet-poll override; do not assume migration defaults.
  await c.query(`update xtal_private.engine_config set poll_quiet_ms=15000`);
  await c.query(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / (select step_seconds from xtal_private.engine_config))::bigint`);
}
export const tickerId = async (sym: string) => (await q1(`select id::text id from public.tickers where symbol = $1 and season_id = (select id from public.seasons where status = 'open')`, [sym])).id as string;
export const userId = async (username: string) => (await q1('select user_id::text id from public.profiles where username = $1', [username])).id as string;
export const invariants = async () => (await q1('select xtal_private.check_invariants() v')).v as unknown[];

export const PASSWORD = (name: string) => `qa-pass-${name}-1`;
export async function newInviteUrl(): Promise<string> { return `${BASE}/join#c=${await addCode(await sql())}`; }

export type Player = { name: string; ctx: BrowserContext; page: Page; watch: Watch };
export type Watch = { errors: string[]; failed: string[]; calls: string[]; bad: string[] };
export function watch(page: Page): Watch {
  const w: Watch = { errors: [], failed: [], calls: [], bad: [] };
  page.on('console', (m) => { if (m.type() === 'error') w.errors.push(m.text().slice(0, 300)); });
  page.on('pageerror', (e) => w.errors.push('pageerror: ' + e.message.slice(0, 300)));
  page.on('requestfailed', (r) => { const f = r.failure()?.errorText ?? ''; if (!/ERR_ABORTED/.test(f)) w.failed.push(`${r.method()} ${r.url().replace(BASE, '')} ${f}`); });
  page.on('response', (r) => { if (r.status() >= 400) w.bad.push(`${r.status()} ${r.request().method()} ${r.url().replace(BASE, '').replace(/\?.*/, '')} @${new Date().toISOString().slice(11, 23)}`); });
  page.on('request', (r) => { if (r.url().includes('/api/')) w.calls.push(`${r.method()} ${r.url().replace(BASE, '').replace(/\?.*/, '')}`); });
  return w;
}

// Create a synthetic player through the real invitation link and join form.
export async function joinPlayer(browser: Browser, name: string, viewport = { width: 1440, height: 900 }): Promise<Player> {
  const ctx = await browser.newContext({ viewport, baseURL: BASE });
  ownedContexts.push(ctx);
  const page = await ctx.newPage();
  const w = watch(page);
  await page.goto(await newInviteUrl());
  await page.locator('input[name=username]').fill(name);
  await page.locator('input[name=password]').fill(PASSWORD(name));
  await page.getByRole('button', { name: /join|create/i }).first().click();
  await expect(page.getByText('You’re in the queue.')).toBeVisible();
  await admit(await sql(), await userId(name));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Market' })).toBeVisible();
  return { name, ctx, page, watch: w };
}
export async function signIn(page: Page, name: string) {
  await page.goto('/sign-in');
  await page.locator('input[name=username]').fill(name);
  await page.locator('input[name=password]').fill(PASSWORD(name));
  await page.getByRole('button', { name: /sign in/i }).first().click();
  await page.waitForURL(`${BASE}/`, { timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Market' })).toBeVisible();
}

export const dialog = (page: Page) => page.locator('dialog[open]');
export async function openTicker(page: Page, sym: string) {
  await page.locator('.ticker-card', { hasText: sym }).first().click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole('heading', { name: sym })).toBeVisible();
}
// Wait until a condition on the page holds (no arbitrary sleeps).
export async function eventually(fn: () => Promise<boolean>, what: string, ms = 20_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 150)); }
  throw new Error('timed out waiting for: ' + what);
}

// The server spaces a player's trades by TRADE_MIN_INTERVAL_MS; wait on the database clock, not a fixed delay.
export async function waitForTradeSpacing(name: string) {
  await eventually(async () => (await q1(`select coalesce(extract(epoch from now() - max(l.created_at)), 99) > 2.2 ok from public.ledger l
    join public.profiles p on p.user_id = l.user_id where p.username = $1 and l.type in ('buy','sell')`, [name])).ok, 'trade spacing to pass', 6000);
}

// Displayed price text (2 decimals, rounded half up) computed independently from the live pool.
export async function priceText(sym: string): Promise<string> {
  const p = await q1<{ c: string; k: string }>('select p.cash::text c, p.coins::text k from public.pools p join public.tickers t on t.id = p.ticker_id where t.symbol = $1 and p.season_id = (select id from public.seasons where status = \'open\')', [sym]);
  const v = (2n * BigInt(p.c) * 1_000_000n + BigInt(p.k)) / (2n * BigInt(p.k));
  const s = v.toString().padStart(3, '0');
  return `${s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${s.slice(-2)}`;
}
export const cardPrice = async (page: Page, sym: string) =>
  ((await page.locator('.ticker-card', { hasText: sym }).first().innerText()).match(/(\d[\d,]*\.\d{2})\s*XT/)?.[1]) ?? '';
export async function apiTrade(page: Page, tickerId: string, side: 'buy' | 'sell', amount: string) {
  return page.request.post('/api/xtal/trade', { data: { tickerId, side, amount }, headers: { origin: BASE } });
}
export async function engineMoves() { return (await q1(`select count(*)::int n from public.ledger where type in ('engine','engine_catchup')`)).n as number; }

const fmtPrice = (cash: bigint, coins: bigint) => {
  const v = (2n * cash * 1_000_000n + coins) / (2n * coins);
  const t = v.toString().padStart(3, '0');
  return `${t.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${t.slice(-2)}`;
};
export const latestVersion = async (sym: string) => (await q1(`select max(pt.version)::text v from xtal_private.price_ticks pt join public.tickers t on t.id = pt.ticker_id where t.symbol = $1 and t.season_id = (select id from public.seasons where status = 'open')`, [sym])).v as string;
// Prices (display text) recorded for a ticker at or after a version: what a page that is up to date with that version may show.
export async function pricesFrom(sym: string, version: string): Promise<string[]> {
  const rows = await q<{ c: string; k: string }>(`select pt.cash::text c, pt.coins::text k from xtal_private.price_ticks pt join public.tickers t on t.id = pt.ticker_id
     where t.symbol = $1 and t.season_id = (select id from public.seasons where status = 'open') and pt.version >= $2 order by pt.version`, [sym, version]);
  return rows.map((r) => fmtPrice(BigInt(r.c), BigInt(r.k)));
}
// Resolves with the milliseconds it took for the page's card to show a price recorded at or after `version`.
export async function waitForCardAtOrAfter(page: Page, sym: string, version: string, ms = 60_000): Promise<number> {
  const t0 = Date.now();
  await eventually(async () => (await pricesFrom(sym, version)).includes(await cardPrice(page, sym)), `${sym} card to show a price at or after version ${version}`, ms);
  return Date.now() - t0;
}
