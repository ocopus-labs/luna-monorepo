import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { test, type Page } from '@playwright/test';
import { createCafe, member, owner, type Owner } from '../e2e/catalog-fixtures';
import {
  billingState,
  invoicePage,
  setLiveRow,
  stubAccountBilling,
  stubBusinessBilling,
  type AccountRowInput,
} from '../e2e/billing-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';

/**
 * Design-review screenshots of platform admin phase A (platform-admin brief
 * §15, §17.3): pa21–pa25 at 375/768/1024/1280 and pa06/pa07 at 1024/1280,
 * light and dark, as `paNN-<state>-<width>-<theme>.png`. Real API states
 * where the dev API reaches them (Free, trial, the manager view, the launch
 * step, the admin list); network stubs or the business's live row for the
 * rest (past due, on hold, comp, the migration notice, a scheduled change).
 *
 *   pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts platform-admin
 *
 * `SHOTS=pa21,pa22-trial` limits the run to states with those prefixes.
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/platform-admin/', import.meta.url),
);
const ALL_WIDTHS = [375, 768, 1024, 1280] as const;
const ADMIN_WIDTHS = [1024, 1280] as const;
const THEMES = ['light', 'dark'] as const;

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
const setName = (email: string, name: string) =>
  db((c) => c.query('update users set name = $2 where email = $1', [email, name]));

interface State {
  name: string;
  path: string;
  widths?: readonly number[];
  setup?: (page: Page) => Promise<unknown>;
  act?: (page: Page) => Promise<void>;
}

async function shoot(page: Page, states: State[]) {
  mkdirSync(OUT, { recursive: true });
  const only = process.env.SHOTS?.split(',').filter(Boolean);
  for (const state of states) {
    if (only && !only.some((prefix) => state.name.startsWith(prefix))) continue;
    for (const width of state.widths ?? ALL_WIDTHS) {
      for (const theme of THEMES) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await state.setup?.(page);
        await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
        await page.emulateMedia({ colorScheme: theme });
        await page.goto(state.path);
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
        await settle(page);
        await state.act?.(page);
        await page.waitForTimeout(350);
        const overlay = await page
          .getByRole('dialog')
          .isVisible()
          .catch(() => false);
        await page.screenshot({
          path: `${OUT}${state.name}-${width}-${theme}.png`,
          fullPage: !overlay,
          animations: 'disabled',
        });
      }
    }
  }
}

const never = () => new Promise<never>(() => {});
const fail500 = (p: Page, glob: string) =>
  p.route(glob, (r) =>
    r.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' }),
  );

async function signedInOwner(page: Page, tag: string, business: string, name: string) {
  const host = await owner(tag, business);
  await setName(host.email, name);
  await signIn(page, host.email);
  await passConsent(page);
  return host;
}

const billingPath = (host: Owner) => `${host.business.base}/settings/billing`;

const ROWS = (host: Owner): AccountRowInput[] => [
  {
    businessId: host.business.id,
    name: 'Bandra Social',
    slug: host.business.slug,
    state: 'active',
  },
  {
    businessId: 'b-powai',
    name: 'Powai Corner',
    slug: 'powai-corner',
    type: 'restaurant',
    state: 'trial',
  },
  {
    businessId: 'b-colaba',
    name: 'Colaba Kitchen',
    slug: 'colaba-kitchen',
    type: 'restaurant',
    state: 'cancel-scheduled',
  },
  {
    businessId: 'b-worli',
    name: 'Worli Brew Bar',
    slug: 'worli-brew',
    type: 'bar',
    state: 'past-due',
  },
  {
    businessId: 'b-juhu',
    name: 'Juhu Truck',
    slug: 'juhu-truck',
    type: 'food_truck',
    state: 'on-hold',
  },
  {
    businessId: 'b-dadar',
    name: 'Dadar Dosa House',
    slug: 'dadar-dosa',
    type: 'restaurant',
    state: 'free',
  },
];

test('pa21 businesses and plans', async ({ page }) => {
  const host = await signedInOwner(page, 'pa21', 'Bandra Social', 'Asha Kulkarni');
  const used = {
    used: true,
    ended: false,
    available: false,
    businessId: 'b-powai',
    businessName: 'Powai Corner',
    endsAt: new Date(Date.now() + 9 * 86_400_000).toISOString(),
  };
  await shoot(page, [
    {
      name: 'pa21-loading',
      path: '/dashboard/billing',
      setup: (p) => p.route('**/api/v1/subscription/businesses', never),
    },
    {
      name: 'pa21-error',
      path: '/dashboard/billing',
      setup: (p) => fail500(p, '**/api/v1/subscription/businesses'),
    },
    {
      name: 'pa21-empty',
      path: '/dashboard/billing',
      setup: (p) => stubAccountBilling(p, () => []),
    },
    { name: 'pa21-one', path: '/dashboard/billing' },
    {
      name: 'pa21-many',
      path: '/dashboard/billing',
      setup: (p) => stubAccountBilling(p, () => ROWS(host), { trial: used }),
    },
    {
      name: 'pa21-migration',
      path: '/dashboard/billing',
      setup: (p) =>
        stubAccountBilling(
          p,
          () => [
            {
              businessId: host.business.id,
              name: 'Bandra Social',
              slug: host.business.slug,
              state: 'active',
            },
            {
              businessId: 'b-powai',
              name: 'Powai Corner',
              slug: 'powai-corner',
              type: 'restaurant',
              state: 'comp',
            },
            {
              businessId: 'b-colaba',
              name: 'Colaba Kitchen',
              slug: 'colaba-kitchen',
              type: 'restaurant',
              state: 'comp',
            },
          ],
          {
            trial: {
              used: true,
              ended: true,
              available: false,
              businessId: host.business.id,
              businessName: 'Bandra Social',
              endsAt: '2026-10-03T06:00:00Z',
            },
            migration: {
              primaryBusinessId: host.business.id,
              primaryBusinessName: 'Bandra Social',
              planName: 'Pro',
              compUntil: new Date(Date.now() + 12 * 86_400_000).toISOString(),
              compBusinesses: 2,
              canMove: true,
            },
          },
        ),
    },
  ]);
  // Rows with the comp businesses use `source: comp`, which the dialog lists.
  await shoot(page, [
    {
      name: 'pa21-move-dialog',
      path: '/dashboard/billing',
      widths: [375, 1280],
      setup: (p) =>
        stubAccountBilling(
          p,
          () => [
            {
              businessId: host.business.id,
              name: 'Bandra Social',
              slug: host.business.slug,
              state: 'active',
            },
            {
              businessId: 'b-powai',
              name: 'Powai Corner',
              slug: 'powai-corner',
              type: 'restaurant',
              state: 'comp',
            },
            {
              businessId: 'b-colaba',
              name: 'Colaba Kitchen',
              slug: 'colaba-kitchen',
              type: 'restaurant',
              state: 'comp',
            },
          ],
          {
            migration: {
              primaryBusinessId: host.business.id,
              primaryBusinessName: 'Bandra Social',
              planName: 'Pro',
              compUntil: new Date(Date.now() + 12 * 86_400_000).toISOString(),
              compBusinesses: 2,
              canMove: true,
            },
          },
        ),
      act: async (p) => {
        await p.getByRole('button', { name: 'Move this plan to…' }).click();
        await p.getByRole('radio', { name: 'Powai Corner' }).click();
      },
    },
  ]);
});

