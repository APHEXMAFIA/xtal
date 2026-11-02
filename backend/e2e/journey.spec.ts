// Core player journey in real Chrome, real app, local Supabase. Engine OFF so trade math is exactly checkable
// against the reference implementation; the engine-on behaviour is covered in market.spec.ts.
import { expect, test } from '@playwright/test';
import { waitForTradeSpacing, closeAll, dialog, eventually, invariants, joinPlayer, openTicker, q, q1, ref, seedWorld, signIn, tickerId, userId, type Player, PASSWORD, BASE } from './support.ts';

test.describe.configure({ mode: 'serial' });
test.afterAll(closeAll);

// Independent formatting of integer atoms, so the UI is compared with the database, not with the app's own formatter.
const fmt = (atoms: bigint, scale: number) => {
  const neg = atoms < 0n; const s = (neg ? -atoms : atoms).toString().padStart(scale + 1, '0');
  const whole = s.slice(0, s.length - scale).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '−' : ''}${whole}${scale ? '.' + s.slice(-scale) : ''}`;
};
const shownCoins = (atoms: bigint) => atoms > 0n && atoms < 10000n ? '<0.01' : `${atoms % 10000n ? '≈' : ''}${fmt((atoms + 5000n) / 10000n, 2)}`;
const pool = async (sym: string) => q1<{ cash: string; coins: string }>('select p.cash::text, p.coins::text from public.pools p join public.tickers t on t.id = p.ticker_id where t.symbol = $1 and p.season_id = (select id from public.seasons where status = \'open\')', [sym]);
const wallet = async (name: string) => BigInt((await q1('select cash::text c from public.wallets w join public.profiles p on p.user_id = w.user_id where p.username = $1', [name])).c);
const holding = async (name: string, sym: string) => BigInt((await q1(`select coalesce((select h.coins from public.holdings h join public.profiles p on p.user_id = h.user_id
  join public.tickers t on t.id = h.ticker_id where p.username = $1 and t.symbol = $2 and t.season_id is not null), 0)::text c`, [name, sym])).c);

const nav = (page: import('@playwright/test').Page, name: string) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name });
let alpha: Player;
let buyReceipt = '';

test('1-3. invitation link prefills and cleans the address, account is created, session lands on Market', async ({ browser }) => {
  await seedWorld({ engine: false });
  alpha = await joinPlayer(browser, 'qa_alpha');
  // the join link kept the code out of the address bar and out of history
  expect(alpha.page.url()).toBe(`${BASE}/`);
  const p = await q1('select username, display_name from public.profiles where username = $1', ['qa_alpha']);
  expect(p.username).toBe('qa_alpha');
  expect((await q1('select count(*)::int n from public.invite_codes where used_by is not null and batch = $1', ['test'])).n).toBe(1);
  expect(await wallet('qa_alpha')).toBe(5000n);
  await expect(alpha.page.locator('.sidebar-balance')).toContainText('50.00 XT');
  await expect(alpha.page.locator('.ticker-card')).toHaveCount(4);
  // the internal sign-in address never appears anywhere on the page
  expect(await alpha.page.content()).not.toContain('@xtal.local');
});

test('4-7. open MOON, preview a quote, confirm a Buy: executed result, wallet, holdings, pool and ledger agree', async () => {
  const { page } = alpha;
  const before = await pool('MOON');
  await openTicker(page, 'MOON');
  await dialog(page).locator('#trade-amount').fill('10');
  await dialog(page).locator('button.trade-button').click();          // first click: preview only
  const expectBuy = ref.buy(BigInt(before.cash), BigInt(before.coins), 1000n);
  await expect(dialog(page).locator('dl.quote')).toContainText(shownCoins(expectBuy.coinsOut));   // estimate = reference formula
  await expect(dialog(page).locator('dl.quote')).toContainText('No confirmed order');         // an estimate is not an executed result
  expect(await q1('select count(*)::int n from public.ledger where type = $1', ['buy'])).toEqual({ n: 0 }); // preview moved nothing
  await dialog(page).locator('button.trade-button').click();          // second click: confirm
  await expect(dialog(page).locator('dl.quote')).toContainText('Receipt #');
  const row = await q1(`select id::text, cash_delta::text, coin_delta::text, fee::text, pool_cash_delta::text, pool_coin_delta::text, user_id::text
                        from public.ledger where type = 'buy'`);
  buyReceipt = row.id;
  // executed result in the UI equals the ledger row
  await expect(dialog(page).locator('dl.quote')).toContainText(`Receipt #${row.id}: ${shownCoins(BigInt(row.coin_delta))} coins`);
  // ledger equals the approved formula (integer rounding, fee rounded up)
  expect(row.user_id).toBe(await userId('qa_alpha'));
  expect(BigInt(row.cash_delta)).toBe(-1000n);
  expect(BigInt(row.fee)).toBe(expectBuy.fee);
  expect(BigInt(row.coin_delta)).toBe(expectBuy.coinsOut);
  expect(BigInt(row.pool_cash_delta)).toBe(expectBuy.net);
  expect(BigInt(row.pool_coin_delta)).toBe(-expectBuy.coinsOut);
  // the portfolio value in the sidebar is the server's valuation (cash + what the coins would fetch after fees), not spot price x coins
  const nw = BigInt((await q1(`select net_worth::text n from xtal_private.season_standings((select id from public.seasons where status = 'open')) where username = 'qa_alpha'`)).n);
  const spotValue = 4000n + (expectBuy.coinsOut * BigInt(before.cash) + BigInt(before.coins) / 2n) / BigInt(before.coins) * 0n;   // placeholder replaced below
  await expect(page.locator('.sidebar-balance')).toContainText(fmt(nw, 2));
  const naive = 4000n + (expectBuy.coinsOut * (BigInt(before.cash) + expectBuy.net)) / (BigInt(before.coins) - expectBuy.coinsOut);   // spot price x coins, in hundredths of XT
  expect(naive, 'spot x coins would have overstated the value shown').toBeGreaterThan(nw);
  void spotValue;
  // wallet, holdings and pool match
  expect(await wallet('qa_alpha')).toBe(4000n);
  expect(await holding('qa_alpha', 'MOON')).toBe(expectBuy.coinsOut);
  const after = await pool('MOON');
  expect(BigInt(after.cash)).toBe(BigInt(before.cash) + expectBuy.net);
  expect(BigInt(after.coins)).toBe(BigInt(before.coins) - expectBuy.coinsOut);
  expect(await invariants()).toEqual([]);
  // the account panel shows the new cash
  await expect(page.locator('.sidebar-balance')).toContainText('40.00 XT');
});

