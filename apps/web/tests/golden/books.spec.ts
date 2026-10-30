import { mkdirSync } from 'node:fs';
import { test, type Page } from '@playwright/test';
import pg from 'pg';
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

// RX-30 golden-erp (web): Finance › Books in the browser over the real API
// and the real ledger projector. One GST-registered retail shop on Pro with
// Books on.
//
// 1. A sale through the API (a counter order for a 5 % kurta, paid by UPI):
//    the order is invoiced and both its documents (invoice, receipt) reach
//    the accounting outbox; the projector (every 15 s) posts them.
// 2. Day book: the sales invoice and its receipt are there for today, with
//    the invoice's lines (Debtors, Sales @ 5 %, output CGST/SGST) and a link
//    to the order.
// 3. Trial balance: "Balanced", debits = credits = the server's totals.
// 4. Profit and loss: Sales @ 5 % shows the sale's taxable value; the net
//    profit equals it (no expenses).
// 5. RX-32 Export to Tally: the file for this month downloads as XML with the
//    sale's Sales voucher (GSTIN of the shop, walk-in party) and its
//    receipt, the history lists it, and the export is audited.
//
// Screenshots at 390/800/1280 go to RX30_SHOTS (unset: none).

test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.RX30_SHOTS ?? '';
const WIDTHS = [390, 800, 1280] as const;
const run = Date.now().toString(36);

