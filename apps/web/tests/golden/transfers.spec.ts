import { mkdirSync } from 'node:fs';
import { test, type Page, type Response } from '@playwright/test';
import pg from 'pg';
import type { Owner } from '../e2e/catalog-fixtures';
import { expectNoA11yViolations, grantFeatures } from '../e2e/support';
import { expect, goldenOwner, openPage, signInAs, watchConsole } from './golden-fixtures';

// RX-10 golden-hq (web): stock transfers in the browser over the real API.
// One owner, one brand: a warehouse ("DC") and a store ("Andheri") on one
// Maharashtra GSTIN, both company outlets on Enterprise. A linen kurta by
// size, each outlet with its own catalog (same SKUs, its own barcodes), each
// variant linked to its own stock item.
//
// 1. At the warehouse, a new transfer to the store is built by scanning the
//    warehouse's variant barcodes (3 M + 2 L) and created (approved as the
//    source creates it).
// 2. Dispatched: the warehouse's stock drops at once, the challan is
//    numbered from its delivery-challan series and the PDF downloads; the
//    store sees the goods in transit (HQ stock) and "Other branches" shows
//    the warehouse's quantity.
// 3. At the store, received by scanning the store's own barcodes: all 3 M,
//    1 of 2 L, "Nothing more is coming": the L line is 1 short, valued at the
//    dispatched cost; the store's stock is 3 M + 1 L and nothing is in
//    transit any more.
//
// Screenshots at 390/800/1280 go to RX10_SHOTS (unset: none).

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.RX10_SHOTS ?? '';
const WIDTHS = [390, 800, 1280] as const;
const GSTIN = '27AAACR5055K1Z7';
const run = Date.now().toString(36);
const SKU = { M: `GTR-${run}-M`, L: `GTR-${run}-L` };

let host: Owner;
let store: { id: string; slug: string; base: string };
let wh: { id: string; slug: string; base: string };
let franchiseId = '';
const barcode = { wh: {} as Record<'M' | 'L', string>, st: {} as Record<'M' | 'L', string> };
const stockId = { wh: {} as Record<'M' | 'L', string>, st: {} as Record<'M' | 'L', string> };
let transferId = '';

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('golden transfers write only to pos_test');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const key = () => `golden-tr-${Date.now()}-${Math.random().toString(36).slice(2)}`;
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

/** A kurta in M and L, internal barcodes, each variant with its own stock item. */
async function kurta(businessId: string): Promise<{
  barcodes: Record<'M' | 'L', string>;
  stock: Record<'M' | 'L', string>;
}> {
  const biz = `/api/v1/business/${businessId}`;
  const cat = await host.call<{ category?: { id: string }; id?: string }>(
    'POST',
    `${biz}/menu/categories`,
    { name: 'Ethnic', requiresKitchen: false },
  );
  const item = await host.call<{ item?: { id: string }; id?: string }>(
    'POST',
    `${biz}/menu/items`,
    {
      name: 'Linen kurta',
      price: 1499,
      categoryId: cat.category?.id ?? cat.id,
      taxCode: '6211',
      customTaxRate: 5,
    },
  );
  const itemId = item.item?.id ?? (item.id as string);
  const gen = await host.call<{
    item: { variants: { id: string; values: Record<string, string>; barcode?: string }[] };
  }>('POST', `${biz}/menu/items/${itemId}/variants/generate`, {
    axes: [{ key: 'size', label: 'Size', values: ['M', 'L'] }],
    skuPattern: `GTR-${run}-{size}`,
    barcode: 'internal',
    stockLink: true,
  });
  const barcodes = {} as Record<'M' | 'L', string>;
  for (const v of gen.item.variants) barcodes[v.values.size as 'M' | 'L'] = v.barcode ?? '';
  const stock = {} as Record<'M' | 'L', string>;
  await db(async (c) => {
    for (const s of ['M', 'L'] as const) {
      const r = await c.query<{ id: string }>(
        'select id from inventory_items where business_id = $1 and sku = $2',
        [businessId, SKU[s]],
      );
      stock[s] = r.rows[0]!.id;
    }
  });
  return { barcodes, stock };
}

