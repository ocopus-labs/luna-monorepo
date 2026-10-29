import { expect, test, type Page } from '@playwright/test';
import type { Owner } from './catalog-fixtures';
import { PASSWORD, expectNoA11yViolations, passConsent, settle } from './support';
import { teamMember, teamOwner, type TeamMemberFixture } from './team-fixtures';
import { fin } from './finance-fixtures';
import { enableExpenses } from './expense-fixtures';
import {
  BUYER_GSTIN,
  backdateSale,
  gstSale,
  istKey,
  lastMonthNoon,
  refundUpi,
  registerForGst,
  registeredBuyer,
  seedGstMenu,
  type GstMenu,
} from './gst-fixtures';

/**
 * Finance phase C (finance-brief §8.3): the GST month equals the server's
 * return (a discount + service-charge order at its post-discount taxable
 * value, last month's sale refunded this month as this month's credit note),
 * the accountant reads it without tax settings and downloads every export,
 * a month with more credited than invoiced reads "Adjustment carried
 * forward", a non-GST business gets the explainer, STAFF get nothing,
 * accounting files generate for one day and download again, and the old
 * paths redirect.
 */
test.describe.configure({ mode: 'serial' });

let host: Owner;
let menu: GstMenu;
let neha: TeamMemberFixture;
let priya: TeamMemberFixture;
let discounted: { pricing: Record<string, number> };

test.beforeAll(async () => {
  test.setTimeout(300_000);
  host = await teamOwner('e2e-gst', 'Masala Junction', 'Asha Kulkarni');
  // Before any API call on the business: the grant is a direct DB write, and
  // the API caches the business's feature set (biz-features) on first use,
  // so granted later it stays invisible (Expenses missing on Exports) until
  // that cache expires.
  await enableExpenses(host);
  await registerForGst(host);
  menu = await seedGstMenu(host);
  neha = await teamMember(host, 'e2e-gst-neha', 'accountant', 'Neha Gupta');
  priya = await teamMember(host, 'e2e-gst-priya', 'staff', 'Priya Sharma');

  // This month: a discounted order with service charge, a mixed-rate order,
  // and a B2B invoice to a registered buyer.
  discounted = await gstSale(
    host,
    [{ menuItemId: menu.thali, name: 'Veg thali', quantity: 4, basePrice: 280 }],
    // Dine-in: only a dine-in bill carries the service charge (QA P0-4).
    { discount: { type: 'fixed', value: 120 }, orderType: 'dine_in' },
  );
  await gstSale(host, [
    { menuItemId: menu.biryani, name: 'Hyderabadi biryani', quantity: 1, basePrice: 360 },
    { menuItemId: menu.cola, name: 'Cola (bottled)', quantity: 2, basePrice: 60 },
  ]);
  const buyer = await registeredBuyer(host, 'Acme Foods LLP');
  await gstSale(
    host,
    [{ menuItemId: menu.thali, name: 'Veg thali', quantity: 10, basePrice: 280 }],
    { customerId: buyer },
  );
  // Last month's sale, refunded today: a credit note this month.
  const old = await gstSale(host, [
    { menuItemId: menu.biryani, name: 'Hyderabadi biryani', quantity: 2, basePrice: 360 },
  ]);
  await backdateSale(old.orderId, old.paymentId, lastMonthNoon());
  await refundUpi(host, old.paymentId, Math.round((old.total / 2) * 100) / 100);
});

async function login(page: Page, email: string) {
  test.setTimeout(300_000);
  for (let attempt = 0; ; attempt++) {
    await page.goto('/login');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    const ok = await page
      .waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000 })
      .then(() => true)
      .catch(() => false);
    if (ok) break;
    if (attempt >= 5) throw new Error(`Could not sign in as ${email}`);
    await page.waitForTimeout(20_000);
  }
  await passConsent(page);
}

const inr = (n: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })
    .format(n)
    .replace(/^-/, '−');