let host: Owner;
let orderId = '';
let invoiceNumber = '';
let taxable = 0;
let total = 0;

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('golden books writes only to pos_test');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const key = () => `golden-books-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const text = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();
// UI-4c: Books tables show paise only where an amount has them.
const inr = (n: number) => {
  const d = Number.isInteger(n) ? 0 : 2;
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
};

/** Step 3: the trial balance balances, its totals row carries the sale, the CSV is audited. */
async function checkTrialBalance(page: Page, total: number) {
  await page.getByRole('link', { name: 'Trial balance' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Trial balance' })).toBeVisible();
  await expect(page.locator('[data-balanced="yes"]')).toContainText('Balanced');
  // UI-4c: the totals row (debit and credit) carries the same figure twice.
  const totals = text(
    await page.locator('tr', { has: page.locator('[data-tb-total]') }).textContent(),
  );
  // UPI clearing (Dr) = sales + output tax (Cr)
  expect(totals.split(inr(total)).length - 1).toBe(2);
  await expectNoA11yViolations(page);
  await shots(page, 'trial-balance');
  // The CSV downloads and the export is audited (who, as of when; never rows).
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(
    /^trial-balance-INR-\d{4}-\d{2}-\d{2}\.csv$/,
  );
  await expect
    .poll(() =>
      db(async (c) => {
        const r = await c.query<{ details: { rows: number; filters?: { currency?: string } } }>(
          `select details from audit_logs where business_id = $1 and action = 'finance.ledger_trial_balance.export'`,
          [host.business.id],
        );
        return r.rows.map((x) => x.details.filters?.currency ?? null);
      }),
    )
    .toEqual(['INR']);
}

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

test.beforeAll(async () => {
  test.setTimeout(240_000);
  host = await goldenOwner(`books-${run}`, 'retail', `QA Golden Books ${run}`);
  const biz = `/api/v1/business/${host.business.id}`;
  // Test-only: Pro for this business (comp grant), Books switched on.
  await db(async (c) => {
    await c.query(
      `insert into business_feature_grants (id, business_id, slug, source, expires_at, created_by, updated_at)
       values (gen_random_uuid(), $1, 'tier:PRO', 'comp', now() + interval '30 days', 'test:golden-books', now())
       on conflict do nothing`,
      [host.business.id],
    );
  });
  await grantFeatures(host.business.id, ['menu', 'accounting-ledgers']);
  await host.call('PUT', `${biz}/tax/settings`, {
    enabled: true,
    regime: 'gst_india',
    registrationNumber: '27AAACR5055K1Z7',
    legalName: 'QA Golden Books',
    regionCode: '27',
    regionName: 'Maharashtra',
    defaultTaxRate: 5,
    invoicePrefix: 'GB',
    financialYearStart: 4,
    gstConfig: { placeOfSupply: '27', compositionScheme: false },
  });
  const ids = await seedCatalog(host, { name: 'Ethnic', requiresKitchen: false }, [
    { name: 'Cotton kurta', price: 1000, taxCode: '6211', customTaxRate: 5 },
  ]);

  // 1. The sale: a counter order paid in full by UPI (invoiced by the payment).
  const created = await host.call<{ order: { id: string } }>('POST', `${biz}/orders`, {
    orderType: 'counter',
    items: [
      { menuItemId: ids['Cotton kurta'], name: 'Cotton kurta', quantity: 1, basePrice: 1000 },
    ],
    idempotencyKey: key(),
  });
  orderId = created.order.id;
  const read = async () => {
    const r = await host.call<{ order?: Record<string, unknown> } & Record<string, unknown>>(
      'GET',
      `${biz}/orders/${orderId}`,
    );
    return (r.order ?? r) as {
      invoiceNumber?: string | null;
      paymentStatus: string;
      pricing: { total: number; taxBreakdown?: { items: { taxableValue: number }[] } };
    };
  };
  const before = await read();
  total = Number(before.pricing.total);
  await host.call('POST', `${biz}/payments`, {
    orderId,
    amount: total,
    method: 'upi',
    transactionReference: `UPI${Math.floor(Math.random() * 1e9)}`,
    idempotencyKey: key(),
  });
  const paid = await read();
  expect(paid.paymentStatus).toBe('paid');
  invoiceNumber = paid.invoiceNumber ?? '';
  expect(invoiceNumber).toMatch(/^GB/);
  taxable = (paid.pricing.taxBreakdown?.items ?? []).reduce(
    (s, t) => s + Number(t.taxableValue),
    0,
  );
  expect(taxable).toBeGreaterThan(0);

  // The projector posts within a tick or two (15 s each).
  await expect
    .poll(
      async () => {
        const book = await host
          .call<{ entries: { sourceType: string }[] }>(
            'GET',
            `${biz}/ledger/day-book?from=2000-01-01&to=2100-01-01`,
          )
          .catch(() => ({ entries: [] }));
        return book.entries.map((e) => e.sourceType).sort();
      },
      { timeout: 150_000, intervals: [3_000] },
    )
    .toEqual(['sales_invoice', 'sales_payment']);
});

test('books: the sale is in the day book, the trial balance balances, P&L shows the sale', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);

  // Finance › Books is in the nav for the owner.
  await openPage(page, host, '/books');
  await expect(page.getByRole('heading', { level: 1, name: 'Day book' })).toBeVisible();

  // 2. Day book: the invoice with its lines, linked to the order; the receipt.
  const book = page.locator('[data-day-book]');
  await expect(book).toBeVisible();
  const invoiceRow = page.locator('[data-entry="sales_invoice"]');
  await expect(invoiceRow).toContainText('Sales invoice');
  await expect(
    invoiceRow.getByRole('link', { name: new RegExp(invoiceNumber.replace('/', '\\/')) }),
  ).toHaveAttribute('href', `${host.business.base}/orders/${orderId}`);
  await expect(page.locator('[data-entry="sales_payment"]')).toContainText('Receipt');
  const bookText = text(await book.textContent());
  expect(bookText).toContain('Sundry debtors');
  expect(bookText).toContain('Sales @ 5%');
  expect(bookText).toContain('Output CGST @ 2.5%');
  expect(bookText).toContain('UPI settlements (clearing)');
  expect(bookText).toContain(inr(total));
  await expectNoA11yViolations(page);
  await shots(page, 'day-book');

  // 3. Trial balance: balanced, totals equal; the CSV is audited.
  await checkTrialBalance(page, total);

  // 4. Profit and loss: the sale's taxable value, and the net equals it.
  await page.getByRole('link', { name: 'Profit and loss' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Profit and loss' })).toBeVisible();
  const pl = page.locator('[data-pl]');
  await expect(pl).toContainText('Sales @ 5%');
  await expect(pl).toContainText(inr(taxable));
  await expect(page.locator('tr', { has: page.locator('[data-total="net"]') })).toContainText(
    inr(taxable),
  );
  await expectNoA11yViolations(page);
  await shots(page, 'profit-and-loss');

  // The rest of Books renders for the screenshots: accounts, a statement, the lock.
  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await expect(page.locator('[data-accounts="asset"]')).toContainText('UPI settlements (clearing)');
  await shots(page, 'accounts');
  await page
    .locator('[data-accounts="asset"]')
    .getByRole('link', { name: 'UPI settlements (clearing)' })
    .click();
  await expect(page.locator('main dl').filter({ hasText: 'Closing balance' })).toContainText(
    `${inr(total)} Dr`,
  );
  await expectNoA11yViolations(page);
  await shots(page, 'statement');
  // RX-45: the balance sheet balances; opening balances and the month close
  // open from their tabs.
  // UI-4c: a statement is a Detail page (back link, no tabs); go back to the tabs.
  await page.getByRole('link', { name: 'Accounts', exact: true }).first().click();
  await page.getByRole('link', { name: 'Balance sheet', exact: true }).click();
  await expect(page.locator('[data-balanced]')).toHaveAttribute('data-balanced', 'yes');
  await expect(page.locator('[data-check="stock"]')).toHaveAttribute('data-matches', 'yes');
  await expectNoA11yViolations(page);
  await shots(page, 'balance-sheet');
  await page.getByRole('link', { name: 'Opening', exact: true }).click();
  await expect(page.locator('[data-opening-status]')).toHaveAttribute(
    'data-opening-status',
    'none',
  );
  await expectNoA11yViolations(page);
  await shots(page, 'opening');
  await page.getByRole('link', { name: 'Month close', exact: true }).click();
  await expect(page.locator('[data-locked-through]')).toContainText('The books are open');
  await expect(page.locator('[data-close-checks]')).toBeVisible();
  await expectNoA11yViolations(page);
  await shots(page, 'close-period');

  // 5. Export to Tally: create, download, history, audit.
  await page.getByRole('link', { name: 'Tally', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText('No Tally files yet')).toBeVisible();
  await expectNoA11yViolations(page);
  const tallyDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Create Tally file' }).click();
  const file = await tallyDownload;
  expect(file.suggestedFilename()).toMatch(/^tally-\d{4}-\d{2}-\d{2}_to_\d{4}-\d{2}-\d{2}\.xml$/);
  const xmlPath = await file.path();
  const { readFileSync } = await import('node:fs');
  const xml = readFileSync(xmlPath, 'utf-8');
  expect(xml).toContain('<TALLYREQUEST>Import Data</TALLYREQUEST>');
  expect(xml).toContain('VCHTYPE="Sales"');
  expect(xml).toContain('VCHTYPE="Receipt"');
  expect(xml).toContain(`<VOUCHERNUMBER>${invoiceNumber}</VOUCHERNUMBER>`);
  expect(xml).toContain('<CMPGSTIN>27AAACR5055K1Z7</CMPGSTIN>');
  expect(xml).toContain('<PARTYLEDGERNAME>Walk-in customers</PARTYLEDGERNAME>');
  const history = page.locator('[data-tally-history]');
  await expect(history).toContainText(/\d+ vouchers?/);
  await expect(history).toContainText('Downloaded once');
  await expectNoA11yViolations(page);
  await shots(page, 'tally');
  await expect
    .poll(() =>
      db(async (c) => {
        const r = await c.query<{ action: string; details: { provider?: string } }>(
          `select action, details from audit_logs where business_id = $1 and action like 'finance.accounting.%'`,
          [host.business.id],
        );
        return r.rows.map((x) => `${x.action}:${x.details.provider ?? ''}`).sort();
      }),
    )
    .toEqual(['finance.accounting.download:tally', 'finance.accounting.export:tally']);

  expect(problems).toEqual([]);
});
