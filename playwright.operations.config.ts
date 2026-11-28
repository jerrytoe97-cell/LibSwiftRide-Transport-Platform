import { defineConfig } from "@playwright/test";
const business = process.env.OPERATIONS_PORTAL === "business";
const port = business ? 19451 : 19450;
export default defineConfig({
  testDir: "./tests/operations", testMatch: business ? "business.spec.ts" : process.env.OPERATIONS_PORTAL === "county-admin" ? "county-admin.spec.ts" : "admin.spec.ts",
  workers: 1, timeout: 180_000, expect: { timeout: 20_000 },
  use: { browserName: "chromium", baseURL: `http://127.0.0.1:${port}`, viewport: { width: 390, height: 844 }, screenshot: "only-on-failure" },
  webServer: {
    command: `pnpm --filter @libswiftride/${business ? "business" : "admin"} exec vite --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`, timeout: 600_000, reuseExistingServer: false,
    env: { VITE_API_URL: `http://127.0.0.1:${port}/api/v1`, VITE_DEMO_MODE: "false" }
  }
});
