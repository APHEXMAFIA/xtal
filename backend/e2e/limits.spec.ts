// Trade limits at the exact boundaries, a typical trade, and measured round-trip latency. Engine OFF.
import { expect, test } from '@playwright/test';
import { apiTrade, closeAll, dialog, invariants, joinPlayer, openTicker, q, q1, seedWorld, tickerId, waitForTradeSpacing, type Player } from './support.ts';

test.describe.configure({ mode: 'serial' });
test.afterAll(closeAll);
let A: Player;

test('setup: a 200-XT fixture exercises the starting-balance cap floor', async ({ browser }) => {
  await seedWorld({ engine: false, interval: 0 });
  await q(`update public.config set value = 20000 where key = 'START_BALANCE'`);       // before the player joins
  A = await joinPlayer(browser, 'qa_lim_a');
  expect((await q1(`select cash::text c from public.wallets`)).c).toBe('20000');
});

test('minimum, typical and maximum trades succeed; one hundredth over the limit and one under the minimum do not', async ({ browser }) => {
  const id = await tickerId('MOON');
  const poolCash = BigInt((await q1(`select cash::text c from public.pools where ticker_id = $1`, [id])).c);
  const floor = BigInt((await q1(`select value::text v from public.config where key='START_BALANCE'`)).v);
  const pct = (poolCash * 500n) / 10000n;
  const max = pct > floor ? pct : floor;                                              // 5% of pool cash, floor (7,500 = 75.00 XT)
  const over = await apiTrade(A.page, id, 'buy', String(max + 1n));
  expect(over.status()).toBe(409); expect((await over.json()).error.code).toBe('ABOVE_MAXIMUM');
  expect((await apiTrade(A.page, id, 'buy', '99')).status()).toBe(409);                // 0.99 XT, below the 1.00 XT minimum
  const lim = await q1(`select (select count(*) from public.ledger where type = 'buy')::int n`);
  expect(lim.n).toBe(0);
  const exactMax = await apiTrade(A.page, id, 'buy', String(max));
  expect(exactMax.status(), 'exact maximum with sufficient cash').toBe(200);
  expect(await invariants()).toEqual([]);
  A = await joinPlayer(browser, 'qa_lim_typical');
  for (const [label, amount] of [['minimum 1.00 XT', 100n], ['typical 10.00 XT', 1000n]] as const) {
    const r = await apiTrade(A.page, id, 'buy', String(amount));
    expect(r.status(), label).toBe(200);
    expect(await invariants(), label).toEqual([]);
  }
  // after those trades the exact current maximum is accepted and one hundredth more is not
  const cur = BigInt((await q1(`select cash::text c from public.pools where ticker_id = $1`, [id])).c);
  const curPct = (cur * 500n) / 10000n;
  const curMax = curPct > floor ? curPct : floor;
  expect((await apiTrade(A.page, id, 'buy', String(curMax + 1n))).status()).toBe(409);
  const wallet = BigInt((await q1(`select cash::text c from public.wallets`)).c);
  if (wallet >= curMax) expect((await apiTrade(A.page, id, 'buy', String(curMax))).status()).toBe(200);
  expect(await invariants()).toEqual([]);
});

test('measured: trade round trip from the Confirm click to the receipt on screen', async () => {
  const { page } = A;
  await page.goto('/');
  const times: number[] = [];
  for (let i = 0; i < 6; i++) {
    await openTicker(page, 'PIXL');
    const d = dialog(page);
    await d.locator('#trade-amount').fill('1');
    await d.locator('button.trade-button').click();
    const t0 = Date.now();
    await d.locator('button.trade-button').click();
    await expect(d.locator('dl.quote')).toContainText('Receipt #');
    times.push(Date.now() - t0);
    await page.keyboard.press('Escape');
  }
  times.sort((a, b) => a - b);
  test.info().annotations.push({ type: 'measured', description: `Confirm-to-receipt over ${times.length} trades (local backend): min ${times[0]} ms, median ${times[Math.floor(times.length / 2)]} ms, max ${times.at(-1)} ms` });
  expect(times.at(-1)!, 'a trade should never take more than 3 s locally').toBeLessThan(3000);
});
