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
// denim jacket by size × colour. RX-19: the shop till is the counter (no
// order type to pick). The cashier scans one variant with the camera (the
// browser's barcode detector, faked here), scans the style's own barcode
// (typed into the search box + Enter, as a USB scanner does) and picks the
// size × colour, sees each line's SKU, takes cash with Pay now, and the sale
// is paid: one invoice, the customer pays exactly the tags (₹2,625 at 5 % +
// ₹3,540 at 18 %, GST inside), the cash is in the drawer. Then one variant
// comes back through the till's Return: the bill found by its invoice
// number (what its receipt barcode scans to), the line picked, cash back.
//
// The API-level money path (slab per variant, credit notes, exchange with
// return credit, sales_daily and GST report parity, e-invoice deadlines, the
// STAFF return limit) is frozen in apps/api/test/golden-retail.e2e-spec.ts.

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

/** The style's own barcode (the item, not a variant): the till asks which one. */
const STYLE_BARCODE = '8900000000099';
const VARIANTS = [
  { size: 'M', colour: 'Indigo', price: 2625, barcode: '2900000000011' },
  { size: 'L', colour: 'Indigo', price: 2625, barcode: '2900000000028' },
  { size: 'M', colour: 'Black', price: 3540, barcode: '2900000000035' },
] as const;
let variantIds: Record<string, string> = {};
/** RX-13's saved grid, which RX-14 prints tags from. */
let taggedItem: { id: string; blue: { size: string; barcode: string }[] } | null = null;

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
    {
      name: 'Denim jacket',
      price: 2625,
      taxCode: '6201',
      customTaxRate: 5,
      barcode: STYLE_BARCODE,
    },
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
  // RX-19: a camera and a barcode detector for the camera scan. The stream
  // is a canvas (headless has no camera); the detector "sees" the code the
  // test parks on window.__scanCode.
  await page.addInitScript(() => {
    const w = window as unknown as { __scanCode?: string; BarcodeDetector?: unknown };
    class FakeDetector {
      static async getSupportedFormats() {
        return ['ean_13', 'code_128', 'qr_code'];
      }
      async detect() {
        return w.__scanCode ? [{ rawValue: w.__scanCode }] : [];
      }
    }
    w.BarcodeDetector = FakeDetector;
    const media = navigator.mediaDevices ?? ({} as MediaDevices);
    Object.defineProperty(navigator, 'mediaDevices', { value: media, configurable: true });
    media.getUserMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 240;
      const ctx = canvas.getContext('2d')!;
      const paint = () => {
        ctx.fillStyle = `hsl(${Date.now() % 360} 40% 50%)`;
        ctx.fillRect(0, 0, 320, 240);
        requestAnimationFrame(paint);
      };
      paint();
      return canvas.captureStream(15);
    };
  });
});

