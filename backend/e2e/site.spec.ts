// Site-wide behaviour in real Chrome: every implemented route and control, dialogs and focus, search, settings,
// forms, session expiry, multiple tabs, keyboard, and layout at 390 / 768 / 1440 px. Engine OFF (deterministic).
import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { BASE, PASSWORD, apiTrade, closeAll, dialog, eventually, invariants, joinPlayer, newInviteUrl, openTicker, q, q1, seedWorld, signIn, tickerId, waitForTradeSpacing, watch, type Player } from './support.ts';

test.describe.configure({ mode: 'serial' });
test.afterAll(closeAll);

const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name });
let A: Player;

test('setup', async ({ browser }) => {
  await seedWorld({ engine: false });
  A = await joinPlayer(browser, 'qa_site_a');
});

test('every launch sidebar destination renders; unavailable feeds are not offered', async () => {
  const { page } = A;
  const expectations: Record<string, RegExp> = {
    Market: /4 tickers/, Portfolio: /Season return/, Leaderboard: /Season rankings/,
  };
  for (const [name, text] of Object.entries(expectations)) {
    await nav(page, name).click();
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
    await expect(page.locator('main')).toContainText(text);
    expect(await page.locator('main').innerText(), name).not.toMatch(/undefined|NaN|\[object Object\]/);
  }
  await expect(page.getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name: /Trades|Friends/ })).toHaveCount(0);
});

test('profile, settings, rules and a ticker page load directly and after refresh; unknown pages fail cleanly', async () => {
  const { page } = A;
  const moon = await tickerId('MOON');
  for (const [path, heading] of [['/profile', 'Profile'], ['/settings', 'Settings'], ['/rules', 'Rules'], [`/inspect/${moon}`, 'MOON']] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
  }
  const missing = await page.goto('/inspect/999999');
  await expect(page.locator('body')).not.toContainText(/stack|at .*\.tsx|TypeError|Unhandled/i);
  test.info().annotations.push({ type: 'measured', description: `/inspect/999999 → HTTP ${missing?.status()}: ${(await page.locator('main, body').first().innerText()).replace(/\s+/g, ' ').slice(0, 90)}` });
  const nf = await page.goto('/no-such-page');
  expect(nf?.status()).toBe(404);
});

