import { mkdirSync } from 'node:fs';
import { test, type Page } from '@playwright/test';
import pg from 'pg';
import type { Owner } from '../e2e/catalog-fixtures';
import { grantFeatures } from '../e2e/support';
import {
  BUYER_GSTIN,
  gstSale,
  registerForGst,
  registeredBuyer,
  seedGstMenu,
} from '../e2e/gst-fixtures';
import { expect, goldenOwner, openPage, signInAs, watchConsole } from './golden-fixtures';

// The ERP back office for a restaurant (user decision 2026-11-05: Books,
// purchase bills and payables, transfers, e-invoice files, promotions and
// estimates are offered to the food types, not only retail). One
// GST-registered restaurant on Enterprise (comp grant) with those switched
// on through the real feature toggle, which refuses a slug the type isn't
// offered. Everything after setup is reached by clicking, never by URL:
//
// 1. Books from the sidebar: the dine-in sale (with service charge) and its
//    receipt are in the day book; the trial balance balances.
// 2. Stock › Purchasing › Bills: a dairy bill entered for the restaurant
//    shows its GST but claims none (5 % restaurant service is without ITC).
// 3. Stock › Transfers, GST › E-invoice (the corporate catering bill is
//    listed), Settings › Promotions, Orders › Estimates all open.
//
// Screenshots go to RBO_SHOTS (unset: none).

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.RBO_SHOTS ?? '';
const run = Date.now().toString(36);
const BACK_OFFICE = [
  'purchasing',
  'accounting-ledgers',
  'einvoice',
  'promotions',
  'estimates',
  'stock-transfers',
] as const;

