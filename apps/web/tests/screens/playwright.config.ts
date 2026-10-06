import { defineConfig, devices } from '@playwright/test';

/**
 * Design-review screenshots of the account area (docs/frontend/design/
 * screens/account-area): every screen and state at 375/768/1280, light and
 * dark. Not part of the e2e gate; run against the same local API as e2e:
 *
 *   pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts
 */
export default defineConfig({
  testDir: '.',
  testMatch: '*.shots.ts',
  timeout: 600_000,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5173',
    ...devices['Desktop Chrome'],
    contextOptions: { reducedMotion: 'reduce' },
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {},
  },
});
