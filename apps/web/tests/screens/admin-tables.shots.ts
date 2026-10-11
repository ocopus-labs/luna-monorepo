import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { owner } from '../e2e/catalog-fixtures';
import { settle } from '../e2e/support';
import { demote, signInAdmin, superAdmin, type Admin } from '../e2e/admin-fixtures';

/**
 * Design-review screenshots of the admin tables (admin-tables brief): the
 * shared toolbar (search, facets, IST date range, result count, Updated +
 * Refresh), active filters with a custom sort, empty-with-filters and
 * loading, for the main console tables at 1024 and 1280, light and dark,
 * as `atNN-<table>-<state>-<width>-<theme>.png`. Real API states on a
 * local dev API; network stubs only for the loading state.
 *
 *   pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts tests/screens/admin-tables.shots.ts
 *
 * The admin it creates is demoted afterwards.
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/admin-tables/', import.meta.url),
);
const WIDTHS = [1024, 1280] as const;
const THEMES = ['light', 'dark'] as const;

interface State {
  name: string;
  path: string;
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page) => Promise<void>;
}

const never = () => new Promise<never>(() => {});

async function shoot(page: Page, states: State[]) {
  mkdirSync(OUT, { recursive: true });
  const only = process.env.SHOTS?.split(',').filter(Boolean);
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await state.setup?.(page);
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(state.path);
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        await state.act?.(page);
        await page.waitForTimeout(350);
        await page.screenshot({
          path: `${OUT}${state.name}-${width}-${theme}.png`,
          fullPage: true,
          animations: 'disabled',
        });
      }
    }
  }
}

/** `YYYY-MM-DD` in IST, `days` ago. */
const istDay = (days = 0) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() - days * 86_400_000));

let admin: Admin;

test.beforeAll(async () => {
  admin = await superAdmin('at-shots', 'Meera Iyer', 'Admin Desk');
  // A few businesses so the tables have rows to sort and filter.
  await owner('at-shop-a', 'Bandra Social');
  await owner('at-shop-b', 'Koramangala Kitchen');
  await owner('at-shop-c', 'Anand Bhavan');
});
test.afterAll(async () => {
  if (admin) await demote(admin.email);
});

test('admin tables: toolbar, filters, empty and loading', async ({ page }) => {
  await signInAdmin(page, admin);
  const week = `from=${istDay(6)}&to=${istDay(0)}`;
  const custom = `from=${istDay(40)}&to=${istDay(10)}`;

  await shoot(page, [
    // Businesses (pa02): the canonical toolbar.
    { name: 'at01-businesses-default', path: '/admin/businesses' },
    {
      name: 'at01-businesses-filtered',
      path: `/admin/businesses?status=active&type=restaurant&${week}&sort=name&order=asc`,
    },
    {
      name: 'at01-businesses-custom-range',
      path: `/admin/businesses?${custom}`,
    },
    {
      name: 'at01-businesses-empty-filters',
      path: '/admin/businesses?q=no-such-business-zz&status=suspended',
    },
    {
      name: 'at01-businesses-loading',
      path: '/admin/businesses',
      setup: (p) => p.route('**/api/v1/admin/businesses?**', never),
    },
    // Users (pa04).
    { name: 'at02-users-default', path: '/admin/users' },
    {
      name: 'at02-users-filtered',
      path: `/admin/users?twoFactor=false&emailVerified=true&${week}`,
    },
    { name: 'at02-users-empty-filters', path: '/admin/users?q=zz-nobody-zz&role=super_admin' },
    {
      name: 'at02-users-loading',
      path: '/admin/users',
      setup: (p) => p.route('**/api/v1/admin/users?**', never),
    },
    // Subscriptions (pa06).
    { name: 'at03-subscriptions-default', path: '/admin/subscriptions' },
    {
      name: 'at03-subscriptions-filtered',
      path: `/admin/subscriptions?status=trialing&sort=currentPeriodEnd&order=asc`,
    },
    // Webhooks (pa13), polled while visible.
    { name: 'at04-webhooks-default', path: '/admin/webhooks' },
    {
      name: 'at04-webhooks-empty-filters',
      path: '/admin/webhooks?status=needs_attention&provider=stripe',
    },
    // Audit (pa15).
    { name: 'at05-audit-default', path: '/admin/audit' },
    { name: 'at05-audit-filtered', path: `/admin/audit?action=admin.export&${week}&order=asc` },
    // Invoices and announcements.
    { name: 'at06-invoices-default', path: '/admin/invoices' },
    { name: 'at07-announcements-default', path: '/admin/announcements' },
    // Reconcile findings on the revenue page (prefixed keys).
    { name: 'at08-drift-resolved', path: '/admin/revenue?drift_status=resolved' },
  ]);
});
