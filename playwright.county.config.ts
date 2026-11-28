import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/county", timeout: 240_000, expect: { timeout: 15_000 }, workers: 1,
  use: { browserName: "chromium", timezoneId: "America/New_York", viewport: { width: 390, height: 844 }, screenshot: "only-on-failure", trace: "retain-on-failure" },
  webServer: [
    { command: "pnpm --filter @libswiftride/passenger dev --host 127.0.0.1", url: "http://127.0.0.1:3001", timeout: 600_000, reuseExistingServer: !process.env.CI },
    { command: "pnpm --filter @libswiftride/driver dev --host 127.0.0.1", url: "http://127.0.0.1:3002", timeout: 600_000, reuseExistingServer: !process.env.CI }
  ]
});