let host: Owner;
let billNumber = '';

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('golden back office writes only to pos_test');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const key = () => `golden-rbo-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

/** A sidebar entry (the tenant nav), by its label. */
const navLink = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true }).first();

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await goldenOwner(`rbo-${run}`, 'restaurant', `QA Golden Kitchen ${run}`);
  const biz = `/api/v1/business/${host.business.id}`;
  await db((c) =>
    c.query(
      `insert into business_feature_grants (id, business_id, slug, source, expires_at, created_by, updated_at)
       values (gen_random_uuid(), $1, 'tier:ENTERPRISE', 'comp', now() + interval '30 days', 'test:golden-rbo', now())
       on conflict do nothing`,
      [host.business.id],
    ),
  );
  await grantFeatures(host.business.id, ['menu', 'tables', 'inventory']);
  // The real toggle: refused with "not available for restaurant businesses"
  // for any slug the type isn't offered (alterations still is).
  for (const slug of BACK_OFFICE) {
    await host.call('POST', `${biz}/features/enable`, { featureKey: slug });
  }
  await expect(
    host.call('POST', `${biz}/features/enable`, { featureKey: 'alterations' }),
  ).rejects.toThrow();

  await registerForGst(host, 10);
  // E-invoicing on (gstConfig merges): the catering bill is a B2B document.
  await host.call('PUT', `${biz}/tax/settings`, {
    enabled: true,
    regime: 'gst_india',
    registrationNumber: '29AAPFU0939F1ZR',
    legalName: 'Masala Junction Foods LLP',
    regionCode: '29',
    regionName: 'Karnataka',
    defaultTaxRate: 5,
    financialYearStart: 4,
    gstConfig: { placeOfSupply: '29', compositionScheme: false, eInvoiceEnabled: true },
  });
  const menu = await seedGstMenu(host);

  // A dine-in bill (10 % service charge) and a corporate catering bill to a
  // GST-registered company (B2B: an e-invoice document).
  await gstSale(host, [{ menuItemId: menu.thali, name: 'Veg thali', quantity: 2, basePrice: 280 }], {
    orderType: 'dine_in',
  });
  const corporate = await registeredBuyer(host, 'Acme Offices Pvt Ltd');
  await gstSale(
    host,
    [{ menuItemId: menu.biryani, name: 'Hyderabadi biryani', quantity: 40, basePrice: 360 }],
    { customerId: corporate },
  );

  // Purchasing: paneer from a registered dairy, received, then billed.
  const paneer = (
    await host.call<{ item: { id: string } }>('POST', `${biz}/inventory`, {
      name: 'Paneer',
      category: 'dairy',
      displayUnit: 'kg',
      unitCost: 360,
      parLevel: 2,
    })
  ).item.id;
  const dairy = (
    await host.call<{ supplier: { id: string } }>('POST', `${biz}/suppliers`, {
      name: 'Fresh Farms Dairy',
      categories: ['dairy'],
      stateCode: '29',
      taxId: BUYER_GSTIN,
    })
  ).supplier.id;
  const po = (
    await host.call<{ purchaseOrder: { id: string; lines: { id: string }[] } }>(
      'POST',
      `${biz}/purchase-orders`,
      {
        idempotencyKey: key(),
        supplierId: dairy,
        status: 'sent',
        items: [{ inventoryItemId: paneer, quantity: 10, unit: 'kg', unitPrice: 360 }],
      },
    )
  ).purchaseOrder;
  await host.call('POST', `${biz}/purchase-orders/${po.id}/receive`, {
    idempotencyKey: key(),
    items: [{ purchaseOrderItemId: po.lines[0]!.id, receivedQuantity: 10 }],
  });
  const line = await db(async (c) => {
    const r = await c.query<{ id: string; receipt_id: string }>(
      'select id, receipt_id from purchase_receipt_lines where business_id = $1 and inventory_item_id = $2',
      [host.business.id, paneer],
    );
    return r.rows[0]!;
  });
  const bill = await host.call<{
    bill: {
      billNumber: string;
      lines: { itcEligible: boolean; itcBlockReason: string | null }[];
      itcBlocked: string;
    };
  }>('POST', `${biz}/purchase-bills`, {
    supplierId: dairy,
    supplierInvoiceNo: `FFD/${run}`,
    supplierInvoiceDate: today(),
    idempotencyKey: key(),
    lines: [
      { kind: 'goods', receiptLineId: line.id, receiptId: line.receipt_id, quantity: 10, unitPrice: 360, gstRate: 5 },
    ],
  });
  billNumber = bill.bill.billNumber;
  // 5 % restaurant service is without ITC: the server blocks it by itself.
  expect(bill.bill.lines[0]).toMatchObject({ itcEligible: false, itcBlockReason: 'no_itc_scheme' });
  expect(Number(bill.bill.itcBlocked)).toBeCloseTo(180, 2);

  // The projector posts the sales within a tick or two (15 s each).
  await expect
    .poll(
      async () => {
        const book = await host
          .call<{ entries: { sourceType: string }[] }>(
            'GET',
            `${biz}/ledger/day-book?from=2000-01-01&to=2100-01-01`,
          )
          .catch(() => ({ entries: [] }));
        return book.entries.filter((e) => e.sourceType === 'sales_invoice').length;
      },
      { timeout: 150_000, intervals: [3_000] },
    )
    .toBeGreaterThanOrEqual(2);
});

test('a restaurant reaches its back office from the menus', async ({ page }) => {
  test.setTimeout(240_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);
  await openPage(page, host, '');

  // 1. Books.
  await navLink(page, 'Books').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Day book' })).toBeVisible();
  await expect(page.getByText(/Sales invoice/).first()).toBeVisible();
  await shot(page, '00-books-day-book');
  await page.getByRole('link', { name: 'Trial balance' }).click();
  await expect(page.locator('[data-balanced="yes"]')).toContainText('Balanced');
  await shot(page, '01-books-trial-balance');

  // 2. Purchasing › Bills: the paneer bill, GST shown, none claimed.
  await navLink(page, 'Inventory').click();
  await page.getByRole('link', { name: 'Purchasing' }).first().click();
  await page.getByRole('link', { name: 'Bills', exact: true }).click();
  await page.getByText(billNumber).first().click();
  await expect(page.getByText(/doesn’t claim input tax/).first()).toBeVisible();
  await shot(page, '02-purchase-bill');

  // Transfers sit on the stock tabs.
  await navLink(page, 'Inventory').click();
  await page.getByRole('link', { name: 'Transfers', exact: true }).click();
  await expect(page).toHaveURL(/\/inventory\/transfers/);
  await shot(page, '03-transfers');

  // 3. GST › E-invoice lists the catering bill to the registered buyer.
  await navLink(page, 'GST').click();
  await page.getByRole('link', { name: /E-invoice/ }).first().click();
  await expect(page).toHaveURL(/\/gst\/einvoice/);
  await expect(page.getByText('Couldn’t load the documents')).toHaveCount(0);
  // 40 biryanis at ₹360 + 5 % GST, a B2B invoice in the restaurant's series
  // (it waits on the addresses the portal needs, as any invoice would).
  await expect(page.getByRole('cell', { name: '₹15,120' })).toBeVisible();
  await expect(page.getByRole('cell', { name: /MJ\d{4}\/\d+ Invoice/ })).toBeVisible();
  await shot(page, '04-einvoice');

  // Promotions (Settings) and Estimates (Orders).
  await navLink(page, 'Settings').click();
  await page.getByRole('link', { name: 'Promotions' }).first().click();
  await expect(page).toHaveURL(/\/settings\/promotions/);
  await shot(page, '05-promotions');
  // A food business picks dishes, not items, styles and sizes.
  await page.getByRole('button', { name: 'Add promotion' }).first().click();
  await page.getByRole('dialog').getByRole('radio', { name: 'Items' }).click();
  await expect(page.getByRole('dialog').getByText('Add a dish').first()).toBeVisible();
  await shot(page, '05b-promotion-sheet');
  await page.keyboard.press('Escape');
  // Settings › Tax: the ITC switch, off by default for a restaurant.
  await page.getByRole('link', { name: 'Tax and charges' }).first().click();
  const itc = page.getByRole('switch', { name: 'Claim input tax credit' });
  await expect(itc).toBeVisible();
  await expect(itc).not.toBeChecked();
  await shot(page, '05c-tax-itc');
  await navLink(page, 'Orders').click();
  await page.getByRole('link', { name: 'Estimates' }).first().click();
  await expect(page).toHaveURL(/\/orders\/estimates/);
  await shot(page, '06-estimates');

  expect(problems).toEqual([]);
});
