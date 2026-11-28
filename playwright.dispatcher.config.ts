import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/dispatcher",
  timeout: 60_000,
  expect: { timeout: 15_000 },
  workers: 1,
  use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:3105", channel: process.env.PLAYWRIGHT_CHANNEL },
  webServer: {
    command: "pnpm --filter @libswiftride/dispatcher dev --host 127.0.0.1 --port 3105 --strictPort",
    url: "http://127.0.0.1:3105", reuseExistingServer: false, timeout: 120_000,
    env: { VITE_API_URL: "http://127.0.0.1:3105/api/v1" }
  }
});