test('accountant: the GST month equals the server return, with no tax-settings request', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await login(page, neha.email);
  await page.goto(`${host.business.base}/gst`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'GST', level: 1 })).toBeVisible();

  const month = istKey().slice(0, 7);
  const r = await neha.call<{
    summary: {
      netTaxLiability: number;
      totalTaxableValue: number;
      orderCount: number;
      creditNotes: { count: number; totalTax: number };
      supplies: { b2b: { invoiceCount: number } };
    };
  }>('GET', `${fin(host)}/tax/gst-summary?from=${month}-01&to=${istKey()}`);
  const s = r.summary;
  expect(s.orderCount).toBe(3);
  expect(s.creditNotes.count).toBe(1);
  expect(s.supplies.b2b.invoiceCount).toBe(1);

  // The discounted order: taxable = subtotal − discount + service charge.
  const p = discounted.pricing;
  expect(p.discountAmount).toBe(120);
  expect(p.serviceCharge).toBeGreaterThan(0);
  // UI-4c: the figures are the shared KpiGrid at the top of the page.
  const strip = page.getByRole('main');
  await expect(strip.getByText('Net GST payable').first()).toBeVisible();
  // The summary's lead and the ledger's Net row both carry it; the row is visible text.
  await expect(
    page.getByRole('row', { name: 'Net' }).getByText(inr(s.netTaxLiability), { exact: true }),
  ).toBeVisible();

  const ledger = page.getByRole('table', { name: 'Invoices, credit notes and net tax' });
  await expect(ledger.getByRole('cell', { name: inr(s.totalTaxableValue) })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Credit notes' })).toBeVisible();
  await expect(
    page.getByRole('table', { name: 'Credit notes, dated when refunded' }),
  ).toBeVisible();
  // FIN-FR-47: the accountant never needs tax settings.
  expect(requests.some((u) => u.includes('/tax/settings'))).toBe(false);
  // No Tax settings link for the accountant.
  await expect(page.getByRole('link', { name: 'Tax settings' })).toHaveCount(0);
  await expectNoA11yViolations(page);

  // The CSV carries the credit notes and the net liability, and the buyer's GSTIN.
  const href = await page.getByRole('link', { name: 'Export CSV' }).getAttribute('href');
  expect(href).toContain('/tax/export?');
  const csv = await page.request.get(href!);
  expect(csv.status()).toBe(200);
  expect(csv.headers()['content-disposition']).toMatch(/tax-return-\d{4}-\d{2}-01-to-/);
  const body = await csv.text();
  expect(body).toContain('Credit Notes (refunds)');
  expect(body).toContain(`Net Tax Liability,${s.netTaxLiability}`);
  expect(body).toContain(BUYER_GSTIN);
});

test('accountant downloads every export; a one-day accounting file downloads twice', async ({
  page,
}) => {
  await login(page, neha.email);
  await page.goto(`${host.business.base}/exports`);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Exports', level: 1 })).toBeVisible();
  for (const name of ['GST return', 'Payments', 'Expenses', 'Accounting software']) {
    await expect(page.getByRole('region', { name })).toBeVisible();
  }
  for (const section of ['Payments', 'GST return']) {
    const href = await page
      .getByRole('region', { name: section })
      .getByRole('link', { name: 'Download CSV' })
      .getAttribute('href');
    expect((await page.request.get(href!)).status()).toBe(200);
  }

  // One day (today): pick custom dates, generate, then download twice.
  const acc = page.getByRole('region', { name: 'Accounting software' });
  // The page is server-rendered: retry the open until hydration has run.
  await expect(async () => {
    await acc.getByRole('button', { name: /^Period/ }).click();
    await expect(page.getByRole('option', { name: 'Custom dates' })).toBeVisible({
      timeout: 1500,
    });
  }).toPass({ timeout: 20_000 });
  await page.getByRole('option', { name: 'Custom dates' }).click();
  await acc.locator('input[name="acc-from"]').fill(istKey());
  await acc.locator('input[name="acc-to"]').fill(istKey());
  await acc.locator('input[name="acc-to"]').dispatchEvent('change');
  await acc.getByRole('button', { name: 'Generate' }).click();
  await expect(acc.getByText(/is ready: \d+ records?/)).toBeVisible();
  // UI-4c: the history is the shared DataTable (row 0 is the header).
  const row = page.getByRole('table', { name: 'Recent accounting files' }).getByRole('row').nth(1);
  await expect(row.getByText('Ready')).toBeVisible();
  const file = await row.getByRole('link', { name: /^Download/ }).getAttribute('href');
  const first = await page.request.get(file!);
  const second = await page.request.get(file!);
  expect(first.status()).toBe(200);
  expect(second.status()).toBe(200);
  expect(await second.text()).toContain('<ENVELOPE>');
  await page.reload();
  await settle(page);
  await expect(
    page
      .getByRole('table', { name: 'Recent accounting files' })
      .getByRole('row')
      .nth(1)
      .getByText('Downloaded 2 times'),
  ).toBeVisible();
  await expectNoA11yViolations(page);
});