test('pa22 plan and billing for one business', async ({ page }) => {
  test.setTimeout(1_200_000);
  const host = await signedInOwner(page, 'pa22', 'Bandra Social', 'Asha Kulkarni');
  const id = host.business.id;
  const path = billingPath(host);
  const busyUsage = () => ({
    periodStart: '2026-10-01T00:00:00.000Z',
    periodEnd: '2026-10-31T18:29:59.000Z',
    usage: [
      { metric: 'teamMembers', used: 6, limit: 15 },
      { metric: 'ordersPerMonth', used: 1840, limit: null },
    ],
  });
  const freeUsage = () => ({
    periodStart: '2026-10-01T00:00:00.000Z',
    periodEnd: '2026-10-31T18:29:59.000Z',
    usage: [
      { metric: 'teamMembers', used: 2, limit: 2 },
      { metric: 'ordersPerMonth', used: 86, limit: 100 },
    ],
  });
  const stub =
    (
      state: Parameters<typeof billingState>[1],
      over: Record<string, unknown> = {},
      extra: Partial<Parameters<typeof stubBusinessBilling>[2]> = {},
    ) =>
    (p: Page) =>
      stubBusinessBilling(p, id, {
        subscription: () => billingState(id, state, over),
        usage: state === 'free' || state === 'on-hold' ? freeUsage : busyUsage,
        invoices: () =>
          state === 'free' || state === 'trial' || state === 'comp'
            ? { invoices: [], nextCursor: null }
            : invoicePage(3, 'next'),
        ...extra,
      });
  await shoot(page, [
    { name: 'pa22-free', path, setup: stub('free', { trialIneligibleReason: 'trial_used' }) },
    { name: 'pa22-trial', path },
    { name: 'pa22-active', path, setup: stub('active', {}, { taxExclusive: true }) },
    { name: 'pa22-cancel-scheduled', path, setup: stub('cancel-scheduled') },
    { name: 'pa22-downgrade-scheduled', path, setup: stub('downgrade-scheduled') },
    { name: 'pa22-past-due', path, setup: stub('past-due') },
    { name: 'pa22-on-hold', path, setup: stub('on-hold') },
    { name: 'pa22-comp', path, setup: stub('comp') },
    {
      name: 'pa22-loading',
      path,
      widths: [375, 1280],
      setup: (p) => p.route(`**/api/v1/business/${id}/billing/**`, never),
    },
    {
      name: 'pa22-error',
      path,
      widths: [375, 1280],
      setup: (p) => fail500(p, `**/api/v1/business/${id}/billing/subscription`),
    },
    {
      name: 'pa22-cancel-confirm',
      path,
      widths: [375, 1280],
      setup: stub('active'),
      act: async (p) => {
        await p.getByRole('button', { name: 'Cancel plan' }).click();
      },
    },
    {
      name: 'pa22-upgrade-confirm',
      path,
      widths: [375, 1280],
      setup: stub('active'),
      act: async (p) => {
        await p.getByRole('button', { name: 'Upgrade to Enterprise' }).click();
      },
    },
  ]);
});

