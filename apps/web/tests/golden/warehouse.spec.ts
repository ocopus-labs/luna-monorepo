import { test, type Page } from '@playwright/test';
import pg from 'pg';
import { expectNoA11yViolations, grantFeatures } from '../e2e/support';
import { expect, goldenOwner, signInAs, watchConsole } from './golden-fixtures';
import type { Owner } from '../e2e/catalog-fixtures';

// ML-3 golden (web): the brand owner adds a warehouse from HQ › Outlets.
// The wizard runs the warehouse step set (essentials, features, tax,
// launch: no menu or tables step, no payment methods) and creates it through
// the franchise path. It is then marked in Outlets, listed in HQ Stock and
// offered as a transfer partner to the store; its POS and guest pages are
// refused.
//
// The new warehouse starts on the owner's trial or Free like any new outlet
// (its own plan, VE-5 / ML-4). The test puts it on Enterprise by grant, the
// way the owner would pick a plan, before the stock checks.

test.describe.configure({ mode: 'serial' });

let host: Owner;
const slow = { timeout: 60_000 };

/** One run of the flow: the page and what it has made so far. */
interface Flow {
  page: Page;
  brandName: string;
  whName: string;
  hqBase: string;
  brandId: string;
  whId: string;
}

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('golden-ml3 writes only to pos_test');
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
       values (gen_random_uuid(), $1, 'tier:ENTERPRISE', 'comp', now() + interval '30 days', 'test:golden-ml3', now())
       on conflict do nothing`,
      [businessId],
    ),
  );
}

/** A brand with the owner's store as its outlet; returns HQ's path. */
async function createBrand({ page, brandName }: Flow): Promise<string> {
  await page.goto('/franchise/new');
  await page.getByLabel('Brand name').fill(brandName);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/franchise\/new\?brand=/, slow);
  await page.getByRole('button', { name: `Add ${host.business.name}` }).click();
  await expect(page.getByTestId('wizard-outlets')).toContainText(host.business.name, slow);
  await page.getByRole('button', { name: 'Finish and open HQ' }).click();
  await expect(page).toHaveURL(/\/franchise\/[^/?]+$/, slow);
  return new URL(page.url()).pathname;
}

/** HQ › Outlets: "Add a warehouse" says what it is and that it has its own plan. */
async function openWarehouseWizard({ page, hqBase }: Flow): Promise<string> {
  await page.goto(`${hqBase}/outlets`);
  await expect(page.getByTestId('hq-outlets')).toContainText(host.business.name, slow);
  await page.waitForLoadState('networkidle');
  await page.getByTestId('hq-add-warehouse').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('A warehouse has its own plan');
  await expect(dialog).toContainText('no POS, menu, tables or guest pages');
  await expectNoA11yViolations(page);
  await dialog.getByRole('button', { name: 'Continue to set up' }).click();
  await expect(page).toHaveURL(/\/business\/setup\?franchise=[^&]+&kind=warehouse$/, slow);
  return new URL(page.url()).searchParams.get('franchise')!;
}

/** Essentials with the warehouse step set (no menu or tables step); returns its id. */
async function createWarehouse({ page, brandName, whName }: Flow): Promise<string> {
  await expect(page.getByText(`New warehouse · ${brandName}`).first()).toBeVisible(slow);
  await page.waitForLoadState('networkidle');
  await page.getByLabel(/^Business name/).fill(whName);
  await page.getByRole('radio', { name: /Retail/ }).click();
  const nav = page.getByRole('navigation', { name: 'Setup steps' }).first();
  await expect(nav).toContainText('Tax');
  await expect(nav).not.toContainText('Products');
  await expect(nav).not.toContainText('Tables');
  await page.getByLabel(/^City/).fill('Bhiwandi');
  await page.getByRole('button', { name: /^State/ }).click();
  await page.getByRole('option', { name: 'Maharashtra' }).click();
  await page.getByLabel(/^Pincode/).fill('421302');
  await page.getByRole('button', { name: /Create business/ }).click();
  await page.waitForURL('**/business/setup?resume=*', slow);
  return new URL(page.url()).searchParams.get('resume')!;
}

/** Features, tax only (no payment methods or UPI), a review without the selling checklist, launch. */
async function finishWarehouseSetup({ page, hqBase }: Flow): Promise<void> {
  await expect(page.locator('#step-title')).toHaveText('Choose what you’ll use', slow);
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page.locator('#step-title')).toHaveText('GST registration', slow);
  await expect(page.getByRole('checkbox', { name: 'Cash' })).toHaveCount(0);
  await expect(page.getByRole('switch', { name: /UPI QR/ })).toHaveCount(0);
  await page.getByLabel(/^Place of supply/).click();
  await page.getByRole('option', { name: /Maharashtra/ }).click();
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: /Save and continue/ }).click();
  await expect(page.locator('#step-title')).toHaveText('Review and launch', slow);
  await expect(page.getByText('No opening hours yet')).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Launch business' }).click();
  await expect(page).toHaveURL(new RegExp(`${hqBase}$`), slow);
}

/** Outlets and HQ Stock mark it; the store can move stock with it. */
async function expectHoldsAndMoves({ page, hqBase, whId, whName }: Flow) {
  // Its own plan (ML-4 will cover it automatically); stock and transfers on.
  await onEnterprise(whId);
  await grantFeatures(whId, ['inventory', 'stock-transfers']);
  // The grants above go straight to the database; a business edit drops the
  // API's cached access state, as a real plan change does.
  await host.call('PATCH', `/api/v1/business/${whId}`, { description: 'Central warehouse' });
  await host.call('POST', `/api/v1/business/${whId}/inventory`, {
    name: 'Cotton bale',
    sku: `BALE-${Date.now().toString(36)}`,
    category: 'raw_materials',
    displayUnit: 'piece',
    unitCost: 900,
    parLevel: 1,
    openingStock: { qty: 40, unit: 'piece' },
  });
  await page.goto(`${hqBase}/outlets`);
  const row = page.getByTestId('hq-outlets').locator('tr', { hasText: whName });
  await expect(row).toContainText('Warehouse', slow);
  await page.goto(`${hqBase}/stock?by=sku`);
  const stock = page.getByTestId('hq-stock');
  await expect(stock).toBeVisible(slow);
  await expect(stock).toContainText(whName);
  await expect(stock).toContainText('Cotton bale');
  await expect(page.getByText('What every outlet and warehouse holds now')).toBeVisible();
  const partners = await host.call<{ partners: { id: string; kind: string }[] }>(
    'GET',
    `/api/v1/business/${host.business.id}/inventory/transfers/partners`,
  );
  expect(partners.partners).toContainEqual(
    expect.objectContaining({ id: whId, kind: 'warehouse' }),
  );
}

/** It never sells: the POS write and its guest pages are refused. */
async function expectNeverSells({ page, whId }: Flow, slug: string) {
  await expect(
    host.call('POST', `/api/v1/business/${whId}/orders`, {
      orderType: 'takeaway',
      items: [],
      idempotencyKey: `ml3-${Date.now()}`,
    }),
  ).rejects.toThrow(/409 .*WAREHOUSE_NO_SALES/);
  const guest = await page.request.get(`/api/v1/order-online/${slug}/menu`);
  expect(guest.status()).toBe(404);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner('golden-ml3', 'retail', 'QA Golden ML3 Andheri');
  await grantFeatures(host.business.id, ['menu', 'pos', 'orders', 'inventory', 'stock-transfers']);
  await onEnterprise(host.business.id);
});

test('ml-3: HQ adds a warehouse; it holds stock, takes transfers and never sells', async ({
  page,
}) => {
  // A cold dev server compiles every route on first visit.
  test.setTimeout(420_000);
  const problems = watchConsole(page);
  const run = Date.now().toString(36);
  const flow: Flow = {
    page,
    brandName: `QA ML3 Brand ${run}`,
    whName: `QA ML3 DC ${run}`,
    hqBase: '',
    brandId: '',
    whId: '',
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);

  flow.hqBase = await createBrand(flow);
  flow.brandId = await openWarehouseWizard(flow);
  flow.whId = await createWarehouse(flow);
  await finishWarehouseSetup(flow);

  // The API made a warehouse in the brand (franchise create path).
  const outlets = await host.call<{
    businesses: { id: string; slug: string; businessKind: string }[];
  }>('GET', `/api/v1/franchise/${flow.brandId}/businesses`);
  const wh = outlets.businesses.find((b) => b.id === flow.whId)!;
  expect(wh.businessKind).toBe('warehouse');

  await expectHoldsAndMoves(flow);
  await expectNeverSells(flow, wh.slug);
  expect(problems).toEqual([]);
});
