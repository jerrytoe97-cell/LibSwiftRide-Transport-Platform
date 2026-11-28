import { defineConfig } from "@playwright/test";
// Requires the guarded public-build validation output; never deploy its fixture portal URLs.
export default defineConfig({
  testDir: "./tests/public", timeout: 240_000, expect: { timeout: 15_000 }, workers: 1,
  use: { browserName: "chromium", viewport: { width: 390, height: 844 }, screenshot: "only-on-failure" },
  webServer: {
    command: "pnpm --filter @libswiftride/web exec vite preview --outDir ../../.preview-runtime/production-validation --host 127.0.0.1 --port 3008 --strictPort",
    url: "http://127.0.0.1:3008", timeout: 600_000, reuseExistingServer: !process.env.CI
  }
});
