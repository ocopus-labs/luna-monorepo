import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { inviteToken, passConsent, settle, signIn } from '../e2e/support';
import { restaurantOwner } from '../e2e/orders-fixtures';
import { istDay, seedMinimal } from '../e2e/analytics-fixtures';
import { seedTrends } from '../e2e/analytics-trends-fixtures';
import { setFeature, type Owner } from '../e2e/catalog-fixtures';
import { fin } from '../e2e/finance-fixtures';

/**
 * Design-review screenshots of Analytics phase C (analytics-brief §13.3;
 * an08 and an13–an20) into docs/frontend/design/screens/analytics, at
 * 375/768/1024/1280, light and dark. Seeds its own businesses: one with six
 * weeks of trade, two saved reports and a second outlet; a third outlet
 * where the owner is only STAFF (an08's "no money for your role"); the
 * accountant and STAFF members of the first.
 *
 *   SHOTS=an13,an17 WIDTHS=1280 THEMES=light pnpm --filter web exec playwright test \
 *     --config tests/screens/playwright.config.ts analytics-reports
 */

const ROOT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/analytics/', import.meta.url),
);
const WIDTHS = (process.env.WIDTHS?.split(',').map(Number) ?? [375, 768, 1024, 1280]) as number[];
const THEMES = (process.env.THEMES?.split(',') ?? ['light', 'dark']) as ('light' | 'dark')[];
const HEIGHT: Record<number, number> = { 375: 812, 768: 1024, 1024: 768, 1280: 800 };
const ALL = [375, 768, 1024, 1280];
const MINE = /^an(08|1[3-9]|20)/;

type Who = 'owner' | 'staff' | 'accountant';

interface Ctx {
  host: Owner;
}

interface Shot {
  name: string;
  path: (ctx: Ctx) => string;
  widths: readonly number[];
  as: Who;
  act?: (page: Page, ctx: Ctx) => Promise<void>;
  full?: boolean;
}

const reports = (o: Owner) => `${o.business.base}/dashboard/reports`;
const builder = (o: Owner) => `${o.business.base}/dashboard/reports/builder`;

