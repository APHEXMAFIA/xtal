// Rejected and abnormal trades through the real UI and the real API route, in real Chrome. Engine OFF (exact math).
// After every rejection the money state must be byte-for-byte unchanged and the invariants clean.
import { expect, test, type Page } from '@playwright/test';
import { BASE, closeAll, dialog, eventually, invariants, joinPlayer, openTicker, q, q1, seedWorld, tickerId, waitForTradeSpacing, type Player } from './support.ts';

test.describe.configure({ mode: 'serial' });
test.afterAll(closeAll);

const fingerprint = async () => (await q1(`select md5(
  (select coalesce(string_agg(w.user_id::text || ':' || w.cash, ',' order by w.user_id), '') from public.wallets w) || '|' ||
  (select coalesce(string_agg(h.user_id::text || h.ticker_id || ':' || h.coins, ',' order by h.user_id, h.ticker_id), '') from public.holdings h) || '|' ||
  (select string_agg(p.ticker_id || ':' || p.cash || ':' || p.coins, ',' order by p.ticker_id) from public.pools p) || '|' ||
  (select count(*) from public.ledger)) f`)).f as string;
const post = (page: Page, body: unknown, headers: Record<string, string> = { origin: BASE }) =>
  page.request.post('/api/xtal/trade', { data: body, headers });
const code = async (r: Awaited<ReturnType<typeof post>>) => (await r.json()).error?.code as string | undefined;

let A: Player, B: Player;
let moon = '', yawn = '';

test('setup: two synthetic players', async ({ browser }) => {
  await seedWorld({ engine: false });
  A = await joinPlayer(browser, 'qa_rej_a');
  B = await joinPlayer(browser, 'qa_rej_b');
  moon = await tickerId('MOON'); yawn = await tickerId('YAWN');
});

