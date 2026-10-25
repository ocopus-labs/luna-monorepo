import { randomUUID } from 'node:crypto';
import { test, type Response } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import {
  expect,
  goldenOwner,
  openPage,
  rupees,
  seedCatalog,
  serverOrder,
  signInAs,
  type ServerOrder,
  watchConsole,
} from './golden-fixtures';

// E2E-1 retail golden flow, in the browser over the real API and a
// production web build: a GST clothing shop ("prices include GST") sells a
// denim jacket by size × colour. At the till the cashier scans two variant
// barcodes (typed into the search box + Enter, as a USB scanner does), takes
// cash with Pay now, and the sale is paid: one invoice, the customer pays
// exactly the tags (₹2,625 at 5 % + ₹3,540 at 18 %, GST inside), the cash is
// in the drawer. Then one variant comes back.
//
// The API-level money path (slab per variant, credit notes, exchange with
// return credit, sales_daily and GST report parity, e-invoice deadlines) is
// frozen in apps/api/test/golden-retail.e2e-spec.ts.
//
// TODO(E2E-1 retail, returns web UI): the returns/exchange screens are being
// built separately and aren't on `dev` yet, so step 4 records the return
// through the real returns API. When the screens ship, drive the return (and
// an exchange) in the browser here instead.

test.describe.configure({ mode: 'serial' });

/** The fields of a retail sale this flow checks, on top of `ServerOrder`. */
type RetailOrder = Omit<ServerOrder, 'items' | 'pricing'> & {
  orderType?: string;
  invoiceNumber?: string | null;
  items: { id: string; name: string; variantId?: string; basePrice?: number }[];
  pricing: {
    total: number;
    taxInclusive?: boolean;
    taxBreakdown?: { items: { taxableValue: number; taxRate: number }[] };
  };
};

let host: Owner;
const FLOAT = 1000;
const paise = (n: number) => Math.round(n * 100);

const VARIANTS = [
  { size: 'M', colour: 'Indigo', price: 2625, barcode: '2900000000011' },
  { size: 'L', colour: 'Indigo', price: 2625, barcode: '2900000000028' },
  { size: 'M', colour: 'Black', price: 3540, barcode: '2900000000035' },
] as const;
let variantIds: Record<string, string> = {};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner('golden-retail', 'retail', 'QA Golden Retail');
  const biz = `/api/v1/business/${host.business.id}`;
  // GST on, prices include GST (TAX-2), Maharashtra.
  await host.call('PUT', `${biz}/tax/settings`, {
    enabled: true,
    regime: 'gst_india',
    regionCode: '27',
    defaultTaxRate: 5,
    invoicePrefix: 'INV',
    pricesIncludeTax: true,
  });
  const ids = await seedCatalog(host, { name: 'Menswear' }, [
    { name: 'Denim jacket', price: 2625, taxCode: '6201', customTaxRate: 5 },
  ]);
  const itemId = ids['Denim jacket'];
  const set = await host.call<{
    item?: { variants?: { id: string; values: Record<string, string> }[] };
    variants?: { id: string; values: Record<string, string> }[];
  }>('PUT', `${biz}/menu/items/${itemId}/variants`, {
    axes: [
      { key: 'size', label: 'Size' },
      { key: 'colour', label: 'Colour' },
    ],
    variants: VARIANTS.map((v) => ({
      values: { size: v.size, colour: v.colour },
      price: v.price,
      mrp: v.price,
      sku: `DJ-${v.colour}-${v.size}`.toUpperCase(),
      barcode: v.barcode,
    })),
  });
  const rows = set.item?.variants ?? set.variants ?? [];
  variantIds = Object.fromEntries(
    rows.map((r) => [`${r.values.size ?? ''}${r.values.colour ?? ''}`, r.id]),
  );
  expect(Object.keys(variantIds)).toHaveLength(3);
  await host.call('POST', `${biz}/cash-drawer/open`, { openingAmount: FLOAT });
});

test.beforeEach(async ({ page }) => {
  // Receipts print through window.print; headless has no printer.
  await page.addInitScript(() => {
    window.print = () => {};
  });
});