test('pa22 manager read-only', async ({ page }) => {
  const host = await owner('pa22-mgr', 'Bandra Social');
  await setName(host.email, 'Asha Kulkarni');
  const mgr = await member(host, 'pa22-mgr-m', 'manager');
  await setName(mgr.email, 'Rohan Mehta');
  await signIn(page, mgr.email);
  await passConsent(page);
  await shoot(page, [{ name: 'pa22-manager', path: billingPath(host) }]);
});

test('pa23 result', async ({ page }) => {
  const host = await signedInOwner(page, 'pa23', 'Bandra Social', 'Asha Kulkarni');
  const id = host.business.id;
  const result = (q: string) => `/dashboard/subscriptions/result?business=${id}&plan=pro&${q}`;
  const rows = (p: Page) =>
    stubAccountBilling(p, () => [
      { businessId: id, name: 'Bandra Social', slug: host.business.slug, state: 'free' },
    ]);
  await shoot(page, [
    {
      name: 'pa23-confirming',
      path: result('from=checkout'),
      setup: async (p) => {
        await rows(p);
        await stubBusinessBilling(p, id, { subscription: () => billingState(id, 'free') });
      },
    },
    {
      name: 'pa23-confirmed',
      path: result('from=checkout'),
      setup: async (p) => {
        await rows(p);
        await stubBusinessBilling(p, id, { subscription: () => billingState(id, 'active') });
      },
    },
    { name: 'pa23-payment-failed', path: result('from=checkout&status=failed'), setup: rows },
    { name: 'pa23-cancelled', path: result('from=checkout&status=cancelled'), setup: rows },
  ]);
});

