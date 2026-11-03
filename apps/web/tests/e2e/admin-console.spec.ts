import { expect, test } from '@playwright/test';
import { owner } from './catalog-fixtures';
import { signIn, passConsent } from './support';
import {
  demote,
  liveRowOf,
  maintenanceOff,
  platformActions,
  signInAdmin,
  stepUp,
  superAdmin,
  type Admin,
} from './admin-fixtures';

/**
 * Platform admin phase B (platform-admin brief §17.2): read-only support
 * sessions refuse writes and stop back into the console; maintenance lets
 * the admin through and sends everyone else to /maintenance; admin billing
 * goes through the (fake) gateway; exports are complete beyond 100 rows.
 * The API runs with BILLING_GATEWAY=fake under NODE_ENV=development.
 */

let admin: Admin;

test.beforeAll(async () => {
  admin = await superAdmin('admin-b', 'Meera Iyer');
});

test.afterAll(async () => {
  await maintenanceOff();
  if (admin) await demote(admin.email);
});

test('read-only support session: banner, writes refused, stop returns to the console', async ({
  page,
}) => {
  const target = await owner('admin-b-target', 'Juhu Cafe');
  const since = new Date();
  await signInAdmin(page, admin);

  await page.goto(`/admin/users?q=${encodeURIComponent(target.email)}`);
  await page.waitForLoadState('networkidle');
  await page.locator('[data-row-primary]').first().click();
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Impersonate' }).click();
  const dialog = page.getByRole('dialog', { name: 'Start a support session' });
  await dialog.getByLabel('Reason').fill('POS shows a blank menu');
  await dialog.getByRole('button', { name: 'Start session' }).click();

  await page.waitForURL((url) => url.pathname === '/dashboard');
  const banner = page.getByRole('region', { name: 'Support session' });
  await expect(banner).toContainText('Read only');
  await expect(banner).toContainText('Meera Iyer');

  const write = await page.request.post(`/api/v1/business/${target.business.id}/menu/categories`, {
    data: { name: 'Should not save' },
  });
  expect(write.status()).toBe(403);
  expect((await write.json()).code).toBe('IMPERSONATION_READ_ONLY');
  const blocked = await page.request.get(
    `/api/v1/business/${target.business.id}/payment-credentials`,
  );
  expect((await blocked.json()).code).toBe('IMPERSONATION_BLOCKED');

  await banner.getByRole('button', { name: 'Stop' }).click();
  await page.waitForURL((url) => url.pathname.startsWith('/admin/users/'));
  await expect(page.getByRole('region', { name: 'Support session' })).toHaveCount(0);

  const actions = (await platformActions(since, {})).map((a) => a.action);
  expect(actions).toEqual(
    expect.arrayContaining(['admin.impersonation.start', 'admin.impersonation.stop']),
  );

  // The target sees it on their Security page. Leave the console first: with
  // the cookies gone, its live reads (rightly) send the tab to /login on
  // their own, and that redirect would race the sign-in below.
  await page.goto('about:blank');
  await page.context().clearCookies();
  await signIn(page, target.email);
  await passConsent(page);
  await page.goto('/dashboard/security');
  await expect(page.getByTestId('support-access')).toContainText('POS shows a blank menu');
});

test('maintenance: the admin keeps working, everyone else sees /maintenance', async ({
  page,
  browser,
}) => {
  const visitor = await owner('admin-b-visitor', 'Colaba Kitchen');
  await signInAdmin(page, admin);
  await page.goto('/admin/settings');
  await page.waitForLoadState('networkidle');
  await page.getByRole('switch', { name: 'Maintenance mode' }).click();
  await page.getByLabel('Message').fill('Upgrading the database. Orders are safe.');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Turn on' }).click();
  await stepUp(page, admin.secret);
  await expect(page.getByTestId('maintenance-banner')).toBeVisible();

  try {
    // The admin passes by role on product routes too.
    await page.goto(admin.business.base);
    await expect(page).not.toHaveURL(/\/maintenance/);

    const other = await browser.newContext();
    const visitorPage = await other.newPage();
    await page.waitForTimeout(6_000); // the shared cache window
    await signIn(visitorPage, visitor.email);
    await visitorPage.goto(visitor.business.base);
    await visitorPage.waitForURL((url) => url.pathname === '/maintenance');
    await expect(visitorPage.getByText('Upgrading the database. Orders are safe.')).toBeVisible();
    await other.close();
  } finally {
    await page.goto('/admin');
    await page.waitForLoadState('networkidle');
    await page.getByTestId('maintenance-banner').getByRole('button', { name: 'Turn off' }).click();
    await expect(page.getByTestId('maintenance-banner')).toHaveCount(0);
  }
});

test('admin comp goes through the billing service', async ({ page }) => {
  const shop = await owner('admin-b-billing', 'Worli Brew Bar');
  const since = new Date();
  await signInAdmin(page, admin);
  await page.goto(`/admin/businesses/${shop.business.id}?tab=billing`);
  await page.waitForLoadState('networkidle');
  await page.locator('[data-row-primary]').first().click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('button', { name: /Complimentary plan/ }).click();
  const comp = page.getByRole('dialog', { name: 'Give a complimentary plan' });
  await expect(comp).toBeVisible();
  await comp.getByLabel('Plan').click();
  await page.getByRole('option', { name: /^Pro/ }).first().click();
  await comp.getByLabel('Reason').fill('Launch partner');
  await comp.getByRole('button', { name: 'Set complimentary plan' }).click();
  await expect(comp).toBeHidden();
  await expect.poll(async () => (await liveRowOf(shop.business.id))?.source).toBe('admin');

  const actions = await platformActions(since, { restaurantId: shop.business.id });
  expect(actions).toContainEqual({ action: 'admin.billing.comp', reason: 'Launch partner' });
});

test('exports stream every row, not the first 100', async ({ page }) => {
  await signInAdmin(page, admin);
  const res = await page.request.get('/api/v1/admin/users/export');
  expect(res.status()).toBe(200);
  const lines = (await res.text()).trim().split('\n');
  const users = Number(
    (await page.request.get('/api/v1/admin/users?limit=1').then((r) => r.json())).total,
  );
  expect(lines.length - 1).toBe(Math.min(users, 50_000));
  expect(users).toBeGreaterThan(100);
});