test('UI: malformed, empty, zero, negative, fractional and oversized input are refused with a message and change nothing', async () => {
  const { page } = A;
  await openTicker(page, 'MOON');
  const d = dialog(page), input = d.locator('#trade-amount'), btn = d.locator('button.trade-button'), err = d.locator('#live-trade-error');
  const before = await fingerprint();
  // keystroke filter: letters, signs and a second decimal point never enter the field
  for (const bad of ['abc', '-5', '1.2.3', '1e3', '５']) {
    await input.fill('');
    await input.pressSequentially(bad);
    expect(await input.inputValue(), `typed ${bad}`).toMatch(/^\d*(\.\d*)?$/);
  }
  await input.fill('');
  await btn.click();                                              // empty
  await expect(err).toContainText('Enter a positive amount');
  await input.fill('0'); await btn.click();                       // zero
  await expect(err).toContainText('Enter a positive amount');
  await input.fill('1.234'); await btn.click();                   // more than 2 decimals of cash
  await expect(err).toContainText('up to 2 decimal');
  await input.fill('0.5'); await btn.click();                     // below the 1.00 XT minimum
  await expect(err).not.toHaveText('');
  const minMsg = await err.innerText();
  await input.fill('60'); await btn.click();                      // more cash than the 50.00 XT wallet
  await expect(err).not.toHaveText(minMsg);
  await input.fill('99999999999999999999999999'); await btn.click(); // oversized
  await expect(err).not.toHaveText('');
  expect(await err.innerText()).not.toMatch(/NaN|undefined|Infinity|\[object/);
  await d.locator('.side-switch button', { hasText: 'Sell' }).click();   // sell with no holdings
  await input.fill('1'); await btn.click();
  await expect(err).not.toHaveText('');
  expect(await fingerprint()).toBe(before);
  expect(await invariants()).toEqual([]);
  await d.getByRole('button', { name: /close/i }).click();
});

test('API: every malformed or illegitimate request is refused with a definite code and moves nothing', async () => {
  const { page } = A;
  const before = await fingerprint();
  const cases: [string, unknown, number, string | RegExp][] = [
    ['zero amount', { tickerId: moon, side: 'buy', amount: '0' }, 400, 'INVALID_AMOUNT'],
    ['negative amount', { tickerId: moon, side: 'buy', amount: '-100' }, 400, 'INVALID_AMOUNT'],
    ['fractional amount', { tickerId: moon, side: 'buy', amount: '10.5' }, 400, 'INVALID_AMOUNT'],
    ['exponent amount', { tickerId: moon, side: 'buy', amount: '1e3' }, 400, 'INVALID_AMOUNT'],
    ['numeric (not string) amount', { tickerId: moon, side: 'buy', amount: 1000 }, 400, 'INVALID_AMOUNT'],
    ['missing amount', { tickerId: moon, side: 'buy' }, 400, 'INVALID_AMOUNT'],
    ['bad side', { tickerId: moon, side: 'hold', amount: '1000' }, 400, 'INVALID_SIDE'],
    ['unknown ticker', { tickerId: '999999', side: 'buy', amount: '1000' }, 409, 'TICKER_UNAVAILABLE'],
    ['ticker 0', { tickerId: '0', side: 'buy', amount: '1000' }, 400, 'TICKER_UNAVAILABLE'],
    ['below minimum', { tickerId: moon, side: 'buy', amount: '99' }, 409, 'BELOW_MINIMUM'],
    ['more than the wallet', { tickerId: moon, side: 'buy', amount: '5001' }, 409, /INSUFFICIENT_CASH|ABOVE_MAXIMUM/],
    ['sell with no holdings', { tickerId: moon, side: 'sell', amount: '1000000' }, 409, 'INSUFFICIENT_HOLDINGS'],
    ['zero-output sell (1 coin atom)', { tickerId: moon, side: 'sell', amount: '1' }, 409, /INSUFFICIENT_HOLDINGS|BELOW_MINIMUM|ZERO_OUTPUT/],
    ['bad minOut', { tickerId: moon, side: 'buy', amount: '1000', minOut: '-1' }, 400, 'INVALID_AMOUNT'],
    ['impossible minOut (SLIPPAGE)', { tickerId: moon, side: 'buy', amount: '1000', minOut: '999999999999' }, 409, 'SLIPPAGE'],
  ];
  for (const [name, body, status, c] of cases) {
    const r = await post(page, body);
    expect(r.status(), name).toBe(status);
    const got = await code(r);
    if (typeof c === 'string') expect(got, name).toBe(c); else expect(got, name).toMatch(c);
  }
  const noOrigin = await post(page, { tickerId: moon, side: 'buy', amount: '1000' }, {});
  expect(noOrigin.status(), 'no Origin header').toBe(403);
  const crossOrigin = await post(page, { tickerId: moon, side: 'buy', amount: '1000' }, { origin: 'https://evil.example' });
  expect(crossOrigin.status(), 'cross-site Origin').toBe(403);
  const badJson = await page.request.post('/api/xtal/trade', { data: '{not json', headers: { origin: BASE, 'content-type': 'application/json' } });
  expect(badJson.status(), 'malformed JSON').toBe(400);
  expect(await fingerprint()).toBe(before);
  expect(await invariants()).toEqual([]);
});

test('an unapproved or staged ticker cannot be traded; halt and a closed season stop trading, and recovery works', async () => {
  const { page } = A;
  const staged = (await q1(`select xtal_private.admin_add_ticker('NOPE','Staged only',1000) id`)).id as string;   // not approved, no season
  const before = await fingerprint();
  expect(await code(await post(page, { tickerId: staged, side: 'buy', amount: '1000' }))).toBe('TICKER_UNAVAILABLE');
  await q(`update public.config set value = 1 where key = 'TRADING_HALTED'`);
  expect(await code(await post(page, { tickerId: moon, side: 'buy', amount: '1000' }))).toBe('TRADING_HALTED');
  await q(`update public.config set value = 0 where key = 'TRADING_HALTED'`);
  await q(`update public.seasons set ends_at = now() - interval '1 second' where status = 'open'`);
  expect(await code(await post(page, { tickerId: moon, side: 'buy', amount: '1000' }))).toBe('SEASON_CLOSED');
  await q(`update public.seasons set ends_at = now() + interval '4 days' where status = 'open'`);
  expect(await fingerprint()).toBe(before);
  await waitForTradeSpacing('qa_rej_a').catch(() => {});
  const ok = await post(page, { tickerId: moon, side: 'buy', amount: '1000' });
  expect(ok.status(), 'trading works again after halt and reopening').toBe(200);
  expect(await invariants()).toEqual([]);
});

test('a double-click on Confirm executes exactly one trade', async () => {
  const { page } = A;
  await waitForTradeSpacing('qa_rej_a');
  const before = (await q1(`select count(*)::int n from public.ledger where type = 'buy'`)).n;
  await openTicker(page, 'PIXL');
  const d = dialog(page);
  await d.locator('#trade-amount').fill('2');
  await d.locator('button.trade-button').click();                 // preview
  await d.locator('button.trade-button').dblclick();              // two clicks on Confirm, as fast as a user can
  await expect(d.locator('dl.quote')).toContainText('Receipt #');
  await new Promise((r) => setTimeout(r, 800));                   // give a (wrong) second request time to land
  expect((await q1(`select count(*)::int n from public.ledger where type = 'buy'`)).n).toBe(before + 1);
  expect(await invariants()).toEqual([]);
  await d.getByRole('button', { name: /close/i }).click();
});

test('simultaneous requests: one player twice (one wins), two players on one ticker (both win, pool agrees)', async () => {
  await waitForTradeSpacing('qa_rej_a'); await waitForTradeSpacing('qa_rej_b');
  const nBefore = (await q1(`select count(*)::int n from public.ledger where type in ('buy','sell')`)).n;
  const same = await Promise.all([post(A.page, { tickerId: yawn, side: 'buy', amount: '1000' }), post(A.page, { tickerId: yawn, side: 'buy', amount: '1000' })]);
  const statuses = same.map((r) => r.status()).sort();
  expect(statuses, 'same player, same instant').toEqual([200, 409]);
  expect(await code(same.find((r) => r.status() === 409)!)).toBe('RATE_LIMITED');
  expect((await q1(`select count(*)::int n from public.ledger where type in ('buy','sell')`)).n).toBe(nBefore + 1);
  await waitForTradeSpacing('qa_rej_a');
  const p0 = await q1(`select cash::text c, coins::text k from public.pools where ticker_id = $1`, [moon]);
  const two = await Promise.all([post(A.page, { tickerId: moon, side: 'buy', amount: '1500' }), post(B.page, { tickerId: moon, side: 'buy', amount: '2500' })]);
  expect(two.map((r) => r.status())).toEqual([200, 200]);
  const p1 = await q1(`select cash::text c, coins::text k from public.pools where ticker_id = $1`, [moon]);
  const d = await q1(`select sum(pool_cash_delta)::text c, sum(pool_coin_delta)::text k, count(*)::int n from (
      select pool_cash_delta, pool_coin_delta from public.ledger where type = 'buy' and ticker_id = $1 order by id desc limit 2) x`, [moon]);
  expect(d.n).toBe(2);
  expect(BigInt(p1.c) - BigInt(p0.c), 'pool cash moved by exactly the two trades').toBe(BigInt(d.c));
  expect(BigInt(p1.k) - BigInt(p0.k), 'pool coins moved by exactly the two trades').toBe(BigInt(d.k));
  expect(await invariants()).toEqual([]);
});

test('a stale quote: if the price moves more than 2% before Confirm, the order is refused, requoted, and not re-sent', async () => {
  await waitForTradeSpacing('qa_rej_a'); await waitForTradeSpacing('qa_rej_b');
  const { page } = A;
  await openTicker(page, 'GOOB');
  const d = dialog(page);
  await d.locator('#trade-amount').fill('5');
  await d.locator('button.trade-button').click();                 // quote at today's price
  await expect(d.locator('button.trade-button')).toHaveText('Confirm buy');
  const reqs: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/xtal/trade')) reqs.push(r.method()); });
  // Player B moves GOOB by more than the 2% tolerance (a 24 XT buy into a 1,500 XT pool is about +3.2%)
  const moved = await post(B.page, { tickerId: await tickerId('GOOB'), side: 'buy', amount: '2400' });
  expect(moved.status()).toBe(200);
  const fp = await fingerprint();
  await waitForTradeSpacing('qa_rej_a');
  await d.locator('button.trade-button').click();                 // confirm the stale quote
  await expect(d.locator('#live-trade-error')).toContainText('Price moved');
  expect(reqs.length, 'exactly one trade request, no automatic retry').toBe(1);
  expect(await fingerprint()).toBe(fp);                           // nothing executed
  await expect(d.locator('button.trade-button')).toHaveText('Confirm buy');   // a fresh quote is waiting for an explicit decision
  await expect(d.locator('dl.quote')).toContainText('No confirmed order');
  await d.getByRole('button', { name: /close/i }).click();
});

test('switching Buy/Sell or ticker with a quote pending discards the quote', async () => {
  const { page } = A;
  await waitForTradeSpacing('qa_rej_a');
  await openTicker(page, 'PIXL');
  const d = dialog(page);
  await d.locator('#trade-amount').fill('2');
  await d.locator('button.trade-button').click();
  await expect(d.locator('button.trade-button')).toHaveText('Confirm buy');
  await d.locator('.side-switch button', { hasText: 'Sell' }).click();
  await expect(d.locator('button.trade-button')).toHaveText('Sell');          // not "Confirm"
  await d.locator('.side-switch button', { hasText: 'Buy' }).click();
  await expect(d.locator('button.trade-button')).toHaveText('Buy');           // the old quote is gone
  await d.getByRole('button', { name: /close/i }).click();
  await openTicker(page, 'YAWN');
  await expect(dialog(page).locator('button.trade-button')).toHaveText('Buy'); // fresh state for a different ticker
  await expect(dialog(page).locator('dl.quote')).toContainText('No confirmed order');
  await dialog(page).getByRole('button', { name: /close/i }).click();
});

test('a response lost after the trade committed: the app does not retry, shows an unknown outcome, and reconciles from receipts', async () => {
  const { page } = A;
  await waitForTradeSpacing('qa_rej_a');
  const n0 = (await q1(`select count(*)::int n from public.ledger where type = 'buy'`)).n;
  let seen = 0;
  await page.route('**/api/xtal/trade', async (route) => {
    seen++;
    await route.fetch();                  // the server receives and COMMITS the trade...
    await route.abort('connectionreset'); // ...but the browser never gets the answer
  });
  await openTicker(page, 'PIXL');
  const d = dialog(page);
  await d.locator('#trade-amount').fill('2');
  await d.locator('button.trade-button').click();
  await d.locator('button.trade-button').click();
  await expect(d.locator('.uncertain-order')).toBeVisible();
  await expect(d.locator('.uncertain-order')).toContainText(/unconfirmed/i);
  await new Promise((r) => setTimeout(r, 1500));
  expect(seen, 'never silently retried').toBe(1);
  expect((await q1(`select count(*)::int n from public.ledger where type = 'buy'`)).n, 'committed exactly once').toBe(n0 + 1);
  await expect(d.locator('button.trade-button')).toBeDisabled();   // new orders are blocked until reconciled
  await page.unroute('**/api/xtal/trade');
  await d.getByRole('button', { name: 'Check receipts' }).click();
  await expect(d.locator('.uncertain-order')).toContainText('New receipts found');
  await d.getByRole('button', { name: /enable new orders/i }).click();
  await expect(d.locator('button.trade-button')).toBeEnabled();
  expect(await invariants()).toEqual([]);
  await d.getByRole('button', { name: /close/i }).click();
});

test('no console errors or failed requests besides the deliberate ones', async () => {
  for (const p of [A, B]) {
    expect(p.watch.errors.filter((e) => !/status of (400|403|404|409|401)|ERR_CONNECTION_RESET/.test(e)), p.name).toEqual([]);
  }
});
