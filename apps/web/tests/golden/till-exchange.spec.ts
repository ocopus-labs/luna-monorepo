import { test, type Page, type Response } from '@playwright/test';
import { member, type Owner } from '../e2e/catalog-fixtures';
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

// QA-F2 (QA click-through 2026-10-27, Till POS-1/2/3/7): the exchange credit
// flow and the STAFF discount cap at a retail till, over the real API.
//
// 1. A paid counter sale (API) comes back at the till's Return as exchange
//    credit. The invoice field's example is in the store's own series. The
//    sheet shows the short credit number; "Start exchange sale" closes the
//    sheet and the till holds the credit (no `?credit=` in the address).
//    Pay now has it applied already; the rest is paid in cash.
// 2. A later sale pays with what is left, typed as the slip's short number
//    in lower case (POS-1): the server resolves it within the business.
// 3. A cashier (STAFF, 20 % cap) gives a 30 % line discount on a phone: the
//    till says it's over the limit, "Set to 20%" makes it 20 % on the line
//    (no bill discount on top) and the bill prices again.

test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
const PREFIX = 'QAF';
let host: Owner;
let cashier: { email: string };
let invoiceNumber = '';
let ids: Record<string, string> = {};
const paise = (n: number) => Math.round(n * 100);
const key = () => `golden-f2-${Date.now()}-${Math.random().toString(36).slice(2)}`;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner(`f2-${run}`, 'retail', `QA Golden Exchange ${run}`);
  const biz = `/api/v1/business/${host.business.id}`;
  await host.call('PUT', `${biz}/tax/settings`, {
    enabled: true,
    regime: 'gst_india',
    regionCode: '27',
    defaultTaxRate: 5,
    invoicePrefix: PREFIX,
    pricesIncludeTax: true,
  });
  ids = await seedCatalog(host, { name: 'Menswear' }, [
    { name: 'Oxford shirt', price: 1799, taxCode: '6205', customTaxRate: 5 },
    { name: 'Leather belt', price: 500, taxCode: '4203', customTaxRate: 5 },
  ]);
  await host.call('POST', `${biz}/cash-drawer/open`, { openingAmount: 1000 });
  const sale = await host.call<{ order: { id: string; paymentStatus: string } }>(
    'POST',
    `${biz}/orders`,
    {
      orderType: 'counter',
      items: [
        { menuItemId: ids['Oxford shirt'], name: 'Oxford shirt', quantity: 1, basePrice: 1799 },
      ],
      settle: { payments: [{ method: 'cash', amount: 1799, cashReceived: 1799 }] },
      idempotencyKey: key(),
    },
  );
  expect(sale.order.paymentStatus).toBe('paid');
  const order = (await serverOrder(host, sale.order.id)) as unknown as { invoiceNumber: string };
  invoiceNumber = order.invoiceNumber;
  expect(invoiceNumber).toMatch(new RegExp(`^${PREFIX}\\d{4}/\\d{6}$`));
  cashier = await member(host, `f2c-${run}`, 'staff');
});

test.beforeEach(async ({ page }) => {
  // Receipts print through window.print; headless has no printer.
  await page.addInitScript(() => {
    window.print = () => {};
  });
});

async function openReturn(page: Page) {
  const rail = page.getByRole('button', { name: 'Return', exact: true }).first();
  if (!(await rail.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: 'Open menu' }).first().click();
  }
  await page.getByRole('button', { name: 'Return', exact: true }).first().click();
}

async function addByName(page: Page, name: string) {
  const search = page.getByRole('searchbox', { name: 'Search products' });
  await search.fill(name);
  await search.press('Enter');
  await expect(search).toHaveValue('');
}