test('pa24 plan banners', async ({ page }) => {
  const host = await signedInOwner(page, 'pa24', 'Bandra Social', 'Asha Kulkarni');
  const dashboard = `${host.business.base}/dashboard`;
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
  // A raw row write skips the API's context-cache bump; a business update bumps it.
  const live = async (set: Parameters<typeof setLiveRow>[1]) => {
    await setLiveRow(host.business.id, set);
    await host.call('PATCH', `/api/v1/business/${host.business.id}`, {
      description: `Cafe in Bandra ${Date.now()}`,
    });
  };
  // A new owner's first business is on the Pro trial: end it in two days.
  await live({ trial_end: day(2) });
  await shoot(page, [{ name: 'pa24-trial-ending-owner', path: dashboard }]);
  await live({ status: 'past_due', past_due_ends_at: day(5) });
  await shoot(page, [{ name: 'pa24-past-due-owner', path: dashboard }]);
  await live({ status: 'on_hold' });
  await shoot(page, [{ name: 'pa24-on-hold-owner', path: dashboard }]);
  await shoot(page, [
    {
      name: 'pa24-account-rail',
      path: '/dashboard',
      widths: [1024, 1280],
      setup: (p) => stubAccountBilling(p, () => ROWS(host)),
    },
  ]);
  // A manager reads the state, with no action.
  await live({ status: 'past_due', past_due_ends_at: day(5) });
  const mgr = await member(host, 'pa24-mgr', 'manager');
  await page.context().clearCookies();
  await signIn(page, mgr.email);
  await passConsent(page);
  await shoot(page, [{ name: 'pa24-past-due-manager', path: dashboard, widths: [375, 1280] }]);
});

test('pa25 launch step', async ({ page }) => {
  const host = await signedInOwner(page, 'pa25', 'Bandra Social', 'Asha Kulkarni');
  const second = await createCafe(host.call, 'Powai Corner');
  for (const id of [host.business.id, second.id]) {
    await host.call('PATCH', `/api/v1/business/${id}/onboarding`, {
      currentStepId: 'launch',
      furthestStepId: 'launch',
      skippedStepIds: ['catalog', 'tables', 'payment'],
    });
  }
  await shoot(page, [
    { name: 'pa25-trial', path: `/business/setup?resume=${host.business.id}` },
    { name: 'pa25-free-reason', path: `/business/setup?resume=${second.id}` },
  ]);
});

test('pa06 and pa07 admin subscriptions', async ({ page }) => {
  const admin = await owner('pa06-admin', 'Admin Desk');
  await setName(admin.email, 'Meera Iyer');
  await db((c) => c.query("update users set role = 'super_admin' where email = $1", [admin.email]));
  await signIn(page, admin.email);
  await passConsent(page);
  const openFirst = async (p: Page) => {
    await p.locator('[data-row-primary]').first().click();
    await p.getByRole('dialog').getByRole('heading', { name: 'Timeline' }).waitFor();
  };
  await shoot(page, [
    { name: 'pa06-list', path: '/admin/subscriptions', widths: ADMIN_WIDTHS },
    { name: 'pa06-filtered', path: '/admin/subscriptions?source=dodo', widths: ADMIN_WIDTHS },
    {
      name: 'pa06-empty',
      path: '/admin/subscriptions?q=no-such-business-zz',
      widths: ADMIN_WIDTHS,
    },
    {
      name: 'pa06-loading',
      path: '/admin/subscriptions',
      widths: ADMIN_WIDTHS,
      setup: (p) => p.route('**/api/v1/admin/subscriptions?**', never),
    },
    {
      name: 'pa06-error',
      path: '/admin/subscriptions',
      widths: ADMIN_WIDTHS,
      setup: (p) => fail500(p, '**/api/v1/admin/subscriptions?**'),
    },
    { name: 'pa06-small-screen', path: '/admin/subscriptions', widths: [768] },
    {
      name: 'pa07-drawer',
      path: '/admin/subscriptions?source=dodo',
      widths: ADMIN_WIDTHS,
      act: openFirst,
    },
  ]);
  await db((c) => c.query("update users set role = 'user' where email = $1", [admin.email]));
});