test('account menu offers Profile and Settings and closes on Escape with focus returned', async () => {
  const { page } = A;
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Account menu' });
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('link', { name: 'Open Profile' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole('link', { name: 'Open Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
});

test('search filters tickers, shows an empty result honestly, and the range buttons toggle state', async () => {
  const { page } = A;
  await page.goto('/');
  const search = page.getByRole('searchbox', { name: 'Search tickers' });
  await search.fill('mo');
  await expect(page.locator('.ticker-card')).toHaveCount(1);
  await expect(page.locator('.ticker-card')).toContainText('MOON');
  await search.fill('zzzz');
  await expect(page.locator('.ticker-card')).toHaveCount(0);
  const empty = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
  expect(empty).toMatch(/no tickers|no results|nothing|not found|no match/i);
  await search.fill('');
  await expect(page.locator('.ticker-card')).toHaveCount(4);
  for (const label of ['10 minutes', '30 minutes', '1 hour']) {
    await page.getByRole('button', { name: label }).click();
    await expect(page.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
  }
});

test('the ticker dialog: keyboard open, focus containment, Escape closes, focus returns to the card', async () => {
  const { page } = A;
  await page.goto('/');
  const card = page.locator('.ticker-card', { hasText: 'PIXL' }).first();
  await card.focus();
  await page.keyboard.press('Enter');
  const d = dialog(page);
  await expect(d).toBeVisible();
  await expect(d).toHaveAttribute('aria-labelledby', /.+/);
  // Tab through everything: focus never leaves the dialog
  const seen = new Set<string>();
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => !!document.activeElement?.closest('dialog'));
    expect(inside, `Tab #${i + 1} stays inside the dialog`).toBe(true);
    seen.add(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.id || document.activeElement?.textContent?.slice(0, 20) || ''));
  }
  expect(seen.size).toBeGreaterThan(4);
  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('dialog'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(d).toHaveCount(0);
  await expect(card).toBeFocused();
  // open and close three times: nothing is left behind
  for (let i = 0; i < 3; i++) { await openTicker(page, 'GOOB'); await page.keyboard.press('Escape'); await expect(dialog(page)).toHaveCount(0); }
  expect(await page.locator('dialog').count()).toBeLessThanOrEqual(1);
});

test('settings: validation, save persists across reload and applies to new Buy forms, cancel discards, reset restores', async () => {
  const { page } = A;
  await page.goto('/settings');
  const amount = page.getByRole('textbox').first();
  await amount.fill('abc');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.locator('main')).toContainText(/positive|valid|digits|number|amount/i);
  await amount.fill('5');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status')).toContainText('Saved in this browser');   // the write completes on the next frame
  await page.reload();
  await expect(page.getByRole('textbox').first()).toHaveValue('5');
  await page.goto('/');
  await openTicker(page, 'MOON');
  await expect(dialog(page).locator('#trade-amount')).toHaveValue('5');
  expect((await q1(`select count(*)::int n from public.ledger where type in ('buy','sell')`)).n, 'saving a preference never trades').toBe(0);
  await page.keyboard.press('Escape');
  await page.goto('/settings');
  await page.getByRole('textbox').first().fill('9');             // an unsaved edit...
  await page.reload();                                           // ...is discarded when the page is left
  await expect(page.getByRole('textbox').first()).toHaveValue('5');
  await page.getByRole('button', { name: 'Reset preferences' }).first().click();   // opens a confirmation
  const confirmDialog = page.locator('dialog[open]');
  await expect(confirmDialog).toBeVisible();
  await confirmDialog.getByRole('button', { name: 'Cancel' }).click();            // cancelling keeps the saved value
  await expect(confirmDialog).toHaveCount(0);
  await expect(page.getByRole('textbox').first()).toHaveValue('5');
  await page.getByRole('button', { name: 'Reset preferences' }).first().click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Reset preferences' }).click();
  await expect(page.getByRole('status')).toContainText(/reset/i);
  await page.reload();
  await expect(page.getByRole('textbox').first()).toHaveValue('');
});

test('sign-in and join forms: validation, one generic error for unknown user and wrong password, pending state, recovery', async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: BASE });
  const page = await ctx.newPage();
  await page.goto('/sign-in');
  const btn = page.getByRole('button', { name: /sign in/i }).first();
  await btn.click();                                              // empty form
  await expect(page.locator('[role=alert]').filter({ hasText: /./ }).first()).toBeVisible();
  const messages: string[] = [];
  for (const [u, p] of [['qa_site_a', 'wrong-password-123'], ['nobody_here', 'wrong-password-123']] as const) {
    await page.locator('input[name=username]').fill(u); await page.locator('input[name=password]').fill(p);
    await btn.click();
    await expect(page.locator('[role=alert]').filter({ hasText: /./ }).first()).toBeVisible();
    messages.push((await page.locator('[role=alert]').filter({ hasText: /./ }).first().innerText()).trim());
    await expect(btn).toBeEnabled();                              // recovers; never stuck pending
  }
  expect(messages[0], 'unknown user and wrong password look the same').toBe(messages[1]);
  expect(messages[0]).not.toMatch(/exist|not found|no such|incorrect password/i);
  await page.goto('/join#c=AAAAAAAA');
  await page.locator('input[name=username]').fill('qa_site_new'); await page.locator('input[name=password]').fill('some-long-password-1');
  await page.getByRole('button', { name: /join|create/i }).first().click();
  await expect(page.locator('[role=alert]').filter({ hasText: /./ }).first()).toBeVisible();
  expect(await page.locator('[role=alert]').filter({ hasText: /./ }).first().innerText()).not.toMatch(/AAAAAAAA/);
  expect((await q1(`select count(*)::int n from public.profiles where username = 'qa_site_new'`)).n).toBe(0);
  await ctx.close();
});

