import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: 'site-pause.spec.ts', workers: 1, retries: 0,
  use: { channel: 'chrome', baseURL: 'http://127.0.0.1:3500', headless: true },
  expect: { timeout: 15000 }, timeout: 45000,
});
