import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

/**
 * UI-3 visual baselines (archetypes.md §10). Every story of the five
 * reference pages (*Reference/…*) and of *Page/KpiGrid and Kpi* and
 * *Page/DataTable v2*, from the fast static Storybook, full page at
 * 1280 × 800, in light and dark. A story already pinned to dark
 * (`globals={{ theme: 'dark' }}`, named "…, dark") is shot once.
 *
 * VIZ-1 adds the ECharts canvases (*Analytics/Chart kit* and the Finance
 * BarChart story), so a change to the engine or its parts that moves a pixel
 * of an existing chart fails here, plus the *Charts/EChart engine* demos of
 * the lazily loaded parts. VIZ-2 adds *Charts/Cartesian*: every cartesian
 * catalog component, its variants and its loading / empty / error states.
 * VIZ-3 adds *Charts/Part of whole* and *Charts/Radial and KPI*, VIZ-4
 * *Charts/Flow and hierarchy*, VIZ-5 *Charts/Time and stats*, VIZ-6 *Charts/Geo*.
 */

const STATIC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'storybook-static-fast');
const GROUPS =
  /^(?:reference-|page-kpigrid-and-kpi--|page-datatable-v2--|analytics-chart-kit--|finance-components--bar-chart|charts-echart-engine--|charts-cartesian--|charts-part-of-whole--|charts-radial-and-kpi--|charts-flow-and-hierarchy--|charts-time-and-stats--|charts-geo--)/;

interface IndexEntry {
  id: string;
  name: string;
  type: string;
}

function stories(): IndexEntry[] {
  const index = JSON.parse(readFileSync(join(STATIC, 'index.json'), 'utf8')) as {
    entries: Record<string, IndexEntry>;
  };
  return Object.values(index.entries).filter((e) => e.type === 'story' && GROUPS.test(e.id));
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  // ECharts canvases draw after their lazy engine chunks arrive.
  await page
    .waitForFunction(
      () => !document.querySelector('[data-echart]:not([data-drawn]):not([data-failed])'),
      null,
      {
        timeout: 10_000,
      },
    )
    .catch(() => undefined);
  // Two frames: Svelte effects and the KpiGrid container queries settle.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
  );
}

const list = stories();

test('the fast build has the stories the baselines cover', () => {
  expect(list.length).toBeGreaterThanOrEqual(50);
  for (const prefix of [
    'reference-overview',
    'reference-report',
    'reference-list',
    'reference-detail',
    'reference-settings',
    'page-kpigrid',
    'page-datatable',
    'analytics-chart-kit',
    'finance-components--bar-chart',
    'charts-echart-engine',
    'charts-cartesian',
    'charts-part-of-whole',
    'charts-radial-and-kpi',
    'charts-flow-and-hierarchy',
    'charts-time-and-stats',
    'charts-geo',
  ]) {
    expect(
      list.some((s) => s.id.startsWith(prefix)),
      prefix,
    ).toBe(true);
  }
});

for (const story of list) {
  const pinnedDark = /,\s*dark$/i.test(story.name);
  for (const theme of pinnedDark ? ['dark'] : ['light', 'dark']) {
    test(`${story.id} (${theme})`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.emulateMedia({ colorScheme: theme as 'light' | 'dark', reducedMotion: 'reduce' });
      const globals = pinnedDark ? '' : `&globals=theme:${theme}`;
      await page.goto(`/iframe.html?id=${story.id}&viewMode=story${globals}`);
      await page.locator('#storybook-root > *').first().waitFor({ state: 'attached' });
      await settle(page);
      expect(errors).toEqual([]);
      await expect(page).toHaveScreenshot(`${story.id}--${theme}.png`, { fullPage: true });
    });
  }
}