test('retail: camera scan + style scan → variant, Pay now in cash, paid at the tags; one comes back at the till', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  const biz = `/api/v1/business/${host.business.id}`;
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, host.email);

  // 1. The shop till: always a counter sale, so there is no order type to pick.
  await openPage(page, host, '/pos');
  // A retail till says "products" where a restaurant's says "the menu".
  const search = page.getByRole('searchbox', { name: 'Search products' });
  await expect(search).toBeVisible();
  const ticket = page.getByRole('complementary', { name: 'Order' });
  await expect(ticket.getByRole('button', { name: /^Order type:/ })).toHaveCount(0);

  // 2a. Camera scan: the M / Indigo tag; its code names the variant, so the
  //     line goes straight on and the sheet closes.
  await page.locator('[data-camera-scan-open]').click();
  await expect(page.locator('[data-camera-scan]')).toBeVisible();
  // The tag comes into view of the camera.
  await page.evaluate((code) => {
    (window as unknown as { __scanCode?: string }).__scanCode = code;
  }, VARIANTS[0].barcode);
  await expect(page.locator('[data-camera-scan]')).toBeHidden({ timeout: 15_000 });
  await expect(ticket.getByRole('button', { name: /Denim jacket/ })).toHaveCount(1);

  // 2b. The style's own barcode (wedge scanner into the search box): the
  //     till asks which size × colour.
  await search.fill(STYLE_BARCODE);
  await search.press('Enter');
  await expect(search).toHaveValue('');
  const choices = page.getByRole('region', { name: 'Choices for Denim jacket' });
  await choices.getByRole('radio', { name: /^M \/ Black/ }).click();
  await choices.getByRole('button', { name: /^Add · .*3,540/ }).click();
  await expect(ticket.getByRole('button', { name: /Denim jacket/ })).toHaveCount(2);
  // Each line shows its SKU.
  await expect(ticket.locator('[data-line-sku]')).toHaveText(['DJ-INDIGO-M', 'DJ-BLACK-M']);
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

  // The receipt carries the invoice number for its Code 128 barcode.
  const receipt = await host.call<{ receipt: { order: { invoiceBarcode?: string } } }>(
    'GET',
    `${biz}/orders/${order.id}/receipt`,
  );
  expect(receipt.receipt.order.invoiceBarcode).toBe(order.invoiceNumber);

  // 4. The M / Indigo comes back for cash at the till: Return finds the bill
  //    by its invoice number (what the receipt barcode scans to), the line is
  //    picked, cash back: a credit note for its own value, the cash out of
  //    the drawer.
  await page.getByRole('button', { name: 'New order' }).click();
  await page.getByRole('button', { name: 'Return', exact: true }).first().click();
  const sheet = page.locator('[data-return-sheet]');
  await expect(sheet).toBeVisible();
  const invoiceField = sheet.getByRole('textbox', { name: 'Invoice number' });
  await invoiceField.fill(order.invoiceNumber!);
  await invoiceField.press('Enter');
  const indigoLine = sheet.locator('[data-return-line]', { hasText: 'M / Indigo' });
  await indigoLine.getByRole('checkbox').click();
  await expect(sheet.locator('[data-return-total]')).toContainText('2,625');
  // Back on the shelf (the default, per line).
  await expect(sheet.locator('[data-return-restock] [role="switch"]')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await sheet.getByRole('radio', { name: 'Cash', exact: true }).click();
  await sheet.locator('[data-return-review]').click();
  const posted = page.waitForResponse(
    (r: Response) =>
      r.request().method() === 'POST' && /\/returns$/.test(new URL(r.url()).pathname),
  );
  await sheet.locator('[data-return-confirm]').click();
  const retRes = await posted;
  expect(retRes.ok()).toBe(true);
  const ret = (await retRes.json()) as {
    salesReturn: {
      totalValue: string;
      taxableValue: string;
      taxValue: string;
      refunds: { amount: number; method: string; creditNoteNumber: string }[];
    };
    orderPaymentStatus: string;
  };
  await expect(sheet.locator('[data-return-done]')).toBeVisible();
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

// RX-13: the item editor's matrix generator and colour × size grid. A new
// style gets its sizes × colours generated (SKUs from the style code,
// in-store EAN-13s), then one colour row is bulk-priced and saved. At
// tablet and phone widths the grid scrolls inside its section, never the
// page.
test('retail: generate a colour × size matrix, bulk-price a row, save the grid', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  const ids = await seedCatalog(host, { name: 'Shirts' }, [
    { name: 'Oxford shirt', price: 1499, taxCode: '6205', customTaxRate: 5 },
  ]);
  const itemId = ids['Oxford shirt'];
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, host.email);
  // UI-4b: the product page is read-first; sizes and colours are edited at /edit.
  await openPage(page, host, `/menu/items/${itemId}/edit`);

  const gen = page.locator('[data-variant-generator]');
  await expect(gen).toBeVisible();
  await gen.getByLabel('Style code').fill('OX-1');
  await gen.getByLabel('Values of Colour').fill('White, Blue');
  await gen.getByLabel('Values of Size').fill('S, M, L');
  await expect(gen.getByText('First SKU: OX1-WHITE-S')).toBeVisible();
  await gen.getByRole('button', { name: 'Make variants (6)' }).click();

  const grid = page.locator('[data-variant-grid]');
  await expect(grid).toBeVisible();
  await expect(grid.locator('[data-variant-cell]')).toHaveCount(6);
  await expect(grid.getByText('OX1-BLUE-L')).toBeVisible();

  // Bulk price for the Blue row, then save.
  const blue = grid.locator('[data-matrix-row="Blue"]');
  await blue.getByLabel(/^Price for Blue/).fill('1299');
  await blue.getByLabel(/^MRP for Blue/).fill('1599');
  await blue.getByRole('button', { name: 'Apply to Blue' }).click();
  await expect(blue.getByLabel(/^Price of Blue \/ M/)).toHaveValue(/1,?299/);
  const saved = page.waitForResponse(
    (r) => r.url().includes(`/menu/items/${itemId}/variants`) && r.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: 'Save variants' }).click();
  const res = await saved;
  expect(res.ok()).toBe(true);
  // The saved item as the server stored it (the PUT answers with it).
  const { item } = (await res.json()) as {
    item: {
      styleCode?: string;
      variants: {
        values: Record<string, string>;
        price?: number;
        mrp?: number;
        sku?: string;
        barcode?: string;
      }[];
    };
  };
  expect(item.styleCode).toBe('OX-1');
  expect(item.variants).toHaveLength(6);
  for (const v of item.variants) {
    expect(v.barcode).toMatch(/^20\d{11}$/);
    if (v.values.colour === 'Blue') expect([v.price, v.mrp]).toEqual([1299, 1599]);
    else expect(v.price).toBeUndefined();
  }
  expect(item.variants.map((v) => v.sku).sort()).toContain('OX1-WHITE-M');
  taggedItem = {
    id: itemId!,
    blue: item.variants
      .filter((v) => v.values.colour === 'Blue')
      .map((v) => ({ size: v.values.size!, barcode: v.barcode! })),
  };

  // The grid never pushes the page sideways (tablet, phone).
  for (const width of [800, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, `page overflow at ${width}px`).toBeLessThanOrEqual(0);
  }
  expect(problems).toEqual([]);
});