test('more credited than invoiced reads "Adjustment carried forward"', async ({ page }) => {
  const quiet = await teamOwner('e2e-gst-quiet', 'Chai Point', 'Meera Iyer');
  await registerForGst(quiet);
  const qm = await seedGstMenu(quiet);
  const old = await gstSale(quiet, [
    { menuItemId: qm.thali, name: 'Veg thali', quantity: 2, basePrice: 280 },
  ]);
  await backdateSale(old.orderId, old.paymentId, lastMonthNoon());
  await refundUpi(quiet, old.paymentId, old.total);

  await login(page, quiet.email);
  await page.goto(`${quiet.business.base}/gst`);
  await settle(page);
  // UI-4c: the figures are the shared KpiGrid at the top of the page.
  const strip = page.getByRole('main');
  await expect(strip.getByText('Adjustment carried forward')).toBeVisible();
  await expect(strip.getByText(/reduces next month’s liability/)).toBeVisible();
});

test('a business not on GST gets the explainer; STAFF get no GST at all', async ({ page }) => {
  const plain = await teamOwner('e2e-gst-plain', 'Udupi Corner', 'Ravi Rao');
  await login(page, plain.email);
  await page.goto(`${plain.business.base}/gst`);
  await settle(page);
  await expect(page.getByText('GST is for GST-registered businesses')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Set up GST' })).toBeVisible();
  // No GST nav entry for a business not on GST.
  await expect(page.getByRole('link', { name: 'GST', exact: true })).toHaveCount(0);

  const staff = await page.context().browser()!.newContext();
  const sp = await staff.newPage();
  await login(sp, priya.email);
  await sp.goto(`${host.business.base}/gst`);
  await settle(sp);
  await expect(sp.getByText('Your role can’t see GST')).toBeVisible();
  await expect(sp.getByRole('link', { name: 'GST', exact: true })).toHaveCount(0);
  await expect(sp.getByRole('link', { name: 'Exports', exact: true })).toHaveCount(0);
  await staff.close();
});

test('owner: GST and Exports in the nav; old paths redirect', async ({ page }) => {
  await login(page, host.email);
  await page.goto(`${host.business.base}/dashboard`);
  await settle(page);
  await expect(page.getByRole('link', { name: 'GST', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Exports', exact: true }).first()).toBeVisible();

  for (const [from, to] of [
    ['/dashboard/reports/gst?month=2026-09', '/gst?month=2026-09'],
    ['/settings/tax/export', '/exports'],
    ['/settings/accounting', '/exports'],
  ] as const) {
    const res = await page.request.get(`${host.business.base}${from}`, { maxRedirects: 0 });
    expect(res.status()).toBe(308);
    expect(res.headers().location).toBe(`${host.business.base}${to}`);
  }
  await page.goto(`${host.business.base}/gst`);
  await settle(page);
  await expect(page.getByRole('link', { name: 'Tax settings' })).toBeVisible();
});
