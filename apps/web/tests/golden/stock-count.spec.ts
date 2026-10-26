import { mkdirSync } from 'node:fs';
import { test, type Page, type Response } from '@playwright/test';
import pg from 'pg';
import type { Owner } from '../e2e/catalog-fixtures';
import { expectNoA11yViolations, grantFeatures } from '../e2e/support';
import { expect, goldenOwner, openPage, signInAs, watchConsole } from './golden-fixtures';

// RX-12 golden-retail (web): a scan stock audit in the browser over the real
// API. A clothing shop with a linen kurta in M and L (internal barcodes, each
// variant linked to its own stock item: 6 M and 4 L on the books at ₹400).
//
// 1. The owner starts a cycle count of the kurta style.
// 2. Counting by scan in two zones: "Rack A" (2 M, 4 L) and "Store room"
//    (3 M), one M taken back after a double scan. Each line shows what was
//    scanned by zone.
// 3. Review: Kurta M is 1 short (−₹400 at the average cost), L matches; a
//    reason is required and picked ("Damaged").
// 4. Approve (post): stock is what was counted (5 M, 4 L), the count is
//    posted, and one `stock_adjustment` row waits in the accounting outbox.
//
// Screenshots at 390/800/1280 go to RX12_SHOTS (unset: none).

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.RX12_SHOTS ?? '';
const WIDTHS = [390, 800, 1280] as const;
const run = Date.now().toString(36);
const SKU = { M: `GSC-${run}-M`, L: `GSC-${run}-L` };

let host: Owner;
const barcode = {} as Record<'M' | 'L', string>;
const stockId = {} as Record<'M' | 'L', string>;
let styleName = '';

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('golden stock count writes only to pos_test');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const key = () => `golden-sc-${Date.now()}-${Math.random().toString(36).slice(2)}`;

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

async function stockOf(itemId: string): Promise<number> {
  const r = await host.call<{ item?: { stockBase: string }; stockBase?: string }>(
    'GET',
    `/api/v1/business/${host.business.id}/inventory/${itemId}`,
  );
  return Number(r.item?.stockBase ?? r.stockBase);
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  host = await goldenOwner('golden-sc', 'retail', `QA Golden Count ${run}`);
  await grantFeatures(host.business.id, ['menu', 'inventory']);
  const biz = `/api/v1/business/${host.business.id}`;
  const cat = await host.call<{ category?: { id: string }; id?: string }>(
    'POST',
    `${biz}/menu/categories`,
    { name: 'Ethnic', requiresKitchen: false },
  );
  styleName = `Linen kurta ${run}`;
  const item = await host.call<{ item?: { id: string }; id?: string }>(
    'POST',
    `${biz}/menu/items`,
    {
      name: styleName,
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
    skuPattern: `GSC-${run}-{size}`,
    barcode: 'internal',
    stockLink: true,
  });
  for (const v of gen.item.variants) barcode[v.values.size as 'M' | 'L'] = v.barcode ?? '';
  await db(async (c) => {
    for (const s of ['M', 'L'] as const) {
      const r = await c.query<{ id: string }>(
        'select id from inventory_items where business_id = $1 and sku = $2',
        [host.business.id, SKU[s]],
      );
      stockId[s] = r.rows[0]!.id;
    }
  });
  // Opening stock: 6 M and 4 L at ₹400.
  for (const [size, qty] of [
    ['M', 6],
    ['L', 4],
  ] as const) {
    await host.call('POST', `${biz}/inventory/${stockId[size]}/movements`, {
      kind: 'add',
      qty,
      unit: 'piece',
      unitCost: 400,
      idempotencyKey: key(),
    });
  }
  expect(await stockOf(stockId.M)).toBe(6);
});

async function scan(page: Page, code: string, qty = 1) {
  const field = page.getByLabel('Scan or type a barcode or SKU');
  if (qty !== 1) await page.getByLabel('Qty', { exact: true }).fill(String(qty));
  const sent = page.waitForResponse(
    (r: Response) => r.request().method() === 'POST' && r.url().endsWith('/scans'),
  );
  await field.fill(code);
  await field.press('Enter');
  expect((await sent).ok()).toBe(true);
  await expect(field).toHaveValue('');
}

