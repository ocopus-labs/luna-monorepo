import { defineConfig, devices } from '@playwright/test';

/**
 * Marketing e2e (brief §7, §10 exit criteria): axe on every route, the demos
 * chained through one store (M4), the page complete without JS, and the
 * pricing revalidation. Runs against the built site (`astro preview`, :4321).
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4321', ...devices['Desktop Chrome'] },
  webServer: {
    command: 'pnpm exec astro preview --port 4321',
    url: 'http://localhost:4321',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
