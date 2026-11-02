// Failure and recovery behaviour in real Chrome: slow and failing requests, halt and closed season shown to the
// player, out-of-order market answers, idle pause and resume, and a season transition with an open quote.
import { expect, test } from '@playwright/test';
import { BASE, apiTrade, cardPrice, closeAll, dialog, eventually, invariants, joinPlayer, latestVersion, openTicker, pricesFrom, q, q1, seedWorld, tickerId, waitForTradeSpacing, type Player } from './support.ts';

test.describe.configure({ mode: 'serial' });
test.afterAll(closeAll);

let A: Player, B: Player;
const ledgerCount = async () => (await q1(`select count(*)::int n from public.ledger where type in ('buy','sell')`)).n as number;
const preview = async (page: Player['page'], sym: string, amount: string) => {
  await openTicker(page, sym);
  await dialog(page).locator('#trade-amount').fill(amount);
  await dialog(page).locator('button.trade-button').click();
  await expect(dialog(page).locator('button.trade-button')).toHaveText(/Confirm/);
};

test('setup', async ({ browser }) => {
  await seedWorld({ engine: false });
  A = await joinPlayer(browser, 'qa_fail_a');
  B = await joinPlayer(browser, 'qa_fail_b');
});

test('a slow trade shows a pending state, disables the controls, and completes exactly once', async () => {
  const { page } = A;
  await page.route('**/api/xtal/trade', async (route) => { await new Promise((r) => setTimeout(r, 3000)); await route.continue(); });
  await preview(page, 'MOON', '3');
  const btn = dialog(page).locator('button.trade-button');
  const n0 = await ledgerCount();
  await btn.click();
  await expect(btn).toHaveText('Please wait…');
  await expect(btn).toBeDisabled();
  await expect(dialog(page).locator('#trade-amount')).toBeDisabled();
  await expect(dialog(page).locator('.side-switch button').first()).toBeDisabled();
  await expect(dialog(page).locator('dl.quote')).toContainText('Receipt #', { timeout: 15_000 });
  expect(await ledgerCount()).toBe(n0 + 1);
  await expect(btn).toBeEnabled();
  await page.unroute('**/api/xtal/trade');
  await dialog(page).getByRole('button', { name: /close/i }).click();
});

test('a server error on a trade is treated as an unknown outcome: no retry, controls recover only after checking receipts', async () => {
  const { page } = A;
  await waitForTradeSpacing('qa_fail_a');
  let calls = 0;
  await page.route('**/api/xtal/trade', async (route) => { calls++; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ v: 1, error: { code: 'OUTCOME_UNKNOWN' } }) }); });
  await preview(page, 'PIXL', '2');
  const n0 = await ledgerCount();
  await dialog(page).locator('button.trade-button').click();
  await expect(dialog(page).locator('.uncertain-order')).toBeVisible();
  await new Promise((r) => setTimeout(r, 1200));
  expect(calls, 'never silently retried').toBe(1);
  expect(await ledgerCount()).toBe(n0);                                  // the (simulated) server never received it
  await expect(dialog(page).locator('button.trade-button')).toBeDisabled();
  await page.unroute('**/api/xtal/trade');
  await dialog(page).getByRole('button', { name: 'Check order status' }).click();
  await expect(dialog(page).locator('.uncertain-order')).toHaveCount(0);
  await expect(dialog(page)).toContainText('The order did not execute. You can make a new trade.');
  await expect(dialog(page).locator('button.trade-button')).toBeEnabled();
  await dialog(page).getByRole('button', { name: /close/i }).click();
});

test('a trading halt is explained to the player, nothing executes, and trading returns after the halt', async () => {
  const { page } = B;
  await waitForTradeSpacing('qa_fail_b').catch(() => {});
  await preview(page, 'GOOB', '2');
  await q(`update public.config set value = 1 where key = 'TRADING_HALTED'`);
  const fp = await ledgerCount();
  await dialog(page).locator('button.trade-button').click();
  await expect(dialog(page)).toContainText(/halted|paused/i, { timeout: 20_000 });
  expect(await ledgerCount()).toBe(fp);
  await dialog(page).getByRole('button', { name: /close/i }).click();
  await q(`update public.config set value = 0 where key = 'TRADING_HALTED'`);
  await page.reload();
  await expect(page.locator('.ticker-card')).toHaveCount(4);
  await waitForTradeSpacing('qa_fail_b').catch(() => {});
  expect((await apiTrade(page, await tickerId('GOOB'), 'buy', '200')).status()).toBe(200);
});