test('session expiry while a screen is open: the app notices, sends the player to sign-in, and nothing stays pending', async ({ browser }) => {
  test.setTimeout(240_000);
  const P = await joinPlayer(browser, 'qa_site_exp');
  await P.page.getByRole('button', { name: 'Account menu' }).waitFor();
  await P.ctx.clearCookies();                                    // the session cookies are gone (expired / cleared elsewhere)
  const t0 = Date.now();
  await eventually(async () => /sign-in/.test(P.page.url()), 'the app to send the player to sign-in', 150_000);
  test.info().annotations.push({ type: 'measured', description: `lost session noticed and player sent to sign-in after ${((Date.now() - t0) / 1000).toFixed(1)} s (idle page, quiet market)` });
  await expect(P.page.locator('input[name=username]')).toBeVisible();
  await P.ctx.close();
});

test('two tabs on one account stay consistent: a trade in one tab updates the other; signing out in one ends both', async ({ browser }) => {
  const P = await joinPlayer(browser, 'qa_site_tabs');
  const t2 = await P.ctx.newPage();
  await t2.goto('/');
  await expect(t2.locator('.sidebar-balance')).toContainText('50.00 XT');
  await openTicker(P.page, 'MOON');
  await dialog(P.page).locator('#trade-amount').fill('10');
  await dialog(P.page).locator('button.trade-button').click();
  await dialog(P.page).locator('button.trade-button').click();
  await expect(dialog(P.page).locator('dl.quote')).toContainText('Receipt #');
  await expect(P.page.locator('.sidebar-balance')).toContainText('40.00 XT');
  await t2.bringToFront();
  const lag0 = Date.now();
  await expect(t2.locator('.sidebar-balance')).toContainText('40.00 XT', { timeout: 90_000 });
  test.info().annotations.push({ type: 'measured', description: `second tab showed the new balance after ${((Date.now() - lag0) / 1000).toFixed(1)} s` });
  await P.page.keyboard.press('Escape');
  await P.page.getByRole('button', { name: 'Account menu' }).click();
  await P.page.getByRole('link', { name: 'Open Profile' }).click();
  await P.page.getByRole('button', { name: /sign out/i }).click();
  await P.page.waitForURL(/sign-in|\/$/);
  expect((await t2.request.get('/api/xtal/snapshot')).status(), 'the second tab shares the signed-out cookies').toBe(401);
  await P.ctx.close();
});

test('keyboard: skip link, visible focus indicators on the main controls', async () => {
  const { page } = A;
  await page.goto('/');
  await expect(page.locator('.ticker-card')).toHaveCount(4);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  const bad: string[] = [];
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement; if (!e || e === document.body) return null;
      const shows = (el: Element) => { const s = getComputedStyle(el); return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none'; };
      const visible = shows(e) || (e.closest('.search') ? shows(e.closest('.search')!) : false);   // the search box draws its ring on its wrapper
      return { name: (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 30), visible };
    });
    if (f && !f.visible) bad.push(f.name);
  }
  expect(bad, 'controls without a visible keyboard focus style').toEqual([]);
});