async function zone(page: Page, name: string) {
  const z = page.getByLabel('Zone', { exact: true });
  await z.fill(name);
  await z.blur();
}

test('stock count: cycle by style, scanned in two zones, variance reviewed and approved', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);

  // 1. Start a cycle count of the kurta style.
  await openPage(page, host, '/inventory/counts');
  await page.getByRole('button', { name: 'Start count' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Start a count' })).toBeVisible();
  await dialog.getByText('Cycle', { exact: true }).click();
  await dialog.getByRole('searchbox', { name: 'Styles' }).fill(styleName);
  await dialog.getByRole('checkbox', { name: new RegExp(styleName) }).click();
  await expectNoA11yViolations(page);
  await shots(page, 'start-by-style');
  const started = page.waitForResponse(
    (r: Response) =>
      r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/inventory/counts'),
  );
  await dialog.getByRole('button', { name: 'Start count' }).click();
  const startedRes = await started;
  expect(startedRes.ok()).toBe(true);
  const countId = ((await startedRes.json()) as { count: { id: string; lineCount: number } }).count
    .id;
  await expect(page).toHaveURL(new RegExp(`/inventory/counts/${countId}`));

  // 2. Scan in two zones; a double scan taken back.
  await zone(page, 'Rack A');
  await scan(page, barcode.M);
  await scan(page, barcode.M);
  await scan(page, barcode.M);
  await page.getByRole('button', { name: /Take back one/ }).click();
  await expect(page.getByText(/Took back one/).first()).toBeVisible();
  await scan(page, SKU.L, 4);
  await zone(page, 'Store room');
  await scan(page, barcode.M, 3);
  const mLine = page.locator(`[data-scanned="${stockId.M}"]`);
  await expect(mLine).toContainText('Rack A');
  await expect(mLine).toContainText('Store room');
  await expect(mLine).toContainText('5');
  await expectNoA11yViolations(page);
  await shots(page, 'scanned');

  // 3. Review: M is one short, at ₹400 (once the count has reloaded after
  // the scans: totals and the Post guard are the server's).
  await page.getByRole('button', { name: 'Review' }).first().click();
  await expect(page.getByRole('heading', { name: /Outside tolerance/ })).toBeVisible();
  const outside = page.locator(`[data-line="${stockId.M}"]`);
  await expect(outside).toContainText('−₹400.00');
  await outside.getByRole('button', { name: /Reason/ }).click();
  await page.getByRole('option', { name: 'Damaged' }).click();
  await expectNoA11yViolations(page);
  await shots(page, 'review');

  // 4. Approve: post.
  // Enabled once the count has reloaded after the scans (the Post guard is the server's).
  await expect(page.getByRole('button', { name: 'Post count' })).toBeEnabled();
  await page.getByRole('button', { name: 'Post count' }).click();
  const posted = page.waitForResponse((r: Response) => r.url().endsWith(`/counts/${countId}/post`));
  await page.getByRole('alertdialog').getByRole('button', { name: 'Post count' }).click();
  expect((await posted).ok()).toBe(true);
  await expect(page.getByText('Posted').first()).toBeVisible();
  await shots(page, 'posted');

  expect(await stockOf(stockId.M)).toBe(5);
  expect(await stockOf(stockId.L)).toBe(4);
  const outbox = await db((c) =>
    c.query<{ doc_type: string; doc_id: string }>(
      'select doc_type, doc_id from accounting_outbox where business_id = $1',
      [host.business.id],
    ),
  );
  // The count is one `stock_adjustment`; the opening stock the setup added
  // by hand reached the books as `stock_movement`s (RX-29).
  expect(outbox.rows.filter((r) => r.doc_type !== 'stock_movement')).toEqual([
    { doc_type: 'stock_adjustment', doc_id: countId },
  ]);
  expect(problems).toEqual([]);
});
