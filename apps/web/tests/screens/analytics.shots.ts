import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { passConsent, settle, signIn } from '../e2e/support';
import { restaurantOwner } from '../e2e/orders-fixtures';
import { istDay, seedMinimal, seedTradingDay } from '../e2e/analytics-fixtures';
import type { Owner } from '../e2e/catalog-fixtures';

/**
 * Design-review screenshots of Analytics phase A, the business home
 * (analytics-brief §13.3; an01–an07), into
 * docs/frontend/design/screens/analytics: owner on a trading day, STAFF,
 * ACCOUNTANT, the first day with its checklist, a minimal business, the
 * mobile "Now"-first layout, and the states (overview error, socket down,
 * yesterday, a feature-disabled notice). Seeds its own businesses.
 *
 *   SHOTS=an01,an02 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts analytics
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
const MINE = /^an0[1-7]/;

type Who = 'owner' | 'staff' | 'accountant' | 'fresh' | 'minimal';

interface Ctx {
  host: Owner;
  fresh: Owner;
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

const home = (o: Owner) => `${o.business.base}/dashboard`;

/** Wait for the figures and the hour chart to draw. */
const ready = async (p: Page) => {
  await p.locator('[data-home]').waitFor();
  await p
    .locator('[data-comparison-bars], [data-first-day]')
    .first()
    .waitFor({ timeout: 15_000 })
    .catch(() => {});
  await p.waitForTimeout(900);
};

const shots: Shot[] = [
  {
    name: 'an01-home-owner',
    path: (c) => home(c.host),
    widths: ALL,
    as: 'owner',
    act: ready,
    full: true,
  },
  {
    name: 'an02-home-staff',
    path: (c) => home(c.host),
    widths: ALL,
    as: 'staff',
    act: ready,
    full: true,
  },
  {
    name: 'an03-home-accountant',
    path: (c) => home(c.host),
    widths: ALL,
    as: 'accountant',
    act: ready,
    full: true,
  },
  {
    name: 'an04-home-first-day',
    path: (c) => home(c.fresh),
    widths: ALL,
    as: 'fresh',
    act: ready,
    full: true,
  },
  {
    name: 'an05-home-minimal',
    path: (c) => home(c.minimal),
    widths: ALL,
    as: 'minimal',
    act: ready,
    full: true,
  },
  {
    name: 'an06-home-mobile-now-first',
    path: (c) => home(c.host),
    widths: [375],
    as: 'owner',
    act: async (p) => {
      await ready(p);
      await p.locator('[data-now="stacked"]').scrollIntoViewIfNeeded();
      await p.evaluate(() => window.scrollBy(0, -16));
      await p.waitForTimeout(300);
    },
  },
  {
    name: 'an07a-state-overview-error',
    path: (c) => home(c.host),
    widths: ALL,
    as: 'owner',
    act: async (p, c) => {
      await p.route('**/api/v1/business/*/analytics/overview**', (r) =>
        r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"Internal"}' }),
      );
      await p.goto(home(c.host));
      await p.locator('[data-home]').waitFor();
      await p
        .getByText('Couldn’t load. Retry')
        .first()
        .waitFor({ timeout: 20_000 })
        .catch(() => {});
      await p.waitForTimeout(600);
    },
    full: true,
  },
  {
    name: 'an07b-state-socket-down',
    path: (c) => home(c.host),
    widths: ALL,
    as: 'owner',
    act: async (p, c) => {
      await p.route('**/socket.io/**', (r) => r.abort());
      await p.routeWebSocket(/socket\.io/, (ws) => ws.close());
      await p.goto(home(c.host));
      await ready(p);
      await p.waitForTimeout(2500);
    },
  },
  {
    name: 'an07c-state-yesterday',
    path: (c) => `${home(c.host)}?from=${istDay(-1)}&to=${istDay(-1)}`,
    widths: ALL,
    as: 'owner',
    act: ready,
    full: true,
  },
  {
    name: 'an07d-state-feature-disabled',
    path: (c) => `${home(c.host)}?feature_disabled=loyalty`,
    widths: ALL,
    as: 'owner',
    act: ready,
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
  const host = await restaurantOwner('shots-ana', 'Masala Junction');
  const s = await seedTradingDay(host);
  const fresh = await restaurantOwner('shots-ana-new', 'Chai Point Indiranagar');
  const minimal = await restaurantOwner('shots-ana-min', 'Dosa Corner');
  await seedMinimal(minimal);
  return {
    ctx: { host, fresh, minimal },
    emails: {
      owner: host.email,
      staff: s.staff.email,
      accountant: s.accountant.email,
      fresh: fresh.email,
      minimal: minimal.email,
    },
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

test('analytics home screens', async ({ browser }) => {
  test.setTimeout(3_600_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) {
    for (const f of readdirSync(ROOT))
      if (MINE.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  }
  const { ctx, emails } = await seed();
  const wanted = shots.filter((s) => !only || only.some((o) => s.name.startsWith(o)));
  for (const who of ['owner', 'staff', 'accountant', 'fresh', 'minimal'] as const) {
    const list = wanted.filter((s) => s.as === who);
    if (list.length) await shoot(browser, list, ctx, emails[who]);
  }
});
