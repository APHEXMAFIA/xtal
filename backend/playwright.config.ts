// End-to-end tests in real Chrome against the REAL app (next start on :3300) and the LOCAL Supabase stack.
// Run from the repo root:  npx playwright test -c backend/playwright.config.ts
// Start the app with explicit verified disposable-stack environment (see docs/QA_E2E.md). Never point at production:
// support.ts refuses anything but 127.0.0.1.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  outputDir: './e2e/.results',
  use: {
    baseURL: process.env.XTAL_E2E_URL ?? 'http://127.0.0.1:3300',
    channel: 'chrome',      // the installed Google Chrome; nothing is downloaded
    headless: true,
    actionTimeout: 15_000,
    viewport: { width: 1440, height: 900 },
    screenshot: 'only-on-failure',
  },
});