test('exchange: credit from the till Return, applied on Start exchange sale, then spent by its short number', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const problems = watchConsole(page);
  const biz = `/api/v1/business/${host.business.id}`;
  const quoteAfterIssue: number[] = [];
  let issued = false;
  page.on('response', (r: Response) => {
    if (issued && /\/returns\/quote$/.test(new URL(r.url()).pathname))
      quoteAfterIssue.push(r.status());
  });
  await page.setViewportSize({ width: 800, height: 1280 });
  await signInAs(page, host.email);
  await openPage(page, host, '/pos');
  await expect(page.getByRole('searchbox', { name: 'Search products' })).toBeVisible();

  // 1. Return → exchange credit.
  await openReturn(page);
  const sheet = page.locator('[data-return-sheet]');
  await expect(sheet).toBeVisible();
  const invoiceField = sheet.getByRole('textbox', { name: 'Invoice number' });
  // POS-7: the example is in this store's series, not "INV…".
  await expect(invoiceField).toHaveAttribute(
    'placeholder',
    new RegExp(`^e\\.g\\. ${PREFIX}\\d{4}/000123$`),
  );
  await invoiceField.fill(invoiceNumber);
  await invoiceField.press('Enter');
  await sheet.getByRole('button', { name: 'Return everything' }).click();
  await sheet.getByRole('radio', { name: 'Exchange credit' }).click();
  await expect(sheet.locator('[data-return-total]')).toContainText('1,799');
  await sheet.locator('[data-return-review]').click();
  const posted = page.waitForResponse(
    (r: Response) =>
      r.request().method() === 'POST' && /\/returns$/.test(new URL(r.url()).pathname),
  );
  await sheet.locator('[data-return-confirm]').click();
  const ret = (await (await posted).json()) as {
    salesReturn: { id: string; creditBalance: string };
  };
  issued = true;
  const creditId = ret.salesReturn.id;
  const short = creditId.replace(/-/g, '').slice(0, 8).toUpperCase();
  const panel = page.locator('[data-return-credit]');
  await expect(panel).toContainText(short);
  await expect(panel.locator('[data-credit-balance]')).toContainText('1,799.00');

  // POS-2: Start exchange sale closes the sheet, the till holds the credit.
  await panel.locator('[data-start-exchange]').click();
  await expect(panel).toBeHidden();
  await expect(sheet).toBeHidden();
  expect(new URL(page.url()).searchParams.has('credit')).toBe(false);

  // 2. The exchange sale: Oxford shirt + belt (₹2,299), the credit is on already.
  await addByName(page, 'Oxford shirt');
  await addByName(page, 'Leather belt');
  const ticket = page.getByRole('complementary', { name: 'Order' });
  await expect
    .poll(async () => rupees(await ticket.locator('[data-quote-total]').innerText()))
    .toBe(2299);
  await ticket.getByRole('button', { name: /^Pay now/ }).click();
  const pay = page.getByRole('region', { name: 'Pay now' });
  await expect(pay.locator('[data-credit-applied]')).toContainText(short);
  await expect(pay.locator('[data-counter-total]')).toContainText('500.00');
  await pay.getByRole('button', { name: 'Exact', exact: true }).click();
  const created = page.waitForResponse(
    (r: Response) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await pay.locator('[data-counter-pay-submit]').click();
  const sale = (await (await created).json()) as { order: { id: string } };
  await expect(page.getByRole('region', { name: 'Paid' })).toBeVisible();
  const first = (await serverOrder(host, sale.order.id)) as unknown as {
    paymentStatus: string;
    payments: { method: string; amount: string | number }[];
  };
  expect(first.paymentStatus).toBe('paid');
  expect(first.payments.map((p) => [p.method, paise(Number(p.amount))]).sort()).toEqual([
    ['cash', paise(500)],
    ['return_credit', paise(1799)],
  ]);
  // POS-7: nothing priced the returned lines again after the return.
  expect(quoteAfterIssue.filter((s) => s >= 400)).toEqual([]);

  // The credit is spent, and the API finds it by the short number too.
  const credit = await host.call<{ creditBalance: number }>(
    'GET',
    `${biz}/returns/credits/${short}`,
  );
  expect(credit.creditBalance).toBe(0);

  expect(problems).toEqual([]);
});

