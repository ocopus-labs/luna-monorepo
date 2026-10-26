import { mkdirSync } from 'node:fs';
import { test, type Page, type Response } from '@playwright/test';
import pg from 'pg';
import type { Owner } from '../e2e/catalog-fixtures';
import { expectNoA11yViolations, grantFeatures } from '../e2e/support';
import {
  expect,
  goldenOwner,
  openPage,
  rupees,
  seedCatalog,
  serverOrder,
  signInAs,
  watchConsole,
} from './golden-fixtures';

// RX-22 golden-retail (web): a scheme from set-up to the report, in the
// browser over the real API. The owner adds a buy-1-get-1 on one style in
// Settings › Promotions (the item picked from the catalog with the
// Combobox), rings up one at the till and sees "Add 1 more to get 1 free",
// adds the second (the hint goes, the line shows the scheme, the bill pays
// for one), takes cash, and the Offers report shows the use: one bill, two
// units, ₹999 off. The money path (shares, GST on the post-scheme value,
// returns) is frozen in apps/api/test/golden-retail.e2e-spec.ts step 16.

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.RX22_SHOTS ?? '';
const WIDTHS = [390, 800, 1280] as const;
const run = Date.now().toString(36);
const SCHEME = 'Tee buy 1 get 1';

let host: Owner;

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('golden promotions writes only to pos_test');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function shots(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner(`promo-${run}`, 'retail', `QA Golden Offers ${run}`);
  const biz = `/api/v1/business/${host.business.id}`;
  // Test-only: Growth for this business (comp grant), Promotions switched on.
  await db(async (c) => {
    await c.query(
      `insert into business_feature_grants (id, business_id, slug, source, expires_at, created_by, updated_at)
       values (gen_random_uuid(), $1, 'tier:GROWTH', 'comp', now() + interval '30 days', 'test:golden-promotions', now())
       on conflict do nothing`,
      [host.business.id],
    );
  });
  await grantFeatures(host.business.id, ['menu', 'promotions']);
  // GST on, prices include GST (TAX-2), Maharashtra.
  await host.call('PUT', `${biz}/tax/settings`, {
    enabled: true,
    regime: 'gst_india',
    regionCode: '27',
    defaultTaxRate: 5,
    invoicePrefix: 'OF',
    pricesIncludeTax: true,
  });
  await seedCatalog(host, { name: 'Tees' }, [
    { name: 'Crew tee', price: 999, taxCode: '6109', customTaxRate: 5 },
    { name: 'Polo tee', price: 1299, taxCode: '6109', customTaxRate: 5 },
  ]);
  await host.call('POST', `${biz}/cash-drawer/open`, { openingAmount: 1000 });
});

test.beforeEach(async ({ page }) => {
  // Receipts print through window.print; headless has no printer.
  await page.addInitScript(() => {
    window.print = () => {};
  });
});

