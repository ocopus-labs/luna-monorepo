import pg from 'pg';
import { test, type Page } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { expectNoA11yViolations, grantFeatures, settle } from '../e2e/support';
import {
  expect,
  goldenOwner,
  openPage,
  seedCatalog,
  signInAs,
  watchConsole,
} from './golden-fixtures';

// RX-70 estimates (web), in the browser over the real API on pos_test.
//
// 1. A GST shop (pos_test only: tax turned on in the row) with a linen
//    shirt at ₹1,000. Orders › Estimates starts empty.
// 2. New estimate: a walk-in's name, two shirts from the catalog and a
//    typed "Fitting" line; the totals come from the server as you type.
//    Save → the estimate's page: EST…/000001, Draft, the lines and totals.
// 3. Share link: a public link and the WhatsApp text; the estimate is Sent.
// 4. The list shows it with the funnel.
// 5. The shirt's price goes up (API). Convert: the dialog shows the line
//    "Price up" and the typed line left off, both totals; confirm → the
//    order page, which links back to the estimate.
// 6. The public link opens without a login: the shop, the lines, the
//    totals, "not a tax invoice"; a wrong token is a 404.
//
// Screenshots (light + dark, 1280 + 800, the public page also at 390):
// RX70_SHOTS_DIR.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.RX70_SHOTS_DIR ?? '';
const run = Date.now().toString(36);
let host: Owner;
let shirtId = '';
let estimateUrl = '';
let shareUrl = '';

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('estimates e2e: pos_test only');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Light + dark at 1280 and 800 (and any extra widths), full page. */
async function shoot(page: Page, name: string, widths: number[] = [1280, 800]): Promise<void> {
  if (!SHOTS) return;
  const original = page.viewportSize();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(
      (dark) => document.documentElement.classList.toggle('dark', dark),
      scheme === 'dark',
    );
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await settle(page);
      await page.waitForTimeout(300);
      const label = width === 800 ? 'tablet' : width === 390 ? 'phone' : String(width);
      await page.screenshot({ path: `${SHOTS}/${name}-${label}-${scheme}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  if (original) await page.setViewportSize(original);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner(`est-${run}`, 'retail', `Kapda House ${run}`);
  await grantFeatures(host.business.id, ['menu', 'estimates']);
  const ids = await seedCatalog(host, { name: 'Shirts', requiresKitchen: false }, [
    { name: 'Linen shirt', price: 1000, taxCode: '6205', customTaxRate: 5 },
  ]);
  shirtId = ids['Linen shirt']!;
  // GST on, prices before tax (pos_test only).
  await db((c) =>
    c.query(
      `update businesses set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{tax}',
         '{"enabled": true, "regime": "gst_india", "regionCode": "27", "defaultTaxRate": 5,
           "invoicePrefix": "INV", "financialYearStart": 4}'::jsonb)
        where id = $1`,
      [host.business.id],
    ),
  );
});

let page: Page;
let problems: string[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  page = await browser.newPage();
  problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);
});

test.afterAll(async () => {
  await page?.close();
});

test('estimates: the list starts empty with a way to make one', async () => {
  test.setTimeout(300_000);
  await openPage(page, host, '/orders/estimates');
  await expect(page.getByRole('tab', { name: 'Estimates' }).or(page.getByRole('link', { name: 'Estimates' })).first()).toBeVisible();
  await expect(page.getByText('No estimates yet')).toBeVisible();
  await expectNoA11yViolations(page);
});

test('estimates: the editor prices lines on the server as they are typed', async () => {
  test.setTimeout(300_000);
  await page.locator('[data-new-estimate]').click();
  const editor = page.locator('[data-estimate-editor]');
  await expect(editor).toBeVisible();
  await editor.getByLabel('Name (optional)').fill('Ravi Kumar');
  const pick = editor.getByRole('combobox', { name: 'Add from the catalog' });
  await pick.click();
  await pick.pressSequentially('Linen');
  // The catalog is searched on the server; the list opens on the answer.
  const shirtOption = page.getByRole('option', { name: /^Linen shirt/ });
  if (!(await shirtOption.isVisible().catch(() => false))) await pick.press('ArrowDown');
  await shirtOption.click();
  const shirt = editor.locator('[data-estimate-line="catalog"]');
  await expect(shirt).toContainText('Linen shirt');
  await shirt.getByRole('button', { name: 'One more Linen shirt' }).click();
  await editor.locator('[data-add-manual]').click();
  const typed = editor.locator('[data-estimate-line="manual"]');
  await typed.getByRole('textbox', { name: 'Description' }).fill('Fitting');
  await typed.getByRole('textbox', { name: /^Price/ }).fill('500');
  // 2 × 1,000 at 5 % + 500 at 0 % (the typed line's default) = 2,600.
  await expect(editor.locator('[data-estimate-totals]')).toContainText('2,600');
  await expectNoA11yViolations(page);
  await shoot(page, '2-editor');
  await editor.locator('[data-save-estimate]').click();
  await expect(page.locator('[data-estimate-detail]')).toBeVisible();
  estimateUrl = new URL(page.url()).pathname;
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/EST\d{4}\/000001/);
  await expect(page.getByText('Draft').first()).toBeVisible();
  await expect(page.locator('[data-estimate-totals]')).toContainText('2,600');
  await expectNoA11yViolations(page);
  await shoot(page, '3-detail');
});

test('estimates: sharing makes a public link and marks it sent', async () => {
  test.setTimeout(300_000);
  // Share lives in the overflow menu (Convert is the owner's primary action).
  await page.getByRole('button', { name: /^Actions for EST/ }).click();
  await page.getByRole('menuitem', { name: 'Share link' }).click();
  const dialog = page.locator('[data-estimate-share]');
  await expect(dialog).toBeVisible();
  shareUrl = await dialog.locator('[data-share-url]').inputValue();
  expect(shareUrl).toMatch(/\/(e|estimate)\/[A-Za-z0-9_-]{43}$/);
  await expect(dialog.locator('[data-share-text]')).toContainText('valid until');
  await expect(dialog.locator('[data-share-whatsapp]')).toHaveAttribute('href', /^https:\/\/wa\.me\/\?text=/);
  await shoot(page, '4-share');
  await page.keyboard.press('Escape');
  await expect(page.getByText('Sent').first()).toBeVisible();
});

test('estimates: the list shows it with the funnel', async () => {
  test.setTimeout(300_000);
  await openPage(page, host, '/orders/estimates');
  const row = page.getByRole('row').filter({ hasText: /EST\d{4}\/000001/ });
  await expect(row).toContainText('Ravi Kumar');
  await expect(row).toContainText('Sent');
  await expectNoA11yViolations(page);
  await shoot(page, '1-list');
});

test('estimates: convert shows each line then and now, then opens the order', async () => {
  test.setTimeout(300_000);
  await host.call('PATCH', `/api/v1/business/${host.business.id}/menu/items/${shirtId}`, {
    price: 1100,
  });
  await page.goto(estimateUrl);
  await page.locator('[data-convert]').click();
  const dialog = page.locator('[data-estimate-convert]');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-convert-line="up"]')).toContainText('Price up');
  await expect(dialog.locator('[data-convert-line="manual"]')).toBeVisible();
  // 2 × 1,100 + 5 % = 2,310.
  await expect(dialog.locator('[data-order-total]')).toContainText('2,310');
  await expect(dialog.locator('[data-confirm-convert]')).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await expectNoA11yViolations(page);
  await shoot(page, '5-convert');
  await dialog.locator('[data-confirm-convert]').click();
  await expect(page.locator('[data-order-estimate]')).toContainText(/EST\d{4}\/000001/);
  const rows = await db((c) =>
    c.query(
      `select status, converted_order_id from estimates where business_id = $1`,
      [host.business.id],
    ),
  );
  expect(rows.rows[0].status).toBe('converted');
  expect(rows.rows[0].converted_order_id).toBeTruthy();
});

test('estimates: the public link opens without a login', async ({ browser }) => {
  test.setTimeout(300_000);
  const guest = await browser.newContext({ locale: 'en-IN', reducedMotion: 'reduce' });
  const gp = await guest.newPage();
  await gp.setViewportSize({ width: 1280, height: 900 });
  const path = new URL(shareUrl).pathname.replace(/^\/e\//, '/estimate/');
  await gp.goto(path);
  await expect(gp.getByText(`Kapda House ${run}`).first()).toBeVisible();
  await expect(gp.getByTestId('estimate-lines')).toContainText('Linen shirt');
  await expect(gp.getByText('not a tax invoice', { exact: false })).toBeVisible();
  await expectNoA11yViolations(gp);
  await shoot(gp, '6-public', [1280, 800, 390]);
  const missing = await gp.goto(`/estimate/${'x'.repeat(43)}`);
  expect(missing?.status()).toBe(404);
  await guest.close();
  expect(problems).toEqual([]);
});