test('a closed season is explained to the player and nothing executes', async () => {
  const { page } = B;
  await waitForTradeSpacing('qa_fail_b').catch(() => {});
  await preview(page, 'PIXL', '2');
  await q(`update public.seasons set ends_at = now() - interval '1 second' where status = 'open'`);
  const fp = await ledgerCount();
  await dialog(page).locator('button.trade-button').click();
  await expect(dialog(page)).toContainText(/closed|unavailable/i, { timeout: 20_000 });
  expect(await ledgerCount()).toBe(fp);
  await q(`update public.seasons set ends_at = now() + interval '4 days' where status = 'open'`);
  await dialog(page).getByRole('button', { name: /close/i }).click();
});

test('idle for five minutes pauses polling visibly; one tap resumes it', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: BASE });
  const page = await ctx.newPage();
  await page.clock.install();                                           // fake timers: no real five-minute wait
  await page.goto('/sign-in');
  await page.locator('input[name=username]').fill('qa_fail_a'); await page.locator('input[name=password]').fill('qa-pass-qa_fail_a-1');
  await page.getByRole('button', { name: /sign in/i }).first().click();
  await page.waitForURL(`${BASE}/`);
  await expect(page.locator('.ticker-card')).toHaveCount(4);
  let polls = 0;
  page.on('request', (r) => { if (r.url().includes('/api/xtal/market')) polls++; });
  await page.clock.fastForward('06:00');                                // six minutes with no input
  await expect(page.locator('.market-pause')).toContainText(/paused/i);
  await page.waitForTimeout(500);
  const afterPause = polls;
  await page.clock.fastForward('02:00');
  await page.waitForTimeout(500);
  expect(polls, 'no polling while paused').toBe(afterPause);
  await page.locator('.market-pause').click();
  await expect(page.locator('.market-pause')).toHaveCount(0);
  await eventually(async () => polls > afterPause, 'polling to resume after the tap', 10_000);
  await ctx.close();
});

test('a season transition while a quote is open: the stale order is refused, balances reset, history is kept', async () => {
  const { page } = A;
  await page.goto('/');
  await expect(page.locator('.ticker-card')).toHaveCount(4);
  await waitForTradeSpacing('qa_fail_a');
  await preview(page, 'YAWN', '3');                                     // a quote exists for season 1
  const before = await ledgerCount();
  await q(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where status = 'open'`);
  expect((await q1(`select xtal_private.run_job('season_clock') r`)).r.action).toBe('reset');
  await dialog(page).locator('button.trade-button').click();           // confirm the old-season quote
  await expect(dialog(page).locator('#live-trade-error')).not.toHaveText('');
  expect(await ledgerCount(), 'the stale order did not execute').toBe(before);
  await dialog(page).getByRole('button', { name: /close/i }).click();
  await page.reload();
  await expect(page.locator('.sidebar-balance')).toContainText('50.00 XT');                 // fresh season, fresh cash
  const closed = await q1(`select count(*)::int n from public.leaderboard_history`);
  expect(closed.n).toBeGreaterThanOrEqual(2);
  const pools = await q(`select seed_cash::text s from public.pools p join public.seasons s on s.id = p.season_id where s.status = 'open'`);
  expect(pools.every((p) => p.s === '150000'), 'next season pools are 1,500 XT').toBe(true);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Leaderboard' }).click();
  await expect(page.locator('main')).toContainText('Season 2');
  await page.locator('select').first().selectOption({ index: 1 }).catch(() => {});
  expect(await invariants()).toEqual([]);
  // trading in the new season works
  await waitForTradeSpacing('qa_fail_a').catch(() => {});
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Market' }).click();
  expect((await apiTrade(page, await tickerId('YAWN'), 'buy', '300')).status()).toBe(200);
});

test('no unexpected console errors in either session', async () => {
  for (const p of [A, B]) expect(p.watch.errors.filter((e) => !/status of (400|401|403|404|409|503)|ERR_/.test(e)), p.name).toEqual([]);
});