test('promotions: add a buy-1-get-1 on a picked item → the till hints and applies it → the Offers report shows the use', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);

  // 1. Settings › Promotions: nothing yet; add the scheme.
  await openPage(page, host, '/settings/promotions');
  await expect(page.getByText('No promotions yet')).toBeVisible();
  await page.getByRole('button', { name: 'Add promotion' }).first().click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('textbox', { name: /^Name/ }).fill(SCHEME);
  await sheet.getByRole('button', { name: /^Type of offer/ }).click();
  await page.getByRole('option', { name: 'Buy X, get Y' }).click();
  // Buy 1, get 1 free are the defaults. It applies to one chosen item.
  await sheet.getByRole('radio', { name: 'Items' }).click();
  const picker = sheet.locator('[data-target-picker]');
  const search = picker.getByRole('combobox');
  await search.click();
  await search.pressSequentially('Crew');
  // The catalog is searched on the server; the list opens on the answer.
  const crew = page.getByRole('option', { name: /^Crew tee/ });
  if (!(await crew.isVisible().catch(() => false))) await search.press('ArrowDown');
  await crew.click();
  await expect(picker.locator('[data-target-pick]')).toHaveText([/Crew tee/]);
  await expectNoA11yViolations(page);
  await shots(page, 'promo-editor');
  const created = page.waitForResponse(
    (r: Response) =>
      r.request().method() === 'POST' && /\/promotions$/.test(new URL(r.url()).pathname),
  );
  await sheet.getByRole('button', { name: 'Add promotion' }).click();
  const res = await created;
  expect(res.ok()).toBe(true);
  const { promotion } = (await res.json()) as {
    promotion: { id: string; kind: string; target?: { menuItemIds?: string[] } };
  };
  expect(promotion.kind).toBe('buy_x_get_y');
  expect(promotion.target?.menuItemIds).toHaveLength(1);
  const row = page.locator('[data-promotion-row]', { hasText: SCHEME });
  await expect(row).toBeVisible();
  // The list names the pick (the server's label for it).
  await expect(row).toContainText('Crew tee');
  await shots(page, 'promo-list');

  // 2. The till: one tee, the hint asks for one more.
  await openPage(page, host, '/pos');
  const ticket = page.getByRole('complementary', { name: 'Order' });
  const tile = (name: string) =>
    page.locator('[data-tile-button]').filter({ hasText: name }).filter({ visible: true }).first();
  await tile('Crew tee').click();
  await expect(ticket.getByRole('button', { name: /Crew tee/ })).toHaveCount(1);
  const hint = ticket.locator('[data-promotion-hint]');
  await expect(hint).toContainText('Add 1 more to get 1 free', { timeout: 15_000 });
  await expect(hint).toContainText(SCHEME);
  // A tee the scheme doesn't cover changes nothing.
  await tile('Polo tee').click();
  await expect(hint).toContainText('Add 1 more to get 1 free');
  await shots(page, 'till-hint');

  // 3. The second crew tee completes the set: the hint goes, the scheme shows.
  await tile('Crew tee').click();
  await expect(hint).toHaveCount(0, { timeout: 15_000 });
  await expect(ticket.locator('[data-line-promotion]').first()).toContainText(SCHEME);
  await expect(ticket.locator('[data-bill-promotions]')).toContainText('999');
  const total = ticket.locator('[data-quote-total]');
  // 999 + 999 + 1,299 − 999 (prices include GST).
  await expect.poll(async () => rupees(await total.innerText())).toBe(2298);

  // 4. Pay now, exact cash.
  await ticket.getByRole('button', { name: /^Pay now/ }).click();
  const panel = page.getByRole('region', { name: 'Pay now' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Exact', exact: true }).click();
  const placed = page.waitForResponse(
    (r: Response) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await panel.locator('[data-counter-pay-submit]').click();
  const orderRes = await placed;
  expect(orderRes.ok()).toBe(true);
  const { order } = (await orderRes.json()) as { order: { id: string } };
  await expect(page.getByRole('region', { name: 'Paid' })).toBeVisible();
  const saved = (await serverOrder(host, order.id)) as unknown as {
    paymentStatus: string;
    pricing: { total: number; promotionAmount?: number; promotions?: { id: string }[] };
  };
  expect(saved.paymentStatus).toBe('paid');
  expect(saved.pricing.total).toBe(2298);
  expect(saved.pricing.promotionAmount).toBe(999);
  expect(saved.pricing.promotions?.map((p) => p.id)).toEqual([promotion.id]);

  // 5. The Offers report: one bill, two units, ₹999 off, ₹999 sold.
  await openPage(page, host, '/settings/promotions');
  await page.locator('[data-offers-report-link]').click();
  await expect(page).toHaveURL(/\/settings\/promotions\/report/);
  await page.getByRole('radio', { name: 'Today' }).click();
  const offer = page.locator(`[data-offer-row="${promotion.id}"]`);
  await expect(offer).toBeVisible({ timeout: 15_000 });
  await expect(offer.locator('[data-offer-name]')).toHaveText(SCHEME);
  await expect(offer.locator('[data-offer-bills]')).toHaveText('1');
  await expect(offer).toContainText('2');
  await expect(offer.locator('[data-offer-discount]')).toContainText('999');
  await expectNoA11yViolations(page);
  await shots(page, 'offers-report');

  expect(problems).toEqual([]);
});