test('7. the displayed price follows the pool, and the chart ends at the live pool price', async () => {
  const { page } = alpha;
  const after = await pool('MOON');
  const price100 = (2n * BigInt(after.cash) * 1_000_000n + BigInt(after.coins)) / (2n * BigInt(after.coins)); // price x100, rounded half up
  const shown = fmt(price100, 2);
  await expect(dialog(page)).toContainText(shown);
  const chart = (await (await page.request.get(`/api/xtal/chart?ticker=${await tickerId('MOON')}&minutes=60`)).json()).chart;
  expect(chart.points.at(-1).price_e8).toBe(((BigInt(after.cash) * 100_000_000n) / BigInt(after.coins)).toString());
  const versions = chart.points.map((p: any) => BigInt(p.version));
  expect(versions).toEqual([...versions].sort((a, b) => (a < b ? -1 : 1)));
  expect(new Set(versions.map(String)).size).toBe(versions.length);
});

test('8. Portfolio shows ownership and own receipts; unimplemented public feeds are absent from launch navigation', async () => {
  const { page } = alpha;
  await dialog(page).getByRole('button', { name: /close/i }).click();
  await expect(dialog(page)).toHaveCount(0);
  const h = await holding('qa_alpha', 'MOON');
  await nav(page, 'Portfolio').click();
  await expect(page.getByRole('heading', { name: 'Portfolio', level: 1 })).toBeVisible();
  await expect(page.locator('main')).toContainText('MOON');
  await expect(page.locator('main')).toContainText(shownCoins(h));
  await expect(page.locator('main')).toContainText(`#${buyReceipt}`);   // own trade history lives in Portfolio
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Trades', exact: true })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Friends', exact: true })).toHaveCount(0);
});

