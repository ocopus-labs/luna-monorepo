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

// RX-31 golden-erp (web): receivables on account in the browser over the
// real API. One retail shop.
//
// 1. Through the API: a customer, credit terms (₹5,000, 15 days) and a
//    counter sale put on their account (the instant sale's `on_account`
//    tender): invoiced, settled, a receivable.
// 2. Finance › Receivables lists the customer with the bill's balance and
//    the ageing (not due yet).
// 3. Their account: the balance, the credit left, the bill still owed and
//    the statement; "Receive payment" records a UPI receipt for the whole
//    balance (CR-0001), after which nothing is owed and the statement
//    closes at zero.

test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
let host: Owner;
let customerId = '';
let total = 0;
const key = () => `golden-recv-${Date.now()}-${Math.random().toString(36).slice(2)}`;
// UI-4c: tables show whole rupees, paise only where an amount has them.
const inr = (n: number) => {
  const d = Number.isInteger(n) ? 0 : 2;
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner(`recv-${run}`, 'retail', `QA Golden Receivables ${run}`);
  const biz = `/api/v1/business/${host.business.id}`;
  await grantFeatures(host.business.id, ['menu']);
  const ids = await seedCatalog(host, { name: 'Ethnic', requiresKitchen: false }, [
    { name: 'Cotton kurta', price: 1000 },
  ]);
  const created = await host.call<{ customer?: { id: string }; id?: string }>(
    'POST',
    `${biz}/customers`,
    { name: `Kavya Stores ${run}`, phone: `98765${String(Date.now()).slice(-5)}` },
  );
  customerId = created.customer?.id ?? created.id ?? '';
  expect(customerId).toBeTruthy();
  await host.call('PATCH', `${biz}/receivables/customers/${customerId}/credit`, {
    creditLimit: 5000,
    creditDays: 15,
  });
  const quote = await host.call<{ pricing: { total: number } }>('POST', `${biz}/orders/quote`, {
    orderType: 'counter',
    items: [
      { menuItemId: ids['Cotton kurta'], name: 'Cotton kurta', quantity: 1, basePrice: 1000 },
    ],
  });
  total = Number(quote.pricing.total);
  const sale = await host.call<{ order: { paymentStatus: string } }>('POST', `${biz}/orders`, {
    orderType: 'counter',
    customerId,
    items: [
      { menuItemId: ids['Cotton kurta'], name: 'Cotton kurta', quantity: 1, basePrice: 1000 },
    ],
    settle: { payments: [{ method: 'on_account', amount: total }] },
    idempotencyKey: key(),
  });
  expect(sale.order.paymentStatus).toBe('paid');
});

test('receivables: the bill on account is listed, then a receipt clears it', async ({ page }) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);

  // 2. Finance › Receivables.
  await openPage(page, host, '/receivables');
  await expect(page.getByRole('heading', { level: 1, name: 'Receivables' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: `Kavya Stores ${run}` });
  await expect(row).toContainText(inr(total));
  await expectNoA11yViolations(page);

  // 3. Their account.
  await row.getByRole('link', { name: `Kavya Stores ${run}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Kavya Stores ${run}` })).toBeVisible();
  // UI-4c: a compact figure also carries its exact amount for screen readers.
  await expect(page.getByText(inr(5000 - total), { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('table', { name: 'Bills still owed' })).toContainText(inr(total));
  await expectNoA11yViolations(page);

  await page.locator('[data-receive-open]').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Amount').fill(String(total));
  await dialog.getByLabel('Reference (UTR or cheque number)').fill('123456789012');
  await expectNoA11yViolations(page);
  await dialog.getByRole('button', { name: 'Record payment' }).click();
  await expect(page.getByText('CR-0001 recorded')).toBeVisible();
  await expect(page.getByText('Nothing owed on any bill.')).toBeVisible();
  const statement = page.getByRole('table', { name: 'Statement' });
  await expect(statement).toContainText('Bill on account');
  await expect(statement).toContainText('Payment received');
  await expect(statement.getByRole('row').last()).toContainText(inr(0));

  expect(problems).toEqual([]);
});
