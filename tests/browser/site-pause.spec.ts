import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';

function halt(paused: boolean) {
  if (process.env.XTAL_PAUSE_TEST_DB !== 'xtal-provision-fix') throw Error('owned disposable test database required');
  execFileSync('docker', ['exec', 'supabase_db_xtal-provision-fix', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `select xtal_private.admin_set_trading_halted(${paused});`], { stdio: 'ignore' });
}
test.describe.configure({ mode: 'serial' });
test.afterAll(() => halt(true));
for (const width of [390, 768, 1440]) {
  test(`one paused screen across public and authenticated paths at ${width}px`, async ({ page }) => {
    halt(true);
    await page.setViewportSize({ width, height: 900 });
    for (const path of ['/', '/?view=portfolio', '/sign-in', '/join', '/inspect/3', '/profile', '/settings', '/rules', '/privacy']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: 'XTAL is paused', exact: true })).toBeVisible();
      await expect(page.locator('body')).toHaveText('XTAL is paused', { useInnerText: true });
      await expect(page.locator('input, nav, button')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    }
    const response = await page.request.get('/api/site-status');
    expect(await response.json()).toEqual({ paused: true });
    expect(response.headers()['cache-control']).toContain('no-store');
    expect((await page.request.post('/api/site-status', { data: { paused: false } })).status()).toBe(405);
    expect(await (await page.request.get('/api/site-status')).json()).toEqual({ paused: true });
  });
}
test('existing tabs pause and resume using the server control without a deployment', async ({ page }) => {
  halt(false);
  await page.goto('/sign-in');
  await expect(page.locator('input[name=username]')).toBeVisible();
  halt(true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'XTAL is paused' })).toBeVisible();
  await expect(page.locator('input')).toHaveCount(0);
  halt(false);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('input[name=username]')).toBeVisible();
  halt(true);
});