test('9. a valid Sell: ledger, wallet, holdings and pool agree with the reference formula', async () => {
  const { page } = alpha;
  await nav(page, 'Market').click();
  await waitForTradeSpacing('qa_alpha');
  const before = await pool('MOON');
  const held = await holding('qa_alpha', 'MOON');
  const w0 = await wallet('qa_alpha');
  const sell = held / 2n;                                         // half of the position, in coin atoms
  const text = fmt(sell, 6).replace(/,/g, '');
  await openTicker(page, 'MOON');
  await dialog(page).locator('.side-switch button', { hasText: 'Sell' }).click();
  await dialog(page).locator('#trade-amount').fill(text);
  await dialog(page).locator('button.trade-button').click();
  const exp = ref.sell(BigInt(before.cash), BigInt(before.coins), sell);
  await expect(dialog(page).locator('dl.quote')).toContainText(fmt(exp.cashOut, 2));
  await dialog(page).locator('button.trade-button').click();
  await expect(dialog(page).locator('dl.quote')).toContainText('Receipt #');
  const row = await q1(`select id::text, cash_delta::text, coin_delta::text, fee::text, pool_cash_delta::text, pool_coin_delta::text
                        from public.ledger where type = 'sell'`);
  expect(BigInt(row.coin_delta)).toBe(-sell);
  expect(BigInt(row.cash_delta)).toBe(exp.cashOut);
  expect(BigInt(row.fee)).toBe(exp.fee);
  expect(BigInt(row.pool_cash_delta)).toBe(-exp.gross);
  expect(await wallet('qa_alpha')).toBe(w0 + exp.cashOut);
  expect(await holding('qa_alpha', 'MOON')).toBe(held - sell);
  const after = await pool('MOON');
  expect(BigInt(after.cash)).toBe(BigInt(before.cash) - exp.gross);
  expect(BigInt(after.coins)).toBe(BigInt(before.coins) + sell);
  await expect(dialog(page).locator('dl.quote')).toContainText(`Receipt #${row.id}: ${fmt(exp.cashOut, 2)} XT`);
  expect(await invariants()).toEqual([]);
});

test('10. Leaderboard and Profile show the server valuation (the return cache refreshes at most once a minute)', async () => {
  const { page } = alpha;
  await dialog(page).getByRole('button', { name: /close/i }).click();
  // Known design limit: returns come from a cache refreshed lazily at most every 60 s on read, while the trade count
  // is live. Force the same refresh a read would do after 60 s, then compare with the server's own valuation.
  await q('select xtal_private.refresh_leaderboard()');
  await page.reload();
  await nav(page, 'Leaderboard').click();
  await expect(page.getByRole('heading', { name: 'Leaderboard', level: 1 })).toBeVisible();
  await expect(page.locator('main')).toContainText('qa_alpha');
  const standing = await q1(`select pct_return_bps::text b from xtal_private.season_standings((select id from public.seasons where status='open')) where username = 'qa_alpha'`);
  const bps = BigInt(standing.b);
  const shown = (bps < 0n ? '−' : '') + fmt(bps < 0n ? -bps : bps, 2) + '%';           // basis points as a percent
  await expect(page.locator('main')).toContainText(shown);
  await expect(page.locator('main')).toContainText('qa_alpha (you)');
  const trades = (await q1(`select count(*)::int n from public.ledger where type in ('buy','sell')`)).n;
  await expect(page.locator('main')).toContainText(String(trades));
  await page.goto('/profile');
  await expect(page.locator('main')).toContainText('qa_alpha');
});

test('11-12. sign out blocks protected content; signing back in restores the persisted state', async () => {
  const { page } = alpha;
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: /sign out/i }).or(page.getByRole('button', { name: /sign out/i })).first().click();
  await page.waitForURL(/\/(sign-in)?$/, { timeout: 15_000 });
  for (const path of ['/api/xtal/snapshot', '/api/xtal/market', '/api/xtal/trades', '/api/xtal/leaderboard']) {
    expect((await page.request.get(path)).status(), path).toBe(401);
  }
  const trade = await page.request.post('/api/xtal/trade', { data: { tickerId: await tickerId('MOON'), side: 'buy', amount: '1000' }, headers: { origin: BASE } });
  expect(trade.status()).toBe(401);
  await page.goto('/profile');
  await page.waitForURL(/sign-in/);
  // That deliberate signed-out visit is the one expected 401 (the protected page asks, is refused, and redirects).
  expect(alpha.watch.bad).toEqual([expect.stringMatching(/^401 GET \/api\/xtal\/profile/)]);
  alpha.watch.bad.length = 0; alpha.watch.errors.length = 0;
  const w = await wallet('qa_alpha'), h = await holding('qa_alpha', 'MOON');
  await signIn(page, 'qa_alpha');
  await expect(page.locator('.sidebar-balance')).toContainText(fmt(w, 2));
  await nav(page, 'Portfolio').click();
  await expect(page.locator('main')).toContainText(shownCoins(h));
  expect(alpha.watch.errors, 'console errors during the journey').toEqual([]);
  expect(alpha.watch.failed, 'failed requests during the journey').toEqual([]);
});
