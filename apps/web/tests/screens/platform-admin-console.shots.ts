import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Browser, type Page } from '@playwright/test';
import { owner } from '../e2e/catalog-fixtures';
import { passConsent, settle, signIn } from '../e2e/support';
import {
  db,
  demote,
  maintenanceOff,
  signInAdmin,
  superAdmin,
  type Admin,
} from '../e2e/admin-fixtures';

/**
 * Design-review screenshots of platform admin phase B (platform-admin brief
 * §15.1, §17.3): pa01–pa20 at 1024/1280 (the console's widths), plus 375 for
 * the support-session banner and the maintenance page, light and dark, as
 * `paNN-<state>-<width>-<theme>.png`. Real API states on the dev API with
 * BILLING_GATEWAY=fake; network stubs only for loading/error states.
 *
 *   pnpm --filter web exec playwright test --config tests/screens/playwright.config.ts platform-admin-console
 *
 * Shared rows it changes are restored: the admins are demoted, maintenance is
 * turned off, support sessions are stopped.
 */

const OUT = fileURLToPath(
  new URL('../../../../docs/frontend/design/screens/platform-admin/', import.meta.url),
);
const ADMIN = [1024, 1280] as const;
const WITH_PHONE = [375, 1024, 1280] as const;
const THEMES = ['light', 'dark'] as const;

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
    for (const width of state.widths ?? ADMIN) {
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
          .first()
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
const idOf = (email: string) =>
  db(
    async (c) =>
      (await c.query('select id from users where email = $1', [email])).rows[0].id as string,
  );

let admin: Admin;
let noTwoFactor: { email: string } | null = null;

test.beforeAll(async () => {
  admin = await superAdmin('pa-b-shots', 'Meera Iyer', 'Admin Desk');
});
test.afterAll(async () => {
  await maintenanceOff();
  if (admin) await demote(admin.email);
  if (noTwoFactor) await demote(noTwoFactor.email);
});

test('pa01–pa18 admin console', async ({ page }) => {
  const shop = await owner('pa-b-shop', 'Bandra Social');
  await db((c) => c.query('update users set name = $2 where email = $1', [shop.email, 'Asha Rao']));
  const shopOwner = await idOf(shop.email);
  await signInAdmin(page, admin);

  const click = (name: RegExp | string) => async (p: Page) => {
    await p.getByRole('button', { name }).first().click();
    await p.getByRole('dialog').last().waitFor();
  };
  const openRow = async (p: Page) => {
    await p.locator('[data-row-primary]').first().click();
    await p.getByRole('dialog').first().waitFor();
    await p.waitForLoadState('networkidle').catch(() => {});
  };

  await shoot(page, [
    { name: 'pa01-overview', path: '/admin' },
    {
      name: 'pa01-loading',
      path: '/admin',
      setup: (p) => p.route('**/api/v1/admin/overview', never),
    },
    { name: 'pa02-list', path: '/admin/businesses' },
    {
      name: 'pa02-bulk',
      path: '/admin/businesses',
      act: async (p) => {
        const boxes = p.getByRole('checkbox');
        for (let i = 1; i <= 3; i++) await boxes.nth(i).click();
      },
    },
    { name: 'pa02-empty', path: '/admin/businesses?q=no-such-business-zz' },
    {
      name: 'pa02-error',
      path: '/admin/businesses',
      setup: (p) => fail500(p, '**/api/v1/admin/businesses?**'),
    },
    { name: 'pa03-overview', path: `/admin/businesses/${shop.business.id}` },
    { name: 'pa03-billing', path: `/admin/businesses/${shop.business.id}?tab=billing` },
    { name: 'pa03-orders', path: `/admin/businesses/${shop.business.id}?tab=orders` },
    { name: 'pa03-payments', path: `/admin/businesses/${shop.business.id}?tab=payments` },
    { name: 'pa03-audit', path: `/admin/businesses/${shop.business.id}?tab=audit` },
    {
      name: 'pa03-transfer',
      path: `/admin/businesses/${shop.business.id}`,
      act: click('Transfer ownership'),
    },
    {
      name: 'pa03-suspend',
      path: `/admin/businesses/${shop.business.id}`,
      act: click('Suspend'),
    },
    { name: 'pa04-list', path: '/admin/users' },
    { name: 'pa04-filtered', path: '/admin/users?role=super_admin' },
    { name: 'pa05-detail', path: `/admin/users/${shopOwner}` },
    { name: 'pa05-ban', path: `/admin/users/${shopOwner}`, act: click(/^Ban$/) },
    { name: 'pa05-role', path: `/admin/users/${shopOwner}`, act: click('Make super admin') },
    {
      name: 'pa07-actions',
      path: `/admin/businesses/${shop.business.id}?tab=billing`,
      act: openRow,
    },
    {
      name: 'pa07-comp',
      path: `/admin/businesses/${shop.business.id}?tab=billing`,
      act: async (p) => {
        await openRow(p);
        await click(/Complimentary plan/)(p);
      },
    },
    {
      name: 'pa07-cancel',
      path: `/admin/businesses/${shop.business.id}?tab=billing`,
      act: async (p) => {
        await openRow(p);
        await click(/Cancel plan/)(p);
      },
    },
    {
      name: 'pa07-extend-trial',
      path: `/admin/businesses/${shop.business.id}?tab=billing`,
      act: async (p) => {
        await openRow(p);
        await click(/Extend trial/)(p);
      },
    },
    { name: 'pa08-plans', path: '/admin/plans' },
    {
      name: 'pa09-editor-frozen',
      path: '/admin/plans',
      act: async (p) => {
        await p.getByRole('link', { name: 'Pro', exact: true }).first().click();
        await p.waitForLoadState('networkidle');
      },
    },
    {
      name: 'pa09-version',
      path: '/admin/plans',
      act: async (p) => {
        await p.getByRole('link', { name: 'Pro', exact: true }).first().click();
        await p.waitForLoadState('networkidle');
        await click('Create new version')(p);
      },
    },
    { name: 'pa09-new', path: '/admin/plans/new' },
    { name: 'pa13-webhooks', path: '/admin/webhooks' },
    { name: 'pa13-needs-attention', path: '/admin/webhooks?status=needs_attention' },
    { name: 'pa14-detail', path: '/admin/webhooks', act: openRow },
    { name: 'pa15-audit', path: '/admin/audit' },
    {
      name: 'pa15-expanded',
      path: '/admin/audit',
      act: async (p) => {
        await p.getByRole('button', { name: 'Show what changed' }).first().click();
      },
    },
    { name: 'pa18-maintenance', path: '/admin/settings' },
    {
      name: 'pa18-confirm',
      path: '/admin/settings',
      act: async (p) => {
        await p.getByRole('switch', { name: 'Maintenance mode' }).click();
        await p
          .getByLabel('Message')
          .fill('Upgrading the database. Orders already placed are safe.');
        await p.getByRole('button', { name: 'Save' }).click();
        await p.getByRole('dialog').waitFor();
      },
    },
    {
      name: 'pa18-step-up',
      path: '/admin/settings',
      act: async (p) => {
        // A stale step-up so the prompt opens.
        await db((c) => c.query('delete from platform_step_ups'));
        await p.getByRole('switch', { name: 'Maintenance mode' }).click();
        await p.getByRole('button', { name: 'Save' }).click();
        await p.getByRole('dialog').getByRole('button', { name: 'Turn on' }).click();
        await p.getByRole('dialog', { name: 'Confirm it’s you' }).waitFor();
      },
    },
  ]);
});

test('pa19 support session and pa20 maintenance', async ({ page, browser }) => {
  const target = await owner('pa-b-target', 'Juhu Cafe');
  await db((c) =>
    c.query('update users set name = $2 where email = $1', [target.email, 'Rohan Shah']),
  );
  const targetId = await idOf(target.email);
  await signInAdmin(page, admin);

  await shoot(page, [
    {
      name: 'pa19-start',
      path: `/admin/users/${targetId}`,
      act: async (p) => {
        await p.getByRole('button', { name: 'Impersonate' }).click();
        await p.getByRole('dialog').waitFor();
        await p.getByLabel('Reason').fill('Owner reports the POS menu is blank');
      },
    },
  ]);

  // A read-only support session, then the same one past its time.
  const start = await page.request.post(`/api/v1/admin/users/${targetId}/impersonate`, {
    data: { reason: 'Owner reports the POS menu is blank', mode: 'read', durationMinutes: 30 },
  });
  if (!start.ok()) throw new Error(`impersonate ${start.status()}`);
  try {
    await shoot(page, [
      { name: 'pa19-banner', path: '/dashboard', widths: WITH_PHONE },
      { name: 'pa19-banner-business', path: target.business.base, widths: WITH_PHONE },
    ]);
    await db((c) =>
      c.query(
        "update impersonation_sessions set expires_at = now() - interval '1 minute' where target_user_id = $1 and ended_at is null",
        [targetId],
      ),
    );
    await shoot(page, [{ name: 'pa19-expired', path: '/dashboard', widths: WITH_PHONE }]);
  } finally {
    await page.request.post('/api/v1/admin/impersonate/stop');
  }

  // pa20: maintenance on, the admin's banner and everyone else's page.
  await page.context().clearCookies();
  await signInAdmin(page, admin);
  await db((c) =>
    c.query(
      `insert into platform_settings (key, value, "updatedAt") values
         ('platform.maintenance_mode', 'true', now()),
         ('platform.maintenance_message', 'Upgrading the database. Orders already placed are safe.', now()),
         ('platform.maintenance_until', $1, now())
       on conflict (key) do update set value = excluded.value, "updatedAt" = now()`,
      [new Date(Date.now() + 90 * 60_000).toISOString()],
    ),
  );
  await page.waitForTimeout(6_500);
  try {
    await shoot(page, [{ name: 'pa20-banner', path: '/admin' }]);
    const visitor = await newSignedIn(browser, target.email);
    await shoot(visitor, [{ name: 'pa20-page', path: '/maintenance', widths: WITH_PHONE }]);
    await visitor.context().close();
  } finally {
    await maintenanceOff();
    await db((c) =>
      c.query(
        "update platform_settings set value = '' where key in ('platform.maintenance_message', 'platform.maintenance_until')",
      ),
    );
  }
});

test('2FA required before the console opens', async ({ page }) => {
  const plain = await owner('pa-b-no2fa', 'Powai Corner');
  noTwoFactor = plain;
  await db((c) => c.query("update users set role = 'super_admin' where email = $1", [plain.email]));
  await signIn(page, plain.email);
  await passConsent(page);
  await shoot(page, [{ name: 'pa00-2fa-required', path: '/admin' }]);
});

async function newSignedIn(browser: Browser, email: string): Promise<Page> {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const p = await context.newPage();
  await signIn(p, email);
  await passConsent(p).catch(() => {});
  return p;
}
