import { test } from '@playwright/test';
import pg from 'pg';
import type { Owner } from '../e2e/catalog-fixtures';
import { expectNoA11yViolations } from '../e2e/support';
import {
  expect,
  goldenOwner,
  openPage,
  seedCatalog,
  signInAs,
  watchConsole,
} from './golden-fixtures';

// RX-33 golden-retail (web): Reports › Salespeople over the real API.
// One retail shop on Pro (full analytics). A counter sale names the owner as
// its salesperson, with a 10 % line discount on one line; a second line
// without one. The report shows the owner's units, gross, line discounts
// and net sales exactly as the server computed them, the totals row, and
// sales by variant for that salesperson.

test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
let host: Owner;
let userId = '';

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  if (!/\/pos_test(\?|$)/.test(url)) throw new Error('golden salespeople writes only to pos_test');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const key = () => `golden-sp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
// UI-4c: tables show whole rupees, paise only where an amount has them.
const inr = (n: number) => {
  const d = Number.isInteger(n) ? 0 : 2;
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  host = await goldenOwner(`sp-${run}`, 'retail', `QA Golden Salespeople ${run}`);
  const biz = `/api/v1/business/${host.business.id}`;
  userId = await db(async (c) => {
    // Test-only: Pro for this business (comp grant) = full analytics.
    await c.query(
      `insert into business_feature_grants (id, business_id, slug, source, expires_at, created_by, updated_at)
       values (gen_random_uuid(), $1, 'tier:PRO', 'comp', now() + interval '30 days', 'test:golden-salespeople', now())
       on conflict do nothing`,
      [host.business.id],
    );
    const r = await c.query<{ id: string }>(`select id from users where email = $1`, [host.email]);
    const id = r.rows[0]?.id;
    if (!id) throw new Error('golden salespeople: owner user not found');
    return id;
  });
  const ids = await seedCatalog(host, { name: 'Shirts', requiresKitchen: false }, [
    { name: 'Oxford shirt', price: 1000 },
    { name: 'Leather belt', price: 500 },
  ]);
  const created = await host.call<{ order: { id: string } }>('POST', `${biz}/orders`, {
    orderType: 'counter',
    salesStaffId: userId,
    items: [
      {
        menuItemId: ids['Oxford shirt'],
        name: 'Oxford shirt',
        quantity: 2,
        basePrice: 1000,
        discount: { type: 'percentage', value: 10 },
      },
      { menuItemId: ids['Leather belt'], name: 'Leather belt', quantity: 1, basePrice: 500 },
    ],
    idempotencyKey: key(),
  });
  const r = await host.call<{ order?: { pricing: { total: number } } } & Record<string, unknown>>(
    'GET',
    `${biz}/orders/${created.order.id}`,
  );
  const order = (r.order ?? r) as { pricing: { total: number } };
  await host.call('POST', `${biz}/payments`, {
    orderId: created.order.id,
    amount: Number(order.pricing.total),
    method: 'upi',
    transactionReference: `UPI${Math.floor(Math.random() * 1e9)}`,
    idempotencyKey: key(),
  });
});

test('salespeople: the owner’s sale with its line discount, the total, and sales by variant', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const problems = watchConsole(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAs(page, host.email);

  // The server's own figures for the period.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  const api = await host.call<{
    currencies: {
      currency: string;
      rows: {
        staffId: string | null;
        grossValue: number;
        lineDiscounts: number;
        netValue: number;
        quantity: number;
      }[];
      totalNetValue: number;
    }[];
  }>('GET', `/api/v1/business/${host.business.id}/analytics/salespeople?from=${today}&to=${today}`);
  const inrBucket = api.currencies.find((c) => c.currency === 'INR');
  const mine = inrBucket?.rows.find((x) => x.staffId === userId);
  expect(mine).toMatchObject({ quantity: 3, grossValue: 2500, lineDiscounts: 200, netValue: 2300 });

  await openPage(page, host, `/dashboard/reports/salespeople?from=${today}&to=${today}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Salespeople' })).toBeVisible();
  // UI-4c: the people are a shared DataTable; the total is the summary's lead.
  const people = page.getByRole('table', { name: /^Sales and commission by salesperson/ });
  const row = people.getByRole('row').filter({ hasText: host.name });
  await expect(row).toBeVisible();
  await expect(row).toContainText(inr(2300));
  await expect(page.getByRole('main')).toContainText(inr(inrBucket!.totalNetValue));

  // By variant: both items for the owner (no variants on them).
  const variants = page.getByRole('table', { name: /^Sales by variant/ });
  await expect(variants).toContainText('Oxford shirt');
  await expect(variants).toContainText('Leather belt');
  await expect(variants).toContainText(inr(1800));

  await expectNoA11yViolations(page);
  expect(problems).toEqual([]);
});
