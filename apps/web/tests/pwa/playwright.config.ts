import { defineConfig, devices } from '@playwright/test';

// Let `context.route` see the service worker's own requests (Chromium), so a
// spec can make the network fail or answer 500 behind the worker.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS ??= '1';

/**
 * PWA behaviour tests (pwa-brief §9). Service workers only exist in a
 * production build, so these run against `vite preview` of `vite build`,
 * never `vite dev`, with the same local API and dev database as e2e:
 *
 *   pnpm --filter web build
 *   API_PROXY_TARGET=… API_ORIGIN=… pnpm --filter web exec vite preview --port 5189
 *   E2E_BASE_URL=http://localhost:5189 E2E_API_URL=http://localhost:3016 \
 *     E2E_DATABASE_URL=… pnpm --filter web exec playwright test --config tests/pwa/playwright.config.ts
 *
 * The update specs (`update-flow`, `kiosk-update`) also need two versioned
 * builds, made by `node tests/pwa/build-versions.mjs`; they serve them
 * themselves on PWA_SWAP_PORT (default 5190), one after the other, the way a
 * deploy replaces one version with the next. Without the builds they skip.
 */
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:5189',
    ...devices['Desktop Chrome'],
    // The worker is the subject: never block it.
    serviceWorkers: 'allow',
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'retain-on-failure',
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {},
  },
});
