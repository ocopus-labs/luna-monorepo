import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { passConsent, settle, signIn } from '../e2e/support';
import { restaurantOwner } from '../e2e/orders-fixtures';
import { istDay, seedMinimal } from '../e2e/analytics-fixtures';
import { seedTrends } from '../e2e/analytics-trends-fixtures';
import type { Owner } from '../e2e/catalog-fixtures';

/**
 * Design-review screenshots of Analytics phase B, the analytics page
 * (analytics-brief §13.3; an09–an12 and their states), into
 * docs/frontend/design/screens/analytics. Seeds its own businesses: one
 * with six weeks of trade (trend, heatmap, staff, costs), a minimal one
 * with a week (features off, heatmap not yet), and a STAFF member.
 *
 *   SHOTS=an09,an10 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts analytics-trends
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/analytics/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
// 820 (the budget tablet, portrait) and 1440 only when asked: WIDTHS=820,1440.
const HEIGHT: Record<number, number> = {
  375: 812,
  768: 1024,
  820: 1180,
  1024: 768,
  1280: 800,
  1440: 900,
};
const ALL = [375, 768, 820, 1024, 1280, 1440];
const MINE = /^an(09|1[0-2])/;

type Who = 'owner' | 'staff' | 'minimal';

interface Ctx {
  host: Owner;
  minimal: Owner;
}

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
  full?: boolean;
}

const analytics = (o: Owner) => `${o.business.base}/dashboard/analytics`;

/** Wait for the strip and the charts to draw. */
const ready = async (p: Page) => {
  await p.locator('[data-analytics], [data-slot="page-empty"], [data-state-notice]').first().waitFor();
  await p
    .locator('[data-section="strip"] section')
    .first()
    .waitFor({ timeout: 20_000 })
    .catch(() => {});
  await p
    .locator('[data-trend-chart], [data-heatmap]')
    .first()
    .waitFor({ timeout: 20_000 })
    .catch(() => {});
  await p.waitForTimeout(1200);
};

/** Scroll a section to the top of the viewport, under the app bar. */
const at = (section: string) => async (p: Page) => {
  await ready(p);
  const el = p.locator(`[data-section="${section}"]`).first();
  await el.waitFor({ timeout: 15_000 });
  await el.evaluate((n) => {
    const top = n.getBoundingClientRect().top + window.scrollY - 80;
    window.scrollTo({ top, behavior: 'instant' as ScrollBehavior });
  });
  await p.waitForTimeout(500);
};

const shots: Shot[] = [
  {
    name: 'an09-analytics-overview',
    path: (c) => analytics(c.host),
    widths: ALL,
    as: 'owner',
    act: ready,
    full: true,
  },
  {
    name: 'an09b-analytics-week-compare',
    path: (c) => `${analytics(c.host)}?from=${istDay(-6)}&to=${istDay(0)}&compare=week`,
    widths: ALL,
    as: 'owner',
    act: ready,
  },
  {
    name: 'an10-analytics-trend-sources',
    path: (c) => analytics(c.host),
    widths: ALL,
    as: 'owner',
    act: at('trend'),
  },
  {
    name: 'an10b-analytics-trend-table',
    path: (c) => analytics(c.host),
    widths: ALL,
    as: 'owner',
    act: async (p) => {
      await at('trend')(p);
      await p
        .getByRole('radio', { name: 'Table' })
        .first()
        .click()
        .catch(() => {});
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'an10c-analytics-payment-mix',
    path: (c) => analytics(c.host),
    widths: ALL,
    as: 'owner',
    act: at('methods'),
  },
  {
    name: 'an11-analytics-items-heatmap',
    path: (c) => analytics(c.host),
    widths: ALL,
    as: 'owner',
    act: at('items'),
  },
  {
    name: 'an11b-analytics-heatmap',
    path: (c) => analytics(c.host),
    widths: ALL,
    as: 'owner',
    act: async (p) => {
      await at('heatmap')(p);
      // Focus a busy cell: the keyboard read-out shows as a tooltip.
      const cell = p.locator('[data-heatmap] [role="gridcell"][data-step="8"]').first();
      await cell.focus().catch(() => {});
      await p.waitForTimeout(300);
    },
  },
  {
    name: 'an11c-analytics-heatmap-not-yet',
    path: (c) => analytics(c.minimal),
    widths: ALL,
    as: 'minimal',
    act: at('heatmap'),
  },
  {
    name: 'an12-analytics-staff-costs',
    path: (c) => analytics(c.host),
    widths: ALL,
    as: 'owner',
    act: at('staff'),
  },
  {
    name: 'an12b-analytics-features-off',
    path: (c) => analytics(c.minimal),
    widths: ALL,
    as: 'minimal',
    act: ready,
    full: true,
  },
  {
    name: 'an12c-analytics-staff-forbidden',
    path: (c) => analytics(c.host),
    widths: [375, 1280],
    as: 'staff',
    act: async (p) => {
      await p.getByRole('heading', { name: /Analytics is for managers and owners/ }).waitFor();
    },
  },
  {
    name: 'an12d-analytics-section-error',
    path: (c) => analytics(c.host),
    widths: [375, 1280],
    as: 'owner',
    act: async (p, c) => {
      await p.route('**/api/v1/business/*/analytics/trend**', (r) =>
        r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"Internal"}' }),
      );
      await p.goto(analytics(c.host));
      await p
        .getByText(/Couldn't load the trend/)
        .first()
        .waitFor({ timeout: 20_000 })
        .catch(() => {});
      await p.waitForTimeout(600);
    },
    full: true,
  },
];

async function login(page: Page, email: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await signIn(page, email);
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await page.waitForTimeout(20_000);
    }
  }
  await passConsent(page);
}

async function seed(): Promise<{ ctx: Ctx; emails: Record<Who, string> }> {
  const host = await restaurantOwner('shots-anb', 'Masala Junction');
  const s = await seedTrends(host, 6);
  const minimal = await restaurantOwner('shots-anb-min', 'Dosa Corner');
  await seedMinimal(minimal);
  return {
    ctx: { host, minimal },
    emails: { owner: host.email, staff: s.staff.email, minimal: minimal.email },
  };
}

async function shoot(browser: Browser, list: Shot[], ctx: Ctx, email: string) {
  const context = await browser.newContext({ reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await login(page, email);
  for (const shot of list) {
    for (const width of shot.widths) {
      if (!WIDTHS.includes(width)) continue;
      for (const theme of THEMES) {
        await page.setViewportSize({ width, height: HEIGHT[width] ?? 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(shot.path(ctx));
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        try {
          await shot.act?.(page, ctx);
        } catch (error) {
          console.warn(`${shot.name} @${width}: ${String(error).split('\n')[0]}`);
        }
        await page.waitForTimeout(400);
        await page.screenshot({
          path: `${ROOT}${shot.name}-${width}-${theme}.png`,
          fullPage: shot.full === true,
        });
        await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
      }
    }
  }
  await context.close();
}

test('analytics page screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) {
    for (const f of readdirSync(ROOT))
      if (MINE.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  }
  const { ctx, emails } = await seed();
  const wanted = shots.filter((s) => !only || only.some((o) => s.name.startsWith(o)));
  for (const who of ['owner', 'staff', 'minimal'] as const) {
    const list = wanted.filter((s) => s.as === who);
    if (list.length) await shoot(browser, list, ctx, emails[who]);
  }
});
