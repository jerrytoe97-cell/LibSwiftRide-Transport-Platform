import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/public", timeout: 240_000, expect: { timeout: 15_000 }, workers: 1,
  use: { browserName: "chromium", viewport: { width: 390, height: 844 }, screenshot: "only-on-failure" },
  webServer: { command: "pnpm --filter @libswiftride/web dev --host 127.0.0.1", url: "http://127.0.0.1:3000", timeout: 600_000, reuseExistingServer: !process.env.CI }
});