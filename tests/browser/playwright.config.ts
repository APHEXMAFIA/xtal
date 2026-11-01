import { defineConfig } from "@playwright/test";

const env = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "isolated-placeholder",
  SUPABASE_SECRET_KEY: "isolated-placeholder",
  JOIN_IP_HMAC_SECRET: "isolated-placeholder",
  CRON_SECRET: "isolated-placeholder",
};
export default defineConfig({
  testDir: ".", testMatch: "*.spec.ts", workers: 1, retries: 0, timeout: 45000,
  expect: { timeout: 10000 }, outputDir: "../../test-results/frontend-launch",
  reporter: [["list"], ["json", { outputFile: "../../test-results/frontend-launch-results.json" }]],
  use: { channel: "chrome", headless: true, reducedMotion: "reduce", actionTimeout: 10000, screenshot: "only-on-failure", trace: "retain-on-failure" },
  projects: [390, 768, 1440].map(width => ({ name: `${width}px`, use: { viewport: { width, height: 900 } } })),
  webServer: [
    { command: "node --require ./tests/browser/server-clock.cjs node_modules/next/dist/bin/next start -p 3410 --hostname 127.0.0.1", cwd: "../..", env: { ...env, XTAL_BROWSER_TEST_CLOCK: "after-opening" }, url: "http://127.0.0.1:3410/sign-in", reuseExistingServer: false },
    { command: "node --require ./tests/browser/server-clock.cjs node_modules/next/dist/bin/next start -p 3411 --hostname 127.0.0.1", cwd: "../..", env: { ...env, XTAL_BROWSER_TEST_CLOCK: "before-cutoff" }, url: "http://127.0.0.1:3411/sign-in", reuseExistingServer: false },
  ],
});