test('retail: scan two variants, Pay now in cash, paid at the tags; one comes back', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  const biz = `/api/v1/business/${host.business.id}`;
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, host.email);

  // 1. The till, as a counter sale.
  await openPage(page, host, '/pos');
  // A retail till says "products" where a restaurant's says "the menu".
  const search = page.getByRole('searchbox', { name: 'Search products' });
  await expect(search).toBeVisible();
  const ticket = page.getByRole('complementary', { name: 'Order' });
  await ticket.getByRole('button', { name: /^Order type:/ }).click();
  await page.getByRole('menuitem', { name: 'Counter' }).click();

  // 2. Scan: each code names its variant, so the line goes straight on.
  for (const code of [VARIANTS[0].barcode, VARIANTS[2].barcode]) {
    await search.fill(code);
    await search.press('Enter');
    await expect(search).toHaveValue('');
  }
  await expect(ticket.getByRole('button', { name: /Denim jacket/ })).toHaveCount(2);
  const total = ticket.locator('[data-quote-total]');
  await expect(total).toBeVisible();
  // Prices include GST: the bill is the two tags, nothing added.
  await expect.poll(async () => rupees(await total.innerText())).toBe(6165);

  // 3. Pay now, exact cash: one request creates, pays and invoices.
  await ticket.getByRole('button', { name: /^Pay now/ }).click();
  const panel = page.getByRole('region', { name: 'Pay now' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-counter-total]')).toContainText('6,165');
  await panel.getByRole('button', { name: 'Exact', exact: true }).click();
  const created = page.waitForResponse(
    (r: Response) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await panel.locator('[data-counter-pay-submit]').click();
  const res = await created;
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as {
    order: { id: string };
    sale?: { change?: number; drawerRecorded?: boolean };
  };
  expect(body.sale?.drawerRecorded).toBe(true);
  expect(body.sale?.change ?? 0).toBe(0);
  await expect(page.getByRole('region', { name: 'Paid' })).toBeVisible();

  // The server agrees: paid, invoiced, the tags exactly, GST inside per slab.
  const order = (await serverOrder(host, body.order.id)) as unknown as RetailOrder;
  expect(order.orderType).toBe('counter');
  expect(order.status).toBe('completed');
  expect(order.paymentStatus).toBe('paid');
  expect(order.invoiceNumber).toMatch(/^INV\d{4}\/000001$/);
  expect(paise(order.pricing.total)).toBe(paise(6165));
  expect(order.pricing.taxInclusive).toBe(true);
  expect(order.pricing.taxBreakdown?.items.map((t) => [t.taxableValue, t.taxRate])).toEqual([
    [2500, 5],
    [3000, 18],
  ]);
  expect(order.items.map((i) => i.variantId).sort()).toEqual(
    [variantIds['MIndigo'], variantIds['MBlack']].sort(),
  );
  expect(order.payments?.map((p) => p.method)).toEqual(['cash']);
  const drawer = await host.call<{ session: { expectedAmount: number } }>(
    'GET',
    `${biz}/cash-drawer/current`,
  );
  expect(paise(drawer.session.expectedAmount)).toBe(paise(FLOAT + 6165));

  // 4. The M / Indigo comes back for cash (through the API until the returns
  //    screens ship; see the TODO above): a credit note for its own value,
  //    the cash out of the drawer.
  const indigo = order.items.find((i) => i.variantId === variantIds['MIndigo'])!;
  const ret = await host.call<{
    salesReturn: {
      totalValue: string;
      taxableValue: string;
      taxValue: string;
      refunds: { amount: number; method: string; creditNoteNumber: string }[];
    };
    orderPaymentStatus: string;
  }>('POST', `${biz}/returns`, {
    orderId: order.id,
    lines: [{ orderLineId: indigo.id, qty: 1, restock: true }],
    refundMethod: 'cash',
    reason: 'Size did not fit',
    idempotencyKey: `golden-retail-${randomUUID()}`,
  });
  expect(ret.salesReturn).toMatchObject({
    totalValue: '2625.00',
    taxableValue: '2500.00',
    taxValue: '125.00',
  });
  expect(ret.salesReturn.refunds.map((r) => [r.amount, r.method])).toEqual([[2625, 'cash']]);
  expect(ret.salesReturn.refunds[0]?.creditNoteNumber).toMatch(/^INV\d{4}\/C000001$/);
  expect(ret.orderPaymentStatus).toBe('partially_refunded');
  const after = await host.call<{ session: { expectedAmount: number } }>(
    'GET',
    `${biz}/cash-drawer/current`,
  );
  expect(paise(after.session.expectedAmount)).toBe(paise(FLOAT + 6165 - 2625));

  expect(problems).toEqual([]);
});
