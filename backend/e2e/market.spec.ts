// Shared market behaviour in real Chrome with the engine ON: two players see each other's market impact, private
// data stays private, tabs/refreshes cannot multiply engine steps, hidden tabs stay quiet, charts stay ordered,
// deduplicated and current, ticker switches cannot be overwritten by late responses, and reconnection reconciles.
import { expect, test } from '@playwright/test';
import { apiTrade, cardPrice, latestVersion, pricesFrom, waitForCardAtOrAfter, closeAll, dialog, engineMoves, eventually, invariants, joinPlayer, openTicker, priceText, q, q1, seedWorld, tickerId, waitForTradeSpacing, BASE, type Player } from './support.ts';

test.describe.configure({ mode: 'serial' });
test.afterAll(closeAll);

let A: Player, B: Player;
// Bound asynchronous UI assertions by the verified server configuration, including
// its after-hours cadence and the approved x2 unfocused-tab multiplier.
async function serverPollingAllowance() {
  const { ms } = await q1(`select greatest(poll_peak_ms,poll_normal_ms,poll_after_hours_ms,poll_quiet_ms)::int ms from xtal_private.engine_config`);
  expect(Number.isInteger(ms) && ms > 0 && ms <= 120_000).toBe(true);
  return ms * 2 + 10_000;
}

test.describe('engine on, server-configured steps (15 s in this release)', () => {
  test('setup: two players on the Market page', async ({ browser }) => {
    await seedWorld({ engine: true });
    // 50% jump odds both day and night so moves are certain to occur inside a short test; the configured step duration is unchanged
    await q('update xtal_private.engine_config set p_jump_bps = 5000, ah_p_jump_bps = 5000, ah_every_steps = 1');
    A = await joinPlayer(browser, 'qa_mk_a');
    B = await joinPlayer(browser, 'qa_mk_b');
  });

  test('another connected player sees the shared market change; private account data stays private', async () => {
    const aCashBefore = await q1(`select cash::text c from public.wallets w join public.profiles p on p.user_id = w.user_id where p.username = 'qa_mk_a'`);
    const aBodies: string[] = [];
    A.page.on('response', async (r) => { if (/\/api\/xtal\/(market|snapshot|ticks|chart)/.test(r.url())) aBodies.push(await r.text().catch(() => '')); });
    await waitForTradeSpacing('qa_mk_b').catch(() => {});
    const r = await apiTrade(B.page, await tickerId('MOON'), 'buy', '2000');
    expect(r.status()).toBe(200);
    // A's card catches up to a price recorded at or after B's trade (poll interval is server-suggested; measure it)
    const vB = await latestVersion('MOON');
    const lag = await waitForCardAtOrAfter(A.page, 'MOON', vB, 90_000);   // quiet markets poll once a minute (server-suggested)
    test.info().annotations.push({ type: 'measured', description: `B's trade became visible on A's Market after ${(lag / 1000).toFixed(1)} s` });
    await expect(A.page.locator('.sidebar-balance')).toContainText('50.00 XT');        // A's own cash is untouched by B's trade
    expect((await q1(`select cash::text c from public.wallets w join public.profiles p on p.user_id = w.user_id where p.username = 'qa_mk_a'`)).c).toBe(aCashBefore.c);
    await expect(B.page.locator('.sidebar-balance')).toContainText(/30\.00 XT|[23]\d\.\d\d XT/);
    // none of A's market/snapshot/chart responses mention B (usernames, ids)
    const bId = (await q1(`select user_id::text id from public.profiles where username = 'qa_mk_b'`)).id;
    for (const body of aBodies) { expect(body).not.toContain('qa_mk_b'); expect(body).not.toContain(bId); }
    expect(await invariants()).toEqual([]);
  });

  test('tabs and refreshes cannot multiply engine movement: one application per step, no errors', async ({ browser }) => {
    const extra = [];
    for (let i = 0; i < 4; i++) { const pg = await A.ctx.newPage(); await pg.goto('/'); extra.push(pg); }   // 5 tabs for A
    await B.page.reload(); await B.page.reload();
    const t0 = Date.now();
    const m0 = await engineMoves();
    const s0 = (await q1(`select count(distinct step_no)::int n from public.ledger where type='engine'`)).n;
    const stepMs = (await q1(`select step_seconds * 1000 ms from xtal_private.engine_config`)).ms;
    await eventually(async () => (await engineMoves()) > m0 + 2, 'engine moves to be applied by the polling tabs', 75_000);
    const secs = (Date.now() - t0) / 1000;
    const dup = await q1(`select count(*)::int n from (select step_no, jump_idx, ticker_id from public.ledger where type = 'engine' group by 1, 2, 3 having count(*) > 1) x`);
    expect(dup.n, 'no step applied twice').toBe(0);
    const steps = (await q1(`select count(distinct step_no)::int n from public.ledger where type = 'engine'`)).n;
    expect(steps - s0, `new distinct steps in ~${Math.round(secs)} s with 5 tabs + refreshes`).toBeLessThanOrEqual(Math.ceil((Date.now() - t0) / stepMs) + 1);
    expect((await q1('select count(*)::int n from xtal_private.engine_errors')).n).toBe(0);
    // system moves never appear in a player's own trade list, and are distinguishable in the ledger
    const mine = await (await A.page.request.get('/api/xtal/trades')).json();
    expect(JSON.stringify(mine)).not.toMatch(/engine/);
    expect((await q1(`select count(*)::int n from public.ledger where type like 'engine%' and user_id is null`)).n).toBeGreaterThan(0);
    expect(await invariants()).toEqual([]);
    for (const pg of extra) await pg.close();
  });

  test('a hidden tab stops polling; the idle visible tab polls at the server-suggested pace', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: BASE });
    const page = await ctx.newPage();
    await page.goto('/sign-in');
    await page.locator('input[name=username]').fill('qa_mk_a'); await page.locator('input[name=password]').fill('qa-pass-qa_mk_a-1');
    await page.getByRole('button', { name: /sign in/i }).first().click();
    await page.waitForURL(`${BASE}/`);
    await expect(page.locator('.ticker-card')).toHaveCount(4);
    const marketCalls = { n: 0 };
    page.on('request', (r) => { if (r.url().includes('/api/xtal/market')) marketCalls.n++; });
    const visible0 = marketCalls.n;
    await new Promise((r) => setTimeout(r, 32_000));
    const visibleCalls = marketCalls.n - visible0;                       // idle, visible, not interacting
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await new Promise((r) => setTimeout(r, 1500));                       // let any in-flight request finish
    const hidden0 = marketCalls.n;
    await new Promise((r) => setTimeout(r, 25_000));
    expect(marketCalls.n - hidden0, 'market requests from a hidden tab in 25 s').toBe(0);
    test.info().annotations.push({ type: 'measured', description: `visible idle tab: ${visibleCalls} /market requests in 32 s; hidden tab: 0 in 25 s` });
    expect(visibleCalls, 'idle visible tab request volume').toBeLessThanOrEqual(9);
    await ctx.close();
  });
});