test('POS-1: the slip short number (lower case) finds the credit and pays at the till', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  const biz = `/api/v1/business/${host.business.id}`;
  // A second exchange credit, issued through the API: ₹500 for the belt.
  const sale = await host.call<{ order: { id: string } }>('POST', `${biz}/orders`, {
    orderType: 'counter',
    items: [{ menuItemId: ids['Leather belt'], name: 'Leather belt', quantity: 1, basePrice: 500 }],
    settle: { payments: [{ method: 'cash', amount: 500, cashReceived: 500 }] },
    idempotencyKey: key(),
  });
  const returnable = await host.call<{ lines: { orderLineId: string; returnableQty: number }[] }>(
    'GET',
    `${biz}/returns/returnable/${sale.order.id}`,
  );
  const ret = await host.call<{ salesReturn: { id: string } }>('POST', `${biz}/returns`, {
    orderId: sale.order.id,
    lines: returnable.lines.map((l) => ({ orderLineId: l.orderLineId, qty: l.returnableQty })),
    refundMethod: 'exchange_credit',
    idempotencyKey: key(),
  });
  const short = ret.salesReturn.id.replace(/-/g, '').slice(0, 8).toUpperCase();

  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAs(page, host.email);
  await openPage(page, host, '/pos');
  await addByName(page, 'Oxford shirt');
  const ticket = page.getByRole('complementary', { name: 'Order' });
  await ticket.getByRole('button', { name: /^Pay now/ }).click();
  const pay = page.getByRole('region', { name: 'Pay now' });
  await pay.locator('[data-credit-open]').click();
  await pay.locator('[data-credit-input]').fill(short.toLowerCase());
  await pay.getByRole('button', { name: 'Check', exact: true }).click();
  await expect(pay.locator('[data-credit-found] [data-credit-balance]')).toContainText('500.00');
  await pay.locator('[data-credit-apply]').click();
  await expect(pay.locator('[data-credit-applied]')).toContainText(short);
  await expect(pay.locator('[data-counter-total]')).toContainText('1,299.00');
  await pay.getByRole('button', { name: 'Exact', exact: true }).click();
  const created = page.waitForResponse(
    (r: Response) => r.request().method() === 'POST' && /\/orders$/.test(new URL(r.url()).pathname),
  );
  await pay.locator('[data-counter-pay-submit]').click();
  const body = (await (await created).json()) as { order: { id: string } };
  await expect(page.getByRole('region', { name: 'Paid' })).toBeVisible();
  const order = (await serverOrder(host, body.order.id)) as unknown as {
    payments: { method: string; amount: string | number }[];
  };
  expect(order.payments.map((p) => [p.method, paise(Number(p.amount))]).sort()).toEqual([
    ['cash', paise(1299)],
    ['return_credit', paise(500)],
  ]);
  const left = await host.call<{ creditBalance: number }>('GET', `${biz}/returns/credits/${short}`);
  expect(left.creditBalance).toBe(0);
  expect(problems).toEqual([]);
});

test('POS-3: a cashier over the 20 % cap taps "Set to 20%": the line becomes 20 % and the bill prices', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  const quotes: number[] = [];
  page.on('response', (r: Response) => {
    if (/\/orders\/quote$/.test(new URL(r.url()).pathname)) quotes.push(r.status());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, cashier.email);
  await openPage(page, host, '/pos');
  await addByName(page, 'Oxford shirt');
  const order = page.getByRole('dialog', { name: 'Order' });
  if (!(await order.isVisible().catch(() => false))) {
    await page
      .getByRole('button', { name: /view order/i })
      .first()
      .click();
  }
  await expect(order).toBeVisible();
  if (
    !(await order
      .locator('[data-line-discount-button]')
      .isVisible()
      .catch(() => false))
  ) {
    await order
      .getByRole('button', { name: /Oxford shirt/ })
      .first()
      .click();
  }
  await order.locator('[data-line-discount-button]').click();
  const dialog = page.getByRole('dialog', { name: /Discount on Oxford shirt/i });
  await dialog.getByRole('textbox').first().fill('30');
  await dialog.locator('form').evaluate((f: HTMLFormElement) => f.requestSubmit());
  await expect(page.getByText('This discount is over your limit.')).toBeVisible();
  await expect.poll(() => quotes.includes(403)).toBe(true);

  quotes.length = 0;
  await page.getByRole('button', { name: 'Set to 20%' }).click();
  await expect(page.getByText('This discount is over your limit.')).toBeHidden();
  // 20 % of ₹1,799 is ₹359.80 off the line; no bill discount on top.
  await expect(order.locator('[data-line-discount]')).toContainText('359.80');
  await expect
    .poll(async () => rupees(await order.locator('[data-quote-total]').innerText()))
    .toBe(1439.2);
  expect(quotes.filter((s) => s >= 400)).toEqual([]);
  expect(problems).toEqual([]);
});