async function stockOf(businessId: string, itemId: string): Promise<number> {
  const r = await host.call<{ item?: { stockBase: string }; stockBase?: string }>(
    'GET',
    `/api/v1/business/${businessId}/inventory/${itemId}`,
  );
  return Number(r.item?.stockBase ?? r.stockBase);
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  host = await goldenOwner('golden-tr', 'retail', `QA Golden Andheri ${run}`);
  store = { id: host.business.id, slug: host.business.slug, base: host.business.base };
  const created = await host.call<
    { business?: { id: string; slug: string; type: string } } & {
      id?: string;
      slug?: string;
      type?: string;
    }
  >('POST', '/api/v1/business', {
    name: `QA Golden DC ${run}`,
    type: 'retail',
    address: { country: 'IN', city: 'Bhiwandi', state: 'MH' },
    contact: { phone: '+919800000001' },
    settings: { timezone: 'Asia/Kolkata', currency: 'INR' },
  });
  const b = (created.business ?? created) as { id: string; slug: string; type: string };
  wh = { id: b.id, slug: b.slug, base: `/${b.type}/${b.slug}` };

  // Test-only: the brand, Enterprise coverage, one GSTIN with distinct prefixes.
  // Joined a day back: HQ counts in-transit goods only for transfers dispatched
  // after the join, and `now()` here is the DB clock, not the API's.
  await db(async (c) => {
    const owner = await c.query<{ owner_id: string }>(
      'select owner_id from businesses where id = $1',
      [store.id],
    );
    const ownerId = owner.rows[0]!.owner_id;
    const f = await c.query<{ id: string }>(
      `insert into franchises (id, name, slug, owner_id, status, updated_at)
       values (gen_random_uuid(), $1, $2, $3, 'active', now()) returning id`,
      [`QA Golden Brand ${run}`, `qa-golden-brand-${run}`, ownerId],
    );
    franchiseId = f.rows[0]!.id;
    await c.query(
      `insert into franchise_users (id, franchise_id, user_id, role, status, created_at, updated_at)
       values (gen_random_uuid(), $1, $2, 'franchise_owner', 'active', now(), now())`,
      [franchiseId, ownerId],
    );
    for (const [id, kind, prefix] of [
      [wh.id, 'warehouse', 'WH'],
      [store.id, 'store', 'AN'],
    ] as const) {
      await c.query(
        `update businesses set franchise_id = $2, franchise_relation = 'company',
           franchise_joined_at = now() - interval '1 day', business_kind = $3,
           settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('tax', jsonb_build_object(
             'enabled', true, 'regime', 'gst_india', 'registrationNumber', $4::text,
             'regionCode', '27', 'invoicePrefix', $5::text, 'financialYearStart', 4))
         where id = $1`,
        [id, franchiseId, kind, GSTIN, prefix],
      );
      for (const slug of ['tier:ENTERPRISE', 'franchise']) {
        await c.query(
          `insert into business_feature_grants (id, business_id, slug, source, expires_at, created_by, updated_at)
           values (gen_random_uuid(), $1, $2, 'comp', now() + interval '30 days', 'test:golden-transfers', now())
           on conflict do nothing`,
          [id, slug],
        );
      }
    }
  });
  for (const id of [wh.id, store.id]) {
    await grantFeatures(id, ['menu', 'inventory', 'stock-transfers']);
  }

  const w = await kurta(wh.id);
  const s = await kurta(store.id);
  barcode.wh = w.barcodes;
  barcode.st = s.barcodes;
  stockId.wh = w.stock;
  stockId.st = s.stock;
  // Opening stock at the warehouse: 20 M @ ₹400, 10 L @ ₹350.
  for (const [size, qty, cost] of [
    ['M', 20, 400],
    ['L', 10, 350],
  ] as const) {
    await host.call('POST', `/api/v1/business/${wh.id}/inventory/${stockId.wh[size]}/movements`, {
      kind: 'add',
      qty,
      unit: 'piece',
      unitCost: cost,
      idempotencyKey: key(),
    });
  }
  expect(await stockOf(wh.id, stockId.wh.M)).toBe(20);
});

