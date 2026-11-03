import { expect, test } from '@playwright/test';
import { db, demote, platformActions, signInAdmin, superAdmin, type Admin } from './admin-fixtures';
import { clearRevenueSeed, seedRevenue } from './revenue-fixtures';

/**
 * Platform admin phase C (platform-admin brief §17 C): pa10 reads the
 * seeded ledger, pa12's two pollers hit the API every 10 s uncached and
 * stop while the tab is hidden, pa16 creates and deletes an announcement
 * with audit rows. Seeded rows are removed afterwards.
 */

let admin: Admin;

test.beforeAll(async () => {
  admin = await superAdmin('admin-c', 'Meera Iyer');
  await clearRevenueSeed();
  await seedRevenue();
});

test.afterAll(async () => {
  await clearRevenueSeed();
  if (admin) await demote(admin.email);
});

test('revenue: MRR, movement and this month’s churned business from the ledger', async ({
  page,
}) => {
  await signInAdmin(page, admin);
  await page.goto('/admin/revenue');
  await expect(page.getByRole('heading', { name: 'Revenue', level: 1 })).toBeVisible();
  // The seed is October 2026's ledger: look at that month whatever today is.
  await page.getByRole('button', { name: 'Month' }).click();
  await page.getByRole('option', { name: /^October 2026/ }).click();
  await expect(page.getByText('Karim’s Jama Masjid')).toBeVisible();
  await expect(page.getByText('Toit Brewpub')).toBeVisible(); // a reconcile finding
  // UI-4g: the month's movement is a waterfall from the 1st to the month's end.
  await expect(
    page.getByRole('region', { name: /How MRR moved in October 2026/ }),
  ).toBeVisible();
});

test('monitoring: two uncached pollers every 10 s, none while hidden', async ({ page }) => {
  await signInAdmin(page, admin);
  const hits: { url: string; at: number }[] = [];
  page.on('request', (r) => {
    if (/\/api\/v1\/admin\/(live-stats|health)$/.test(new URL(r.url()).pathname)) {
      hits.push({ url: new URL(r.url()).pathname, at: Date.now() });
    }
  });
  const responses: string[] = [];
  page.on('response', (r) => {
    if (/\/admin\/(live-stats|health)$/.test(new URL(r.url()).pathname)) {
      responses.push(r.headers()['cache-control'] ?? '');
    }
  });
  await page.goto('/admin/monitoring');
  await page.waitForTimeout(21_500);
  const live = hits.filter((h) => h.url.endsWith('live-stats')).length;
  const health = hits.filter((h) => h.url.endsWith('health')).length;
  expect(live).toBeGreaterThanOrEqual(3);
  expect(health).toBeGreaterThanOrEqual(3);
  expect(responses.every((c) => c.includes('no-store'))).toBe(true);

  // Hide the tab: no more requests.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByText('Paused while the tab is hidden')).toBeVisible();
  const before = hits.length;
  await page.waitForTimeout(12_000);
  expect(hits.length).toBe(before);
});

test('announcements: create and delete, each audited', async ({ page }) => {
  const since = new Date();
  await signInAdmin(page, admin);
  await page.goto('/admin/announcements');
  // A seeded notice with no end date (the 19 Oct one has ended by now).
  await expect(page.getByText('Online ordering now supports table QR codes')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'New announcement' }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Title').fill('E2E phase C notice');
  await sheet.getByLabel('Message').fill('Testing the console.');
  await sheet.getByRole('button', { name: 'Publish' }).click();
  const rows = page.getByRole('table').getByText('E2E phase C notice');
  await expect(rows).toHaveCount(1);

  await page.getByRole('button', { name: 'Actions for E2E phase C notice' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(rows).toHaveCount(0);

  const actions = (await platformActions(since, {})).map((a) => a.action);
  expect(actions).toEqual(
    expect.arrayContaining(['admin.announcement.create', 'admin.announcement.delete']),
  );
  const left = await db(
    async (c) =>
      (await c.query(`select count(*)::int n from announcements where title = 'E2E phase C notice'`))
        .rows[0].n as number,
  );
  expect(left).toBe(0);
});
