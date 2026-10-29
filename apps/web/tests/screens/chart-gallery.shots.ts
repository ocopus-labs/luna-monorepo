import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { owner } from '../e2e/catalog-fixtures';
import { demote, signInAdmin, superAdmin } from '../e2e/admin-fixtures';
import { seedMinimal } from '../e2e/analytics-fixtures';
import { passConsent, signIn } from '../e2e/support';

/**
 * VIZ-7 chart gallery (`/admin/dev/charts`): screenshots of every family in
 * dark (and one light-beside-dark), a check that the page is super admin only,
 * and the tap → chart proxy timings of the charts plan §5 (Chrome at 4× CPU
 * throttle; the tablet run uses the APK instead).
 *
 *   E2E_BASE_URL=… E2E_API_URL=… pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts chart-gallery
 *
 * `GALLERY_TIMINGS=<file>` writes the timings as JSON; `GALLERY_RUNS` sets
 * the runs per target (default 5). The admin is demoted afterwards.
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/chart-gallery/', import.meta.url),
);
const FAMILIES = ['kit', 'cartesian', 'parts', 'radial', 'flow', 'time', 'stats', 'geo'] as const;
const RUNS = Number(process.env.GALLERY_RUNS ?? 5);
const ONE_PER_FAMILY = [
  ['kit', 'TrendChart'],
  ['cartesian', 'LineChart'],
  ['parts', 'DonutChart'],
  ['radial', 'GaugeChart'],
  ['flow', 'SankeyChart'],
  ['time', 'MatrixHeatmap'],
  ['stats', 'ParallelChart'],
  ['geo', 'ChoroplethMap'],
] as const;

/** Every chart on the page has drawn (or the page has none left loading). */
async function allDrawn(page: Page) {
  await page.waitForFunction(
    () =>
      !document.querySelector('[aria-busy="true"]') &&
      [...document.querySelectorAll('[data-echart]')].every((e) => e.hasAttribute('data-drawn')),
    null,
    { timeout: 120_000 },
  );
}

/** Scroll the whole page so every lazy family mounts, then back to the top. */
async function scrollThrough(page: Page) {
  for (let y = 0; y < 60; y++) {
    const done = await page.evaluate(() => {
      window.scrollBy(0, window.innerHeight);
      return window.innerHeight + window.scrollY >= document.body.scrollHeight - 2;
    });
    await page.waitForTimeout(150);
    if (done) break;
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}

/**
 * Client-side tap → first drawn chart, in ms: an injected link is clicked
 * from inside the page, and a MutationObserver stops the clock when the first
 * `[data-echart][data-drawn]` exists at the new URL.
 */
async function tapToChart(page: Page, href: string): Promise<number> {
  return page.evaluate(
    (to) =>
      new Promise<number>((resolve, reject) => {
        const a = document.createElement('a');
        a.href = to;
        document.body.append(a);
        const at = (u: string) => location.pathname + location.search === u;
        const start = performance.now();
        const seen = new MutationObserver(() => {
          if (at(to) && document.querySelector('[data-echart][data-drawn]')) {
            seen.disconnect();
            resolve(performance.now() - start);
          }
        });
        seen.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['data-drawn'],
        });
        setTimeout(() => reject(new Error(`no chart at ${to}`)), 60_000);
        a.click();
        a.remove();
      }),
    href,
  );
}

const summary = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length / 2;
  const median = s.length % 2 ? s[Math.floor(mid)] : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
  return {
    runs: xs.map(Math.round),
    median: Math.round(median ?? 0),
    max: Math.round(s.at(-1) ?? 0),
  };
};

test('chart gallery: super admin only, every family drawn, dark screenshots, tap → chart', async ({
  browser,
}) => {
  mkdirSync(OUT, { recursive: true });

  // Not a super admin: the page doesn't exist.
  const plain = await owner('gallery-plain', 'Gallery Plain Cafe');
  const other = await browser.newPage();
  await signIn(other, plain.email);
  await passConsent(other);
  await other.goto('/admin/dev/charts');
  await expect(other.getByText("This page doesn't exist.")).toBeVisible();
  await other.close();

  const admin = await superAdmin('gallery-admin', 'Gallery Admin', 'Gallery Cafe');
  try {
    await seedMinimal(admin);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await signInAdmin(page, admin);

    // Every family, dark, full page (GALLERY_SHOTS=0 skips them).
    for (const family of process.env.GALLERY_SHOTS === '0' ? [] : FAMILIES) {
      await page.goto(`/admin/dev/charts?family=${family}&view=dark`);
      await scrollThrough(page);
      await allDrawn(page);
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${OUT}${family}-dark.png`, fullPage: true });
    }
    // The whole gallery, light beside dark: every component is there.
    await page.goto('/admin/dev/charts');
    await scrollThrough(page);
    await allDrawn(page);
    await expect(page.locator('[data-gallery-item]')).not.toHaveCount(0);
    const names = await page
      .locator('[data-gallery-item]')
      .evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-gallery-item')))]);
    // Every component in `families.ts` (GALLERY_COMPONENT_COUNT).
    expect(names.length).toBe(47);
    await page.goto('/admin/dev/charts?family=cartesian');
    await scrollThrough(page);
    await allDrawn(page);
    await page.screenshot({ path: `${OUT}cartesian-light-and-dark.png`, fullPage: true });

    // Tap → chart at 4× CPU throttle (charts plan §5 proxy).
    const out = process.env.GALLERY_TIMINGS;
    if (out) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const result: Record<string, ReturnType<typeof summary>> = {};
      // One chart per family (its first component), the plan's §5 set;
      // `GALLERY_EXTRA=family:Chart,…` adds more (diagnosis).
      const extra = (process.env.GALLERY_EXTRA ?? '')
        .split(',')
        .filter(Boolean)
        .map((x) => x.split(':') as [string, string]);
      const chart = ([f, c]: readonly [string, string]): [string, string, string] => [
        `${f} · ${c}`,
        '/admin',
        `/admin/dev/charts?family=${f}&chart=${c}&view=light`,
      ];
      const targets: [string, string, string][] = [
        ['store dashboard', `${admin.business.base}/orders`, `${admin.business.base}/dashboard`],
        ...ONE_PER_FAMILY.map(chart),
        ...extra.map(chart),
      ];
      for (const [name, from, to] of targets) {
        const times: number[] = [];
        for (let i = 0; i < RUNS; i++) {
          await page.goto(from);
          await page.waitForLoadState('networkidle');
          times.push(await tapToChart(page, to));
        }
        result[name] = summary(times);
      }
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      writeFileSync(out, JSON.stringify(result, null, 2));
    }
    await page.close();
  } finally {
    await demote(admin.email);
  }
});