async function scan(page: Page, code: string) {
  const field = page.getByLabel('Scan or type a barcode or SKU');
  const looked = page.waitForResponse((r: Response) => r.url().includes('/goods-receipts/lookup'));
  await field.fill(code);
  await field.press('Enter');
  expect((await looked).ok()).toBe(true);
  await expect(field).toHaveValue('');
}

test('transfers: warehouse → store by scan, dispatched on a challan, received one short', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);
  const atWh = { ...host, business: { ...host.business, ...wh } } as Owner;
  const atStore = { ...host, business: { ...host.business, ...store } } as Owner;

  // 1. At the warehouse: a new transfer to the store, by scan.
  await openPage(page, atWh, '/inventory/transfers');
  await expect(page.getByRole('heading', { name: 'No transfers yet' })).toBeVisible();
  await shots(page, 'list-empty');
  await page.getByRole('link', { name: 'New transfer' }).first().click();
  await expect(page.getByRole('heading', { name: 'New transfer' })).toBeVisible();
  await page.getByRole('button', { name: /^Send to/ }).click();
  await page.getByRole('option', { name: new RegExp(`Andheri ${run}`) }).click();
  for (const code of [barcode.wh.M, barcode.wh.M, barcode.wh.M, barcode.wh.L, barcode.wh.L]) {
    await scan(page, code);
  }
  const lines = page.locator('[data-transfer-lines]');
  await expect(lines.getByLabel(/Quantity of Linen kurta · M/)).toHaveValue('3');
  await expect(lines.getByLabel(/Quantity of Linen kurta · L/)).toHaveValue('2');
  await expectNoA11yViolations(page);
  await shots(page, 'new-by-scan');

  const created = page.waitForResponse(
    (r: Response) =>
      r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/inventory/transfers'),
  );
  await page.locator('[data-transfer-submit]').click();
  const createdRes = await created;
  expect(createdRes.ok()).toBe(true);
  const createdBody = (await createdRes.json()) as { transfer: { id: string; status: string } };
  transferId = createdBody.transfer.id;
  expect(createdBody.transfer.status).toBe('approved');
  await expect(page).toHaveURL(new RegExp(`/inventory/transfers/${transferId}$`));
  await expect(page.locator('[data-transfer-status]')).toHaveText('Approved');

  // 2. Dispatch: stock leaves at once, the challan is numbered.
  await page.locator('[data-transfer-dispatch]').click();
  const dispatched = page.waitForResponse((r: Response) => r.url().endsWith('/dispatch'));
  await page.locator('[data-transfer-dispatch-confirm]').click();
  expect((await dispatched).ok()).toBe(true);
  await expect(page.locator('[data-transfer-status]')).toHaveText('In transit');
  const challan = text(await page.locator('[data-transfer-challan-number]').textContent());
  expect(challan).toMatch(/^WH\d{4}\/T\d{6}$/);
  const pdf = page.waitForResponse((r: Response) => r.url().includes('/challan.pdf'));
  await page.locator('[data-transfer-challan]').click();
  const pdfRes = await pdf;
  expect(pdfRes.ok()).toBe(true);
  expect(pdfRes.headers()['content-type']).toContain('application/pdf');
  await expectNoA11yViolations(page);
  await shots(page, 'dispatched');

  expect(await stockOf(wh.id, stockId.wh.M)).toBe(17);
  expect(await stockOf(wh.id, stockId.wh.L)).toBe(8);
  const transit = await host.call<{
    stock: { rows: { sku: string | null; cells: { businessId: string; inTransit: string }[] }[] };
  }>('GET', `/api/v1/franchise/${franchiseId}/hq/stock?by=sku`);
  const cell = (sku: string) =>
    transit.stock.rows.find((r) => r.sku === sku)?.cells.find((c) => c.businessId === store.id);
  expect(Number(cell(SKU.M)?.inTransit)).toBe(3);
  expect(Number(cell(SKU.L)?.inTransit)).toBe(2);

  // "Other branches" at the store shows the warehouse's on-hand (quantities only).
  await openPage(page, atStore, `/inventory?item=${stockId.st.M}`);
  await page.locator('[data-stock-elsewhere]').first().click();
  const elsewhere = page.locator('[data-elsewhere-list]');
  await expect(elsewhere).toContainText(`QA Golden DC ${run}`);
  await expect(elsewhere).toContainText('17 pc');
  await expect(elsewhere).not.toContainText('₹');
  await shots(page, 'other-branches');
  await page.keyboard.press('Escape');

  // 3. At the store: receive by scanning its own barcodes, one L short.
  await openPage(page, atStore, '/inventory/transfers?direction=in');
  await expect(page.locator(`[data-transfer-row="${transferId}"]`)).toContainText('In transit');
  await shots(page, 'list-incoming');
  await openPage(page, atStore, `/inventory/transfers/${transferId}`);
  await expect(page.locator('[data-transfer-receive]')).toBeVisible();
  for (const code of [barcode.st.M, barcode.st.M, barcode.st.M, barcode.st.L]) {
    await scan(page, code);
  }
  const receive = page.locator('[data-transfer-receive]');
  await expect(receive.locator(`[data-receive-line="${SKU.L}"] [data-receive-after]`)).toHaveText(
    '1 pc short',
  );
  await receive.getByRole('checkbox', { name: 'Nothing more is coming' }).check();
  await expectNoA11yViolations(page);
  await shots(page, 'receive-by-scan');
  const received = page.waitForResponse((r: Response) => r.url().endsWith('/receive'));
  await page.locator('[data-transfer-receive-submit]').click();
  expect((await received).ok()).toBe(true);
  await expect(page.locator('[data-transfer-status]')).toHaveText('Received');
  await expect(
    page.locator(`[data-transfer-detail-lines] [data-line-sku="${SKU.L}"] [data-line-discrepancy]`),
  ).toContainText('Short');
  await shots(page, 'received');

  // The server agrees: stock at the store, the short valued at the dispatched cost, nothing in transit.
  expect(await stockOf(store.id, stockId.st.M)).toBe(3);
  expect(await stockOf(store.id, stockId.st.L)).toBe(1);
  const t = await host.call<{
    transfer: {
      status: string;
      challanNumber: string;
      lines: { sku: string; qtyReceived: string; qtyShort: string; valueShort: string | null }[];
    };
  }>('GET', `/api/v1/business/${store.id}/inventory/transfers/${transferId}`);
  expect(t.transfer.status).toBe('received');
  expect(t.transfer.challanNumber).toBe(challan);
  const l = t.transfer.lines.find((x) => x.sku === SKU.L)!;
  expect(Number(l.qtyReceived)).toBe(1);
  expect(Number(l.qtyShort)).toBe(1);
  expect(Number(l.valueShort)).toBe(350);
  const after = await host.call<{
    stock: { rows: { sku: string | null; cells: { businessId: string; inTransit: string }[] }[] };
  }>('GET', `/api/v1/franchise/${franchiseId}/hq/stock?by=sku`);
  for (const sku of [SKU.M, SKU.L]) {
    const c = after.stock.rows
      .find((r) => r.sku === sku)
      ?.cells.find((x) => x.businessId === store.id);
    expect(Number(c?.inTransit ?? 0)).toBe(0);
  }

  expect(problems).toEqual([]);
});