test.describe('engine on, 5 s steps (fast, for chart integrity)', () => {
  test.setTimeout(300_000);
  test('setup', async ({ browser }) => {
    await A?.ctx.close().catch(() => {}); await B?.ctx.close().catch(() => {});
    await seedWorld({ engine: true });
    await q('update xtal_private.engine_config set step_seconds = 5, p_jump_bps = 5000, ah_p_jump_bps = 5000, ah_every_steps = 1');
    await q(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 5)::bigint`);
    A = await joinPlayer(browser, 'qa_fx_a');
    B = await joinPlayer(browser, 'qa_fx_b');
    // The engine advances when someone polls or trades. A few trades also put the market into the 5 s "peak" cadence.
    for (const [p, sym] of [[A, 'MOON'], [B, 'PIXL'], [A, 'GOOB'], [B, 'YAWN'], [A, 'PIXL']] as const) {
      await waitForTradeSpacing(p.name);
      expect((await apiTrade(p.page, await tickerId(sym), 'buy', '300')).status()).toBe(200);
    }
    await eventually(async () => (await engineMoves()) >= 6, 'a few engine steps', 60_000);
    // pages opened while the market was quiet keep the one-minute cadence until their next poll; start from fresh loads
    await A.page.reload(); await B.page.reload();
    await expect(A.page.locator('.ticker-card')).toHaveCount(4); await expect(B.page.locator('.ticker-card')).toHaveCount(4);
  });

  test('chart history is ordered, deduplicated, ends at the live price and carries only real recorded prices', async () => {
    for (const sym of ['MOON', 'PIXL', 'GOOB', 'YAWN']) {
      const id = await tickerId(sym);
      for (const minutes of [10, 30, 60]) {
        const c = (await (await A.page.request.get(`/api/xtal/chart?ticker=${id}&minutes=${minutes}`)).json()).chart;
        const v = c.points.map((p: any) => BigInt(p.version));
        expect(v, `${sym} ${minutes}m ordered`).toEqual([...v].sort((a: bigint, b: bigint) => (a < b ? -1 : 1)));
        expect(new Set(v.map(String)).size, `${sym} ${minutes}m unique`).toBe(v.length);
        const t = c.points.map((p: any) => Date.parse(p.t));
        expect(t, `${sym} ${minutes}m time order`).toEqual([...t].sort((a: number, b: number) => a - b));
        const real = new Set((await q(`select div(cash::numeric * 100000000, coins)::text p from xtal_private.price_ticks where ticker_id = $1`, [id])).map((r) => r.p));
        for (const p of c.points) expect(real.has(p.price_e8), `${sym} price ${p.price_e8} is a recorded price`).toBe(true);
        const live = await q1(`select div(cash::numeric * 100000000, coins)::text p from public.pools where ticker_id = $1`, [id]);
        expect(c.points.at(-1).price_e8, `${sym} ${minutes}m ends at the live pool price`).toBe(live.p);
      }
    }
  });

  test('the dialog chart and card agree with the live price; an update does not remount the chart', async () => {
    test.setTimeout(180_000);
    const { page } = A;
    await page.bringToFront();
    await openTicker(page, 'MOON');
    const d = dialog(page);
    const slider = d.getByRole('slider');
    await expect(slider).toBeVisible();
    await eventually(async () => Number(await slider.getAttribute('aria-valuemax')) >= 1, 'chart history to load', 15_000);
    await slider.focus(); await page.keyboard.press('End');
    // the last point is the newest price this page has received; it must be a price recorded at or after the latest the page could know
    await eventually(async () => { await page.keyboard.press('End'); return (await slider.getAttribute('aria-valuetext'))?.includes(await priceText('MOON')) ?? false; }, 'the chart end to show the live price', 20_000);
    await d.locator('.interactive-chart').evaluate((el) => { (el as any).__qaMarker = 1; });
    await eventually(async () => (await slider.getAttribute('aria-valuemax')) !== null && Number(await slider.getAttribute('aria-valuemax')) > Number(await slider.getAttribute('aria-valuenow') ?? 0) - 1, 'chart state', 5000);
    const max0 = Number(await slider.getAttribute('aria-valuemax'));
    // At 22:00 Pacific the real server switches to 45-second polling. The
    // unfocused-tab multiplier can double it; do not assert a hardcoded 40 s.
    const cadence = (await (await page.request.get('/api/xtal/market')).json()).market.poll_ms;
    expect(Number.isInteger(cadence) && cadence > 0 && cadence <= 60_000).toBe(true);
    await eventually(async () => Number(await slider.getAttribute('aria-valuemax')) > max0, 'new points to arrive through server-paced polling', cadence * 2 + 10_000);
    expect(await d.locator('.interactive-chart').evaluate((el) => (el as any).__qaMarker), 'same chart element after live updates').toBe(1);
    await d.getByRole('button', { name: /close/i }).click();
  });

  test('a slow answer for one ticker cannot overwrite the ticker selected next', async () => {
    const { page } = A;
    const moon = await tickerId('MOON');
    await page.route(`**/api/xtal/chart?ticker=${moon}*`, async (route) => { await new Promise((r) => setTimeout(r, 3500)); await route.continue(); });
    await openTicker(page, 'MOON');                                    // its chart request is now being held back
    await dialog(page).getByRole('button', { name: /close/i }).click();
    await openTicker(page, 'YAWN');
    const slider = dialog(page).getByRole('slider');
    await expect(slider).toBeVisible();
    await new Promise((r) => setTimeout(r, 4500));                     // the stale MOON answer arrives meanwhile
    await slider.focus(); await page.keyboard.press('End');
    const text = (await slider.getAttribute('aria-valuetext')) ?? '';
    const shown = text.match(/(\d[\d,]*\.\d{2}) XT/)?.[1] ?? '';
    // the engine keeps moving prices, so compare with what was RECORDED for each ticker, not with one instant
    expect(await pricesFrom('YAWN', '0'), `chart shows ${shown}, a recorded YAWN price`).toContain(shown);
    expect(await pricesFrom('MOON', '0'), `chart shows ${shown}, not a MOON price`).not.toContain(shown);
    await page.unroute(`**/api/xtal/chart?ticker=${moon}*`);
    await dialog(page).getByRole('button', { name: /close/i }).click();
  });

  test('after a temporary disconnection the page reconciles missed updates without duplicates or a stuck error', async () => {
    const { page, ctx } = A;
    await ctx.setOffline(true);
    await waitForTradeSpacing('qa_fx_b').catch(() => {});
    const r1 = await apiTrade(B.page, await tickerId('PIXL'), 'buy', '1500');
    expect(r1.status()).toBe(200);
    const vOffline = await latestVersion('PIXL');
    await new Promise((r) => setTimeout(r, 9000));
    await ctx.setOffline(false);
    await waitForCardAtOrAfter(page, 'PIXL', vOffline, 45_000);
    await expect(page.locator('main')).not.toContainText(/unavailable|paused/i);
    const id = await tickerId('PIXL');
    const c = (await (await page.request.get(`/api/xtal/chart?ticker=${id}&minutes=10`)).json()).chart;
    const v = c.points.map((p: any) => String(p.version));
    expect(new Set(v).size).toBe(v.length);
    expect(await invariants()).toEqual([]);
  });

  test('an older market answer arriving late cannot move the page backwards', async () => {
    const { page } = A;
    await page.reload();
    await expect(page.locator('.ticker-card')).toHaveCount(4);
    const moon = await tickerId('MOON');
    const old = await (await page.request.get('/api/xtal/market')).json();            // a full, valid answer from right now (as sent on the wire)
    const oldPrice = (() => { const p = (old.market ?? old).pools.find((x: any) => x.ticker_id === moon); const v = (2n * BigInt(p.cash) * 1_000_000n + BigInt(p.coins)) / (2n * BigInt(p.coins)); const t = v.toString().padStart(3, '0'); return `${t.slice(0, -2)}.${t.slice(-2)}`; })();
    // wait until the page has moved on past that answer (a different MOON price on the card)
    await eventually(async () => { const c = await cardPrice(page, 'MOON'); return c !== '' && c.replace(',', '') !== oldPrice; }, 'the page to show a newer MOON price', await serverPollingAllowance());
    const newer = await cardPrice(page, 'MOON');
    // the next poll is answered with the OLD body instead (a slow or reordered response)
    let served = 0;
    await page.route('**/api/xtal/market*', async (route) => {
      if (served++ === 0) await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(old) });
      else await route.continue();
    });
    await eventually(async () => served > 0, 'a poll to receive the old answer', await serverPollingAllowance());
    await page.waitForTimeout(1500);
    expect(await cardPrice(page, 'MOON'), 'the card did not go back to the older price').not.toBe(oldPrice);
    await page.unroute('**/api/xtal/market*');
    expect(newer).not.toBe('');
  });

  test('hover and range changes keep the dialog and its chart in place', async () => {
    const { page } = A;
    await openTicker(page, 'GOOB');
    const d = dialog(page);
    const chart = d.locator('.interactive-chart');
    await chart.hover();
    await d.getByRole('button', { name: '10 minutes' }).or(d.getByRole('button', { name: '10m' })).first().click();
    await expect(chart).toBeVisible();
    await d.getByRole('button', { name: '30 minutes' }).or(d.getByRole('button', { name: '30m' })).first().click();
    await expect(chart).toBeVisible();
    await expect(d).toBeVisible();
    await d.getByRole('button', { name: /close/i }).click();
  });

  test('trading halt stops the engine, and resuming restarts it without a backlog burst', async () => {
    await q(`update public.config set value = 1 where key = 'TRADING_HALTED'`);
    await new Promise((r) => setTimeout(r, 6000));                      // let any in-flight step finish
    const m0 = await engineMoves();
    await new Promise((r) => setTimeout(r, 14_000));
    expect(await engineMoves(), 'no engine moves while halted').toBe(m0);
    await q(`update public.config set value = 0 where key = 'TRADING_HALTED'`);
    await eventually(async () => (await engineMoves()) > m0, 'engine to resume', await serverPollingAllowance());
    const burst = await q1(`select max(c)::int n from (select step_no, count(*) c from public.ledger where type = 'engine' group by 1) x`);
    expect(burst.n).toBeLessThanOrEqual(4 * 4);                         // at most every ticker and its donors in one step
    expect(await invariants()).toEqual([]);
  });

  test('reduced-motion preference removes the dialog animation', async ({ browser }) => {
    const ctx = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, baseURL: BASE });
    const page = await ctx.newPage();
    await page.goto('/sign-in');
    await page.locator('input[name=username]').fill('qa_fx_a'); await page.locator('input[name=password]').fill('qa-pass-qa_fx_a-1');
    await page.getByRole('button', { name: /sign in/i }).first().click();
    await page.waitForURL(`${BASE}/`);
    await openTicker(page, 'YAWN');
    expect(await dialog(page).evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
    await ctx.close();
  });

  test('no unexpected console errors or failed requests', async () => {
    for (const p of [A, B]) {
      expect(p.watch.errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch|net::/.test(e)), `${p.name} console`).toEqual([]);
    }
  });
});
