import { test } from '@playwright/test';
import type { Owner } from '../e2e/catalog-fixtures';
import { expectNoA11yViolations, grantFeatures } from '../e2e/support';
import {
  expect,
  goldenOwner,
  openPage,
  seedCatalog,
  signInAs,
  watchConsole,
} from './golden-fixtures';

// RX-48 golden-retail (web): store credit and gift vouchers in the browser
// over the real API. One retail shop, clicked from sign-in.
//
// 1. Finance › Gift vouchers & store credit: sell a ₹500 voucher by UPI; its
//    code is shown once (and printed); the liability shows ₹500.
// 2. Through the API: a counter sale pays ₹300 of a kurta with that code
//    (the rest in UPI); the list then shows ₹200 left.
// 3. Customers: open the customer, top up ₹1,000 store credit by UPI from
//    their profile; the balance shows; the Store credit tab lists them.

test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
let host: Owner;
let kurtaId = '';
const customerName = `Asha Retail ${run}`;
const key = () => `golden-sv-${Date.now()}-${Math.random().toString(36).slice(2)}`;
// UI-4c: tables show whole rupees, paise only where an amount has them.
const inr = (n: number) => {
  const d = Number.isInteger(n) ? 0 : 2;
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner(`sv-${run}`, 'retail', `QA Golden Stored Value ${run}`);
  await grantFeatures(host.business.id, ['menu']);
  const ids = await seedCatalog(host, { name: 'Ethnic', requiresKitchen: false }, [
    { name: 'Cotton kurta', price: 1000 },
  ]);
  kurtaId = ids['Cotton kurta'] ?? '';
  await host.call('POST', `/api/v1/business/${host.business.id}/customers`, {
    name: customerName,
    phone: `98111${String(Date.now()).slice(-5)}`,
  });
});

test('gift voucher: sold with its code shown once, spent in part at the till', async ({ page }) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);

  await openPage(page, host, '/stored-value');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Gift vouchers & store credit' }),
  ).toBeVisible();
  await expectNoA11yViolations(page);

  await page.locator('[data-sell-voucher]').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Value').fill('500');
  await dialog.getByRole('radio', { name: 'UPI' }).click();
  await dialog.getByLabel('Reference (optional)').fill('556677889900');
  await expectNoA11yViolations(page);
  await dialog.locator('[data-issue-submit]').click();
  const panel = dialog.locator('[data-voucher-code-panel]');
  await expect(panel).toBeVisible();
  await expect(panel.getByText('Shown once')).toBeVisible();
  const code = (await panel.locator('[data-issued-code]').innerText()).trim();
  expect(code).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  await expect(panel.getByText('GV-0001').first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'GV-0001' })).toContainText(inr(500));

  // 2. A counter sale spends ₹300 of it (the till's own tender path).
  const biz = `/api/v1/business/${host.business.id}`;
  const quote = await host.call<{ pricing: { total: number } }>('POST', `${biz}/orders/quote`, {
    orderType: 'counter',
    items: [{ menuItemId: kurtaId, name: 'Cotton kurta', quantity: 1, basePrice: 1000 }],
  });
  const total = Number(quote.pricing.total);
  const sale = await host.call<{ order: { paymentStatus: string } }>('POST', `${biz}/orders`, {
    orderType: 'counter',
    items: [{ menuItemId: kurtaId, name: 'Cotton kurta', quantity: 1, basePrice: 1000 }],
    settle: {
      payments: [
        { method: 'gift_voucher', amount: 300, voucherCode: code },
        { method: 'upi', amount: total - 300 },
      ],
    },
    idempotencyKey: key(),
  });
  expect(sale.order.paymentStatus).toBe('paid');
  await page.reload();
  const row = page.getByRole('row').filter({ hasText: 'GV-0001' });
  await expect(row).toContainText(inr(200));
  await expect(page.getByText(inr(200)).first()).toBeVisible();

  expect(problems).toEqual([]);
});

test('store credit: a top-up from the customer profile', async ({ page }) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);

  await openPage(page, host, '/customers');
  // The customer book (the "Who comes back" charts carry their own data tables).
  await page
    .getByRole('table', { name: 'Customers' })
    .getByRole('link', { name: new RegExp(`^${customerName}`) })
    .click();
  const sheet = page.getByRole('dialog', { name: customerName });
  const section = sheet.locator('[data-customer-store-credit]');
  await expect(section).toBeVisible();
  await section.locator('[data-wallet-top-up-open]').click();
  const topUp = page.getByRole('dialog', { name: new RegExp('store credit') }).last();
  await topUp.getByLabel('Amount').fill('1000');
  await topUp.getByRole('radio', { name: 'UPI' }).click();
  await topUp.getByLabel('Reference (optional)').fill('112233445566');
  await expectNoA11yViolations(page);
  await topUp.getByRole('button', { name: 'Add store credit' }).click();
  await expect(section.locator('[data-customer-wallet-balance]')).toContainText(inr(1000));

  await openPage(page, host, '/stored-value?tab=wallets');
  await expect(page.getByRole('link', { name: 'Store credit', exact: true })).toBeVisible();
  // UI-4c: a shared DataTable row: the name is the link, the balance its own cell.
  await expect(page.getByRole('row').filter({ hasText: customerName })).toContainText(inr(1000));

  expect(problems).toEqual([]);
});
