import { mkdirSync } from 'node:fs';
import { test, type Page } from '@playwright/test';
import pg from 'pg';
import type { Owner } from '../e2e/catalog-fixtures';
import { grantFeatures } from '../e2e/support';
import { expect, goldenOwner, seedCatalog, signInAs, watchConsole } from './golden-fixtures';

// RX-38 golden-hq (web): an owner whose business is on Enterprise creates a
// brand in the wizard, brings the business in as its outlet and finishes;
// a sale and opening stock land at the outlet; HQ Today, Compare and Stock
// then show exactly the outlet's own figures (its analytics summary and its
// inventory stock value). HQ never sees an outlet's data from before it
// joined, so the sale is made after the outlet is in.
//
// Screenshots at 390/800/1280 go to RX38_SHOTS (default tmp-inv/rx38).

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.RX38_SHOTS ?? '';
const WIDTHS = [390, 800, 1280] as const;

let host: Owner;
let items: Record<string, string>;

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('golden-hq writes only to pos_test');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** Test-only: Enterprise for the business (founding a brand and HQ coverage). */
async function onEnterprise(businessId: string): Promise<void> {
  await db((c) =>
    c.query(
      `insert into business_feature_grants (id, business_id, slug, source, expires_at, created_by, updated_at)
       values (gen_random_uuid(), $1, 'tier:ENTERPRISE', 'comp', now() + interval '30 days', 'test:golden-hq', now())
       on conflict do nothing`,
      [businessId],
    ),
  );
}

const todayIst = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const key = () => `golden-hq-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const inr = (n: number | string) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(n));
const text = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();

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
  host = await goldenOwner('golden-hq', 'retail', 'QA Golden Kurta Pune');
  await grantFeatures(host.business.id, ['menu', 'pos', 'orders', 'inventory', 'analytics']);
  await onEnterprise(host.business.id);
  items = await seedCatalog(host, { name: 'Kurtas' }, [{ name: 'Cotton kurta', price: 1200 }]);
});

test('hq: create a brand, add the outlet, HQ figures equal the outlet’s own', async ({ page }) => {
  test.setTimeout(240_000);
  const problems = watchConsole(page);
  const biz = `/api/v1/business/${host.business.id}`;
  const brandName = `QA Golden Brand ${Date.now().toString(36)}`;

  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);

  // 1. The wizard: name the brand (a server-side draft).
  await page.goto('/franchise/new');
  await page.getByLabel('Brand name').fill(brandName);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/franchise\/new\?brand=/);

  // 2. Bring the owner's business in as a company outlet.
  await page.getByRole('button', { name: `Add ${host.business.name}` }).click();
  await expect(page.getByTestId('wizard-outlets')).toContainText(host.business.name);
  await expect(page.getByTestId('wizard-outlets')).toContainText('On Enterprise');
  await shots(page, 'wizard-outlets');

  // 3. Finish → HQ Today.
  await page.getByRole('button', { name: 'Finish and open HQ' }).click();
  await expect(page).toHaveURL(/\/franchise\/[^/?]+$/, { timeout: 15_000 });
  const hqBase = new URL(page.url()).pathname;

  // 4. A sale and opening stock at the outlet, after it joined.
  const order = await host.call<{ order: { id: string } }>('POST', `${biz}/orders`, {
    orderType: 'takeaway',
    items: [
      { menuItemId: items['Cotton kurta'], name: 'Cotton kurta', quantity: 2, basePrice: 1200 },
    ],
    idempotencyKey: key(),
  });
  const placed = await host.call<{ order?: { pricing: { total: number } } }>(
    'GET',
    `${biz}/orders/${order.order.id}`,
  );
  const total = placed.order?.pricing.total ?? 0;
  expect(total).toBeGreaterThan(0);
  await host.call('POST', `${biz}/payments`, {
    orderId: order.order.id,
    amount: total,
    method: 'cash',
    cashReceived: total,
    idempotencyKey: key(),
  });
  await host.call('POST', `${biz}/inventory`, {
    name: 'Cotton fabric',
    sku: `FAB-${Date.now().toString(36)}`,
    category: 'raw_materials',
    displayUnit: 'piece',
    unitCost: 150,
    parLevel: 1,
    openingStock: { qty: 12, unit: 'piece' },
  });

  // The outlet's own figures, read the way its own dashboard does.
  const day = todayIst();
  const own = await host.call<{ summary: { netSales: number; bills: number } }>(
    'GET',
    `${biz}/analytics/sales?from=${day}&to=${day}`,
  );
  expect(own.summary.bills).toBe(1);
  const stats = await host.call<{ stats: { stockValue?: string } }>(
    'GET',
    `${biz}/inventory/stats`,
  );
  expect(Number(stats.stats.stockValue)).toBeGreaterThan(0);

  // 5. HQ Today: the outlet's row equals its own net sales.
  await page.goto(hqBase);
  const today = page.getByTestId('hq-today');
  await expect(today).toBeVisible({ timeout: 15_000 });
  const row = today.locator('tr', { hasText: host.business.name });
  await expect(row.locator('[data-net-sales]')).toHaveText(inr(own.summary.netSales));
  expect(text(await today.textContent())).toContain(inr(own.summary.netSales));
  await expect(page.getByTestId('hq-coverage')).toContainText('1 on Enterprise');
  await shots(page, 'today');

  // 6. Compare (today): the same figure.
  await page.goto(`${hqBase}/compare?period=today`);
  const cmp = page.getByTestId('hq-compare');
  await expect(cmp).toBeVisible({ timeout: 15_000 });
  await expect(
    cmp.locator('tr', { hasText: host.business.name }).locator('[data-net-sales]'),
  ).toHaveText(inr(own.summary.netSales));
  await shots(page, 'compare');

  // 7. Stock by SKU: the outlet's stock value equals its own inventory value.
  await page.goto(`${hqBase}/stock?by=sku`);
  const stock = page.getByTestId('hq-stock');
  await expect(stock).toBeVisible({ timeout: 15_000 });
  await expect(
    stock.locator('tr', { hasText: host.business.name }).locator('[data-stock-value]'),
  ).toHaveText(inr(stats.stats.stockValue ?? 0));
  await expect(stock).toContainText('Cotton fabric');
  await shots(page, 'stock');

  // 8. The brand list and the switcher's Brands group.
  await page.goto('/franchise');
  await expect(page.getByTestId('brand-list')).toContainText(brandName);
  await shots(page, 'brand-list');
  await page.goto(`${host.business.base}/dashboard`);
  await page
    .getByRole('button', { name: /QA Golden Kurta Pune/ })
    .first()
    .click();
  await expect(page.getByRole('menuitem', { name: new RegExp(brandName) })).toBeVisible();

  expect(problems).toEqual([]);
});
