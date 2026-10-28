import { defineConfig, devices } from '@playwright/test';

/**
 * UI-3 visual baselines: the five reference pages and the KpiGrid / DataTable
 * v2 stories, shot from the fast static Storybook in light and dark and
 * compared with the PNGs in `test/visual/__screenshots__/`.
 *
 *   pnpm --filter @ocopus/ui build-storybook:fast     (≈1 min; storybook-static-fast/)
 *   pnpm --filter @ocopus/ui test:visual              compare
 *   pnpm --filter @ocopus/ui test:visual:update       rewrite the baselines (review the diff!)
 *
 * The static build is served by `vite preview` on VISUAL_PORT (default 6341).
 * Baselines are per platform (`-win32` / `-linux` in the file name: font
 * rasterising differs), so a new platform records its own set once with
 * `test:visual:update`. archetypes.md §10 "Visual baselines".
 */
const port = Number(process.env.VISUAL_PORT ?? 6341);

export default defineConfig({
  testDir: './test/visual',
  testMatch: '*.visual.ts',
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}-{platform}{ext}',
  timeout: 60_000,
  fullyParallel: true,
  workers: process.env.VISUAL_WORKERS ? Number(process.env.VISUAL_WORKERS) : 1,
  retries: 0,
  reporter: process.env.CI ? 'github' : 'list',
  expect: {
    toHaveScreenshot: {
      // Rendering is deterministic on one platform (repeat runs differ by 0
      // pixels), so the budget is small: a 1 px letter-spacing change in one
      // page title is ~620 pixels and fails; sub-pixel anti-aliasing noise
      // (a GPU or font-cache change) stays under it.
      maxDiffPixels: 100,
      threshold: 0.2,
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    },
  },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${port}`,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    contextOptions: { reducedMotion: 'reduce' },
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {},
  },
  webServer: {
    command: `node node_modules/vite/bin/vite.js preview --outDir storybook-static-fast --port ${port} --strictPort`,
    url: `http://localhost:${port}/index.json`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
