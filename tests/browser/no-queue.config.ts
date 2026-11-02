import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: 'no-queue.spec.ts', workers: 1, retries: 0,
  use: { channel: 'chrome', baseURL: 'http://127.0.0.1:3502', headless: true },
  expect: { timeout: 15000 }, timeout: 60000,
});
