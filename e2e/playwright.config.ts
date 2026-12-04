import { defineConfig, devices } from "@playwright/test";

/**
 * Browser end-to-end tests (Phase 11). They run against a full stack with the demo seed:
 *   - Tier 2 stack locally or in CI: https://localhost:8443 (infra/tier2/ci.env), the default
 *   - dev servers: E2E_BASE_URL=http://localhost:5173
 * Tests change data (bills, templates), so they run one file at a time against a fresh seed.
 */
export default defineConfig({
  testDir: "tests",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }], ["github"]] : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "https://localhost:8443",
    ignoreHTTPSErrors: true,
    locale: "en-IN",
    timezoneId: "Asia/Kolkata",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, testIgnore: /mobile\.spec/ },
    { name: "phone", use: { ...devices["Pixel 7"] }, testMatch: /mobile\.spec/ },
  ],
});