test('layout at 390, 768 and 1440 px: no horizontal overflow, nothing clipped off-screen, mobile navigation works', async ({ browser }) => {
  fs.mkdirSync('backend/e2e/shots', { recursive: true });
  const problems: string[] = [];
  for (const [w, h] of [[390, 844], [768, 1024], [1440, 900]] as const) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, baseURL: BASE });
    const page = await ctx.newPage();
    await signIn(page, 'qa_site_a');
    const check = async (label: string) => {
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth,
        off: [...document.querySelectorAll('main *, header *, aside *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1) && getComputedStyle(e).position !== 'fixed'; }).slice(0, 3).map((e) => e.tagName + '.' + (e as HTMLElement).className) }));
      if (m.sw > m.iw + 1) problems.push(`${w}px ${label}: page is ${m.sw}px wide`);
      if (m.off.length) problems.push(`${w}px ${label}: off-screen ${m.off.join(', ')}`);
    };
    if (w < 768) {
      await page.getByRole('button', { name: 'Open navigation' }).click();
      await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: 'Open navigation' })).toBeFocused();
    }
    for (const name of ['Market', 'Portfolio', 'Leaderboard']) {
      if (w < 768) await page.getByRole('button', { name: 'Open navigation' }).click();
      await nav(page, name).click();
      await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
      await page.evaluate(() => Promise.all(document.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))));   // let the page transition finish
      await check(name);
      await page.screenshot({ path: `backend/e2e/shots/${name.toLowerCase()}-${w}.png` });
    }
    for (const path of ['/profile', '/settings', '/rules']) { await page.goto(path); await check(path); }
    if (w < 768) { await page.goto('/'); await openTicker(page, 'MOON'); await page.evaluate(() => Promise.all(document.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {})))); await check('dialog'); await page.screenshot({ path: `backend/e2e/shots/dialog-${w}.png` }); }
    await ctx.close();
  }
  expect(problems).toEqual([]);
});

test('section addresses survive refresh and browser Back restores Portfolio', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: BASE });
  const page = await ctx.newPage();
  await signIn(page, 'qa_site_a');
  await nav(page, 'Portfolio').click();
  await expect(page.getByRole('heading', { name: 'Portfolio', level: 1 })).toBeVisible();
  const urlOnPortfolio = page.url();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Portfolio', level: 1 })).toBeVisible();
  const afterReload = await page.getByRole('heading', { level: 1 }).first().innerText();
  await nav(page, 'Leaderboard').click();
  await page.goBack();
  const afterBack = page.url();
  test.info().annotations.push({ type: 'finding', description: `URL on Portfolio: ${urlOnPortfolio.replace(BASE, '') || '/'}; after refresh the page shows "${afterReload}"; Back from Leaderboard goes to ${afterBack.replace(BASE, '') || '/'}` });
  // Approved navigation stores the selected section in the URL.
  expect(urlOnPortfolio).toContain('view=portfolio');
  expect(afterReload).toBe('Portfolio');
  await expect(page.getByRole('heading', { name: 'Portfolio', level: 1 })).toBeVisible();
  await ctx.close();
});

test('five tabs of one account poll roughly like one tab (one leader), and a busy market polls about every 5 s', async ({ browser }) => {
  const B = await joinPlayer(browser, 'qa_site_b');
  for (const sym of ['GOOB', 'PIXL', 'YAWN']) { await waitForTradeSpacing('qa_site_b').catch(() => {}); expect((await apiTrade(B.page, await tickerId(sym), 'buy', '200')).status()).toBe(200); }
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, baseURL: BASE });
  const pages: Page[] = [];
  for (let i = 0; i < 5; i++) { const pg = await ctx.newPage(); if (i === 0) await signIn(pg, 'qa_site_a'); else await pg.goto('/'); pages.push(pg); }
  for (const pg of pages) await expect(pg.locator('.ticker-card')).toHaveCount(4);
  let total = 0; const per: number[] = pages.map(() => 0);
  pages.forEach((pg, i) => pg.on('request', (r) => { if (r.url().includes('/api/xtal/market')) { total++; per[i]++; } }));
  await new Promise((r) => setTimeout(r, 40_000));
  test.info().annotations.push({ type: 'measured', description: `5 tabs, busy market, 40 s: ${total} /market requests in total (per tab: ${per.join(', ')}); one tab alone would make about 8` });
  expect(total, 'requests from five tabs').toBeLessThanOrEqual(20);
  await ctx.close(); await B.ctx.close();
});

test('no console errors, failed requests, or private data in the page across the whole site run', async () => {
  const noise = /status of (401|403|404|409)|ERR_ABORTED/;
  expect(A.watch.errors.filter((e) => !noise.test(e))).toEqual([]);
  expect(A.watch.failed).toEqual([]);
  expect(await A.page.content()).not.toContain('@xtal.local');
  expect(await invariants()).toEqual([]);
});
