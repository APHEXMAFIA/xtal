// Disposable XTAL stack only: real browser, real local routes, real Auth and real database.
import { test, expect } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { addCode, admit, closeAll, connect, freshSeason, invariants, local } from '../tests/helpers';
import type pg from 'pg';
let db: pg.Client;
const name = 'recovery_synthetic';
const password = 'synthetic-password-only';
test.beforeAll(async () => {
  db = await connect();
  await freshSeason(db, 2);
  const s = local();
  const admin = createClient(s.API_URL, s.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const made = await admin.auth.admin.createUser({ email: `${name}@xtal.local`, password, email_confirm: true,
    user_metadata: { username: name, invite_code: await addCode(db) } });
  expect(made.error).toBeNull();
  await db.query("select xtal_private.enroll_launch_player($1)", [made.data.user!.id]);
  await admit(db, made.data.user!.id);
});
test.afterAll(async () => { await closeAll(); });
test('lost committed response resolves the exact order once', async ({ page }) => {
  await page.goto('/sign-in');
  await page.locator('input[name=username]').fill(name);
  await page.locator('input[name=password]').fill(password);
  await page.getByRole('button', { name: /sign in/i }).first().click();
  await expect(page.getByRole('heading', { name: 'Market', exact: true })).toBeVisible();
  await page.locator('.ticker-card').first().click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('Cash to spend', { exact: true }).fill('5');
  await dialog.locator('.trade-button').click();
  await expect(dialog.locator('.trade-button')).toHaveText('Confirm buy');
  let count = 0;
  await page.route('**/api/xtal/trade', async route => { count++; await route.fetch(); await route.abort('connectionreset'); });
  await dialog.locator('.trade-button').click();
  await expect(dialog.getByRole('button', { name: 'Check order status' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Check order status' })).toBeEnabled();
  expect(count).toBe(1);
  await page.unroute('**/api/xtal/trade');
  await dialog.getByRole('button', { name: 'Check order status' }).click();
  await expect(dialog.getByRole('status').filter({ hasText: 'Order confirmed: receipt #' })).toBeVisible();
  expect((await db.query("select count(*)::int n from public.ledger where type='buy'")).rows[0].n).toBe(1);
  expect(await invariants(db)).toEqual([]);
  await expect(dialog.locator('.trade-button')).toBeEnabled();
});
