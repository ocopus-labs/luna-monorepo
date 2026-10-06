import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests for staff auth and business setup (PRD 01 / 02 release
 * criteria). They run against a real web server and API with a dev database:
 *
 *   E2E_BASE_URL   web origin (default http://localhost:5173)
 *   E2E_API_URL    API origin, for fast test-user setup (default http://localhost:3000)
 *   E2E_DATABASE_URL  Postgres URL, to read emailed one-time codes from Better
 *                  Auth's `verification` table (the dev API stores them plain)
 *   E2E_CHROMIUM   optional path to a Chromium binary
 *
 * Every test creates its own `qa.e2e+…@example.test` user.
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    trace: 'retain-on-failure',
    // Step transitions fade in; axe would measure contrast mid-fade.
    contextOptions: { reducedMotion: 'reduce' },
    ...devices['Desktop Chrome'],
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {},
  },
});