// RX-14: price tags from the variant grid. The web build has no label
// printer, so the tags go onto an A4 sticker sheet printed from a frame; the
// frame carries exactly the tags asked for: the Blue row's three sizes (the
// White ones set to 0), each with its in-store EAN-13, the MRP "incl. of all
// taxes" and the lower selling price.
test('retail: print price tags from the variant grid onto an A4 sheet', async ({ page }) => {
  test.setTimeout(120_000);
  expect(taggedItem, 'the grid test saved its variants').not.toBeNull();
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);
  await openPage(page, host, `/menu/items/${taggedItem!.id}`);
  await page.locator('[data-print-tags-open]').click();

  const form = page.locator('[data-print-tags]');
  await expect(form).toBeVisible();
  await expect(form.locator('[data-tag-row]')).toHaveCount(6);
  for (const size of ['S', 'M', 'L']) await form.getByLabel(`Tags for White / ${size}`).fill('0');
  await expect(form.getByText('Tags: 3 · sheets: 1')).toBeVisible();
  await expect(form.locator('[data-tag-preview]')).toBeVisible();
  await form.getByLabel('Sticker sheet').click();
  await page.getByRole('option', { name: /^24 per sheet/ }).click();
  await form.getByRole('button', { name: 'Print' }).click();

  const frame = page.locator('iframe[data-tag-sheet]');
  await expect(frame).toHaveCount(1);
  const doc = await frame.evaluate((f) => (f as HTMLIFrameElement).srcdoc);
  expect(doc).toContain('@page{size:A4;margin:0}');
  for (const v of taggedItem!.blue) expect(doc).toContain(`data-value="${v.barcode}"`);
  expect(doc.match(/data-format="ean13"/g)).toHaveLength(3);
  expect(doc.match(/MRP Rs\. 1,599\.00/g)).toHaveLength(3);
  expect(doc).toContain('(Incl. of all taxes)');
  expect(doc).toContain('Our price Rs. 1,299.00');
  expect(doc).not.toContain('OX1-WHITE');
  // 24-up stickers: one page, three cells.
  expect(doc.match(/width="63.5" height="33.9"/g)).toHaveLength(3);
  expect(problems).toEqual([]);
});