const ready = async (p: Page) => {
  await p.locator('[data-reports], [data-builder], [data-state-notice]').first().waitFor();
  await p
    .locator('[data-summary], [data-result]')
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

/** Fill the builder: rows by `dims`, figures `metrics`, then run. */
const build =
  (dims: string[], metrics: string[], extra?: (p: Page) => Promise<void>) => async (p: Page) => {
    await ready(p);
    await p.getByRole('combobox', { name: 'Group by' }).click();
    await p.getByRole('option', { name: dims[0], exact: true }).click();
    if (dims[1]) {
      await p.getByRole('combobox', { name: 'Then by' }).click();
      await p.getByRole('option', { name: dims[1], exact: true }).click();
    }
    for (const box of await p.getByRole('checkbox').all()) {
      if ((await box.getAttribute('aria-checked')) === 'true' && !(await box.isDisabled())) {
        await box.click();
      }
    }
    for (const m of metrics) await p.getByRole('checkbox', { name: m, exact: true }).click();
    await extra?.(p);
    await p.getByRole('button', { name: 'Run' }).click();
    await p
      .getByRole('table', { name: 'Report result' })
      .waitFor({ timeout: 20_000 })
      .catch(() => {});
    await p.waitForTimeout(600);
  };

const shots: Shot[] = [
  {
    name: 'an08-home-multi-outlet',
    path: (c) => `${c.host.business.base}/dashboard`,
    widths: ALL,
    as: 'owner',
    act: async (p) => {
      await p.locator('[data-section="outlets"]').waitFor({ timeout: 20_000 });
      await p.waitForTimeout(800);
    },
    full: true,
  },
  {
    name: 'an13-reports-hub',
    path: (c) => reports(c.host),
    widths: ALL,
    as: 'owner',
    act: ready,
    full: true,
  },
  {
    name: 'an13b-reports-daily-table',
    path: (c) => `${reports(c.host)}?from=${istDay(-6)}&to=${istDay(0)}`,
    widths: ALL,
    as: 'owner',
    act: async (p) => {
      await at('daily')(p);
      await p.getByRole('radio', { name: 'Table' }).first().click().catch(() => {});
      await p.waitForTimeout(400);
    },
  },
  {
    name: 'an13c-reports-items-methods',
    path: (c) => reports(c.host),
    widths: ALL,
    as: 'owner',
    act: at('items'),
  },
  {
    name: 'an14-reports-quick-exports',
    path: (c) => reports(c.host),
    widths: ALL,
    as: 'owner',
    act: at('quick'),
  },
  {
    name: 'an15-reports-saved-accounting',
    path: (c) => reports(c.host),
    widths: ALL,
    as: 'owner',
    act: at('saved'),
  },
  {
    name: 'an16-reports-accountant-hub',
    path: (c) => reports(c.host),
    widths: ALL,
    as: 'accountant',
    act: ready,
    full: true,
  },
  {
    name: 'an17-builder-result',
    path: (c) => builder(c.host),
    widths: ALL,
    as: 'owner',
    act: build(['Date'], ['Net sales', 'Bills', 'Average bill']),
    full: true,
  },
  {
    name: 'an17b-builder-truncated',
    path: (c) => `${builder(c.host)}`,
    widths: ALL,
    as: 'owner',
    act: async (p, c) => {
      // A 1,000-row cap is a lot of seed; the notice is the server's, so
      // stand in a truncated response for the shot only.
      await p.route('**/api/v1/business/*/analytics/reports/query', async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as { result: { meta: Record<string, unknown> } };
        body.result.meta.truncated = true;
        body.result.meta.totalRows = 4210;
        await route.fulfill({ response: res, json: body });
      });
      await build(['Item', 'Date'], ['Item quantity', 'Item sales'])(p);
      void c;
    },
  },
  {
    name: 'an17c-builder-by-method',
    path: (c) => builder(c.host),
    widths: ALL,
    as: 'owner',
    act: build(['Payment method'], ['Gross sales', 'Net sales', 'Bills']),
  },
  {
    name: 'an18-builder-empty',
    path: (c) => builder(c.host),
    widths: ALL,
    as: 'owner',
    act: ready,
  },
  {
    name: 'an18b-builder-no-rows',
    path: (c) => builder(c.host),
    widths: ALL,
    as: 'owner',
    act: build(['Staff'], ['Net sales'], async (p) => {
      await p.getByRole('combobox', { name: 'Status' }).click();
      await p.getByRole('option', { name: 'Waiting for approval' }).click();
    }),
  },
  {
    name: 'an18c-builder-options-error',
    path: (c) => builder(c.host),
    widths: ALL,
    as: 'owner',
    act: async (p, c) => {
      await p.route('**/api/v1/business/*/analytics/reports/dimensions', (r) =>
        r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"Internal"}' }),
      );
      await p.goto(builder(c.host));
      await p
        .getByText(/Couldn't load the report options/)
        .first()
        .waitFor({ timeout: 20_000 })
        .catch(() => {});
    },
  },
  {
    name: 'an18d-builder-save-dialog',
    path: (c) => builder(c.host),
    widths: ALL,
    as: 'owner',
    act: async (p) => {
      await build(['Category'], ['Item quantity', 'Item sales'])(p);
      await p.getByRole('button', { name: 'Save' }).click();
      await p.getByRole('dialog').waitFor();
      await p.getByLabel('Name').fill('Category sales, last 30 days');
      await p.waitForTimeout(300);
    },
  },
  {
    name: 'an19-range-picker',
    path: (c) => reports(c.host),
    widths: ALL,
    as: 'owner',
    act: async (p) => {
      await ready(p);
      await p
        .getByRole('button', { name: /Last 30 days|Choose dates|Pick a range/ })
        .first()
        .click()
        .catch(() => {});
      await p.waitForTimeout(500);
    },
  },
  {
    name: 'an19b-range-366-error',
    path: (c) => `${reports(c.host)}?from=${istDay(-400)}&to=${istDay(0)}`,
    widths: ALL,
    as: 'owner',
    act: async (p) => {
      await p.locator('[data-reports]').waitFor();
      await p
        .getByText(/366|range/i)
        .first()
        .waitFor({ timeout: 15_000 })
        .catch(() => {});
      await p.waitForTimeout(600);
    },
  },
  {
    name: 'an20-reports-staff-forbidden',
    path: (c) => reports(c.host),
    widths: ALL,
    as: 'staff',
    act: async (p) => {
      await p.getByRole('heading', { name: /Reports are for managers/ }).waitFor();
    },
  },
  {
    name: 'an20b-builder-accountant-forbidden',
    path: (c) => builder(c.host),
    widths: ALL,
    as: 'accountant',
    act: async (p) => {
      await p.getByRole('heading', { name: /report builder is for managers/ }).waitFor();
    },
  },
  {
    name: 'an20c-reports-section-error',
    path: (c) => reports(c.host),
    widths: ALL,
    as: 'owner',
    act: async (p, c) => {
      await p.route('**/api/v1/business/*/analytics/reports/saved', (r) =>
        r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"Internal"}' }),
      );
      await p.goto(reports(c.host));
      await at('saved')(p);
    },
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
  const host = await restaurantOwner('shots-anc', 'Masala Junction');
  const s = await seedTrends(host, 6);
  // an15: two saved reports, one shared.
  for (const [name, isShared, config] of [
    [
      'Net sales by day',
      true,
      { dimensions: ['date'], metrics: ['netSales', 'bills'], filters: { from: istDay(-29), to: istDay(0) } },
    ],
    [
      'Card and UPI by staff',
      false,
      { dimensions: ['staff', 'paymentMethod'], metrics: ['grossSales'], filters: { from: istDay(-6), to: istDay(0) } },
    ],
  ] as const) {
    await host.call('POST', `${fin(host)}/analytics/reports/saved`, { name, isShared, config });
  }
  // an08: a second outlet the owner owns, and a third where they are STAFF.
  const created = await host.call<{ business?: Owner['business'] } & Partial<Owner['business']>>(
    'POST',
    '/api/v1/business',
    {
      name: 'Masala Junction Indiranagar',
      type: 'restaurant',
      address: { country: 'IN', city: 'Bengaluru', state: 'KA' },
      contact: { phone: '+919800000001' },
      settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
    },
  );
  const b = (created.business ?? created) as Owner['business'];
  const second: Owner = {
    ...host,
    business: { id: b.id, slug: b.slug, type: b.type, name: b.name, base: `/${b.type}/${b.slug}` },
  };
  await seedMinimal(second);
  const chai = await restaurantOwner('shots-anc-chai', 'Chai Point Koramangala');
  await seedMinimal(chai);
  await setFeature(chai, 'team', true).catch(() => {});
  const { invitation } = await chai.call<{ invitation: { id: string } }>(
    'POST',
    `/api/v1/business/${chai.business.id}/team/invite`,
    { email: host.email, role: 'staff' },
  );
  await host.call('POST', `/api/v1/invitations/${await inviteToken(invitation.id)}/accept`);
  return {
    ctx: { host },
    emails: { owner: host.email, staff: s.staff.email, accountant: s.accountant.email },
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
        await page.keyboard.press('Escape').catch(() => {});
        await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
      }
    }
  }
  await context.close();
}

test('analytics reports screens', async ({ browser }) => {
  test.setTimeout(5_400_000);
  const only = process.env.SHOTS?.split(',');
  mkdirSync(ROOT, { recursive: true });
  if (!only) {
    for (const f of readdirSync(ROOT))
      if (MINE.test(f) && f.endsWith('.png')) rmSync(`${ROOT}${f}`);
  }
  const { ctx, emails } = await seed();
  const wanted = shots.filter((s) => !only || only.some((o) => s.name.startsWith(o)));
  for (const who of ['owner', 'accountant', 'staff'] as const) {
    const list = wanted.filter((s) => s.as === who);
    if (list.length) await shoot(browser, list, ctx, emails[who]);
  }
});
