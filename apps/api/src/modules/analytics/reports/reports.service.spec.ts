/**
 * The reports hub and the sales register (analytics-brief §6.3, §11, D9,
 * BE-ANA-16) against a real Postgres (PGlite):
 *
 *  - ACCOUNTANT gets the summary and reconciliation only (every other
 *    section null, the payments summary never asked); STAFF is a 403.
 *  - The summary equals `salesFigures`; the reconciliation explains net
 *    sales from server parts (other = 0 on a clean month); the hub reads
 *    the same figures from the rollup as live.
 *  - The CSV's first line names the period and timezone.
 *  - Sales register: 31 Oct 23:50 IST is in an October export; Σ Net =
 *    net sales; credit notes are rows dated when refunded; an erased
 *    customer prints the label, a bill without one "Walk-in"; there is no
 *    phone column; > 50,000 rows → 413 `EXPORT_TOO_LARGE`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ForbiddenException, PayloadTooLargeException } from '@nestjs/common';
import { PGlite } from '@electric-sql/pglite';
import { createCatalogTables } from '../../../../test/helpers/pglite-catalog';
import { asRenamedByFnd1b } from '../../../../test/helpers/fnd1b-history';
import type { Prisma } from '@prisma/client';
import { FINANCE_EXPORT_MAX_ROWS, USER_ROLES } from '@ocopus/domain';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  dayKeys,
  recomputeSalesDay,
  registerCustomer,
  salesFigures,
  salesRegister,
  salesRegisterCount,
  type RollupClient,
} from 'src/lib/reporting';
import { AnalyticsService } from '../analytics.service';
import { ReportsService } from './reports.service';

const TZ = 'Asia/Kolkata';
const R = 'r-1';
const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);
const NOW = new Date('2026-11-05T06:30:00Z');

let db: PGlite;
const raw = (q: { query: PGlite['query'] }): RollupClient => ({
  $queryRaw: async <T>(s: Prisma.Sql) =>
    (await q.query(s.text, s.values)).rows as T,
  $executeRaw: async (s: Prisma.Sql) =>
    (await q.query(s.text, s.values)).affectedRows ?? 0,
});
const prisma = {
  ...({} as RollupClient),
  $queryRaw: async <T>(s: Prisma.Sql) =>
    (await db.query(s.text, s.values)).rows as T,
  business: {
    findUnique: () =>
      Promise.resolve({
        timezone: TZ,
        currency: 'INR',
        enabledFeatures: ['analytics'],
      }),
  },
  user: { findMany: () => Promise.resolve([]) },
};
const payments = {
  getPaymentSummary: jest.fn().mockResolvedValue({
    summary: {
      netAmount: 1500,
      grossAmount: 1600,
      refundedAmount: 100,
      byMethod: { cash: { count: 1, gross: 600, refunds: 0, net: 600 } },
    },
  }),
};
const analytics = new AnalyticsService(
  prisma as never,
  payments as never,
  {} as never,
  {} as never,
);
const reports = new ReportsService(
  prisma as never,
  analytics,
  payments as never,
);

async function order(
  id: string,
  at: string,
  pricing: Record<string, unknown>,
  customer: Record<string, unknown> = {},
  items: unknown[] = [],
) {
  await db.query(
    `INSERT INTO orders (id, business_id, order_number, invoice_number, invoiced_at, created_at,
       currency, status, payment_status, order_source, order_type, customer_info, pricing, items)
     VALUES ($1,$2,$3,$4,$5,$5,'INR','completed','paid','pos','dine_in',$6,$7,$8)`,
    [
      id,
      R,
      `ORD-${id}`,
      `INV-${id}`,
      ist(at),
      JSON.stringify(customer),
      JSON.stringify(pricing),
      JSON.stringify(items),
    ],
  );
  await db.query(
    `INSERT INTO payments (id, business_id, order_id) VALUES ($1,$2,$3)`,
    [`pay-${id}`, R, id],
  );
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE businesses (id text PRIMARY KEY, timezone text NOT NULL DEFAULT 'UTC');
    CREATE TABLE orders (
      id text PRIMARY KEY, business_id text NOT NULL, order_number text NOT NULL,
      invoice_number text, invoiced_at timestamp(3), supplied_at timestamp(3), created_at timestamp(3) NOT NULL,
      deleted_at timestamp(3), currency text NOT NULL DEFAULT 'INR', status text NOT NULL,
      payment_status text NOT NULL, order_source text NOT NULL DEFAULT 'pos', order_type text,
      staff_id text, sales_staff_id text, customer_id text, customer_info jsonb NOT NULL DEFAULT '{}',
      pricing jsonb NOT NULL, items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE payments (id text PRIMARY KEY, business_id text NOT NULL, order_id text NOT NULL, deleted_at timestamp(3));
    CREATE TABLE users (id text PRIMARY KEY, name text NOT NULL);
    CREATE TABLE refunds (id text PRIMARY KEY, business_id text NOT NULL, payment_id text NOT NULL,
      status text NOT NULL, amount numeric(10,2) NOT NULL, credit_note_amount numeric(10,2), refunded_at timestamp(3) NOT NULL, credit_note_number text, credit_note_taxable numeric(10,2), credit_note_tax numeric(10,2));
  `);
  await db.exec(
    asRenamedByFnd1b(
      readFileSync(
        join(
          __dirname,
          '../../../../prisma/migrations/20261022100000_analytics_rollup/migration.sql',
        ),
        'utf8',
      ),
    ),
  );
  // RX-33: the rollup's variant and salesperson dimensions.
  await db.exec(
    readFileSync(
      join(
        __dirname,
        '../../../../prisma/migrations/20261221700200_rx33_rollup_dimensions/migration.sql',
      ),
      'utf8',
    ),
  );
  await db.query(`INSERT INTO businesses VALUES ($1, $2)`, [R, TZ]);
  await createCatalogTables(db);
  const line = (name: string, total: number) => ({
    menuItemId: `mi-${name}`,
    name,
    quantity: 1,
    totalPrice: total,
    categoryId: 'cat-main',
  });
  // A clean month: subtotal = Σ lines, so the reconciliation closes at 0.
  await order(
    'a',
    '2026-10-04 19:00',
    {
      subtotal: 1000,
      discountAmount: 100,
      serviceCharge: 50,
      taxAmount: 47.5,
      total: 997.5,
    },
    { name: 'Meera' },
    [line('Dosa', 600), line('Lassi', 400)],
  );
  await order(
    'b',
    '2026-10-31 23:50',
    { subtotal: 500, taxAmount: 25, total: 525 },
    { name: 'Erased customer' },
    [line('Thali', 500)],
  );
  await order('nov', '2026-11-01 00:10', { subtotal: 99, total: 99 }, {}, [
    line('Tea', 99),
  ]);
  await db.query(
    `INSERT INTO refunds VALUES ('rf-a', $1, 'pay-a', 'completed', 210, NULL, $2, 'INV2627/C000001')`,
    [R, ist('2026-10-12 10:00')],
  );
}, 60_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(() => payments.getPaymentSummary.mockClear());

const october = { from: '2026-10-01', to: '2026-10-31' };

describe('reports hub roles (D9)', () => {
  it('STAFF is refused', async () => {
    await expect(
      reports.getReport(R, october, USER_ROLES.STAFF, NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('ACCOUNTANT: summary and reconciliation only, nothing else asked for', async () => {
    const r = await reports.getReport(R, october, USER_ROLES.ACCOUNTANT, NOW);
    expect(r.view).toBe('summary');
    expect(r.summary.netSales).toBe(1312.5);
    for (const k of [
      'daily',
      'items',
      'itemsTotal',
      'categories',
      'sources',
      'payments',
      'staff',
    ] as const) {
      expect(r[k]).toBeNull();
    }
    expect(payments.getPaymentSummary).not.toHaveBeenCalled();
  });

  it('MANAGER: every section', async () => {
    const r = await reports.getReport(R, october, USER_ROLES.MANAGER, NOW);
    expect(r.view).toBe('full');
    expect(r.daily).toHaveLength(31);
    // Every ORDER_PAYMENT_METHODS bucket, including AG-02 `aggregator`.
    expect(r.payments?.methods).toHaveLength(9);
    expect(r.payments?.methods.at(-1)?.key).toBe('other');
    expect(r.items?.map((i) => i.name)).toEqual(['Dosa', 'Thali', 'Lassi']);
    expect(r.sources).toEqual([
      expect.objectContaining({ key: 'pos', label: 'POS', netSales: 1312.5 }),
    ]);
  });
});

describe('reports hub figures', () => {
  it('summary = salesFigures; the reconciliation closes from server parts', async () => {
    const r = await reports.getReport(R, october, USER_ROLES.MANAGER, NOW);
    const f = await salesFigures(prisma, {
      scope: R,
      currency: 'INR',
      window: parseFinanceRange('2026-10-01', '2026-10-31', TZ),
    });
    expect(r.summary).toMatchObject({
      netSales: f.netSales,
      grossSales: f.grossSales,
      refunds: f.refunds,
      tax: f.tax,
      invoiceTax: f.invoiceTax,
    });
    // 1500 items − 100 discount + 50 service + 72.5 tax − 210 refunds = 1312.5.
    expect(r.reconciliation).toEqual({
      itemSales: 1500,
      lineDiscounts: 0,
      discounts: 100,
      pointsDiscount: 0,
      serviceCharge: 50,
      tax: 72.5,
      taxIncluded: 0,
      taxAdded: 72.5,
      deliveryFees: 0,
      refunds: 210,
      other: 0,
      netSales: 1312.5,
    });
  });

  it('QA-F3 DSH-5: MRP prices, line discounts, points and a delivery fee are labelled parts (other = 0); DSH-1: variants are one row named for the item', async () => {
    // September only: October's fixtures stay untouched.
    const variantLine = (label: string, discount: number) => ({
      menuItemId: 'mi-jacket',
      name: `Bomber Jacket · ${label}`,
      variantId: `v-${label}`,
      variant: { id: `v-${label}`, label },
      quantity: 1,
      totalPrice: 1180,
      taxInclusive: true,
      categoryId: 'cat-main',
      ...(discount
        ? { lineDiscount: { type: 'fixed', value: discount, amount: discount } }
        : {}),
    });
    // 2360 lines − 118 line discount = 2242 subtotal − 42 bill discount − 100
    // points = 2100 (tax of 100 already inside) + 50 delivery = 2150.
    await order(
      'sep',
      '2026-09-10 12:00',
      {
        subtotal: 2242,
        lineDiscountAmount: 118,
        discountAmount: 42,
        pointsDiscount: 100,
        serviceCharge: 0,
        taxAmount: 100,
        taxInclusive: true,
        taxIncluded: 100,
        deliveryFee: 50,
        total: 2150,
      },
      {},
      [variantLine('S / Olive', 118), variantLine('M / Black', 0)],
    );
    const r = await reports.getReport(
      R,
      { from: '2026-09-01', to: '2026-09-30' },
      USER_ROLES.MANAGER,
      NOW,
    );
    expect(r.summary.netSales).toBe(2150);
    expect(r.reconciliation).toEqual({
      itemSales: 2360,
      lineDiscounts: 118,
      discounts: 42,
      pointsDiscount: 100,
      serviceCharge: 0,
      tax: 100,
      taxIncluded: 100,
      taxAdded: 0,
      deliveryFees: 50,
      refunds: 0,
      other: 0,
      netSales: 2150,
    });
    expect(r.items).toEqual([
      expect.objectContaining({
        name: 'Bomber Jacket',
        quantity: 2,
        value: 2360,
      }),
    ]);
    // The CSV writes the same parts; its signed steps sum to net sales.
    const csv = reports.toCsv(r);
    const rec = csv.rows.filter((x) => x[0] === 'Reconciliation');
    const steps = rec.filter((x) => x[1] !== 'Net sales');
    expect(steps.map((x) => x[1])).toEqual([
      'Item sales',
      'Line discounts and offers',
      'Bill discounts',
      'Loyalty points used',
      'Service charge',
      'Tax added on top of prices',
      'Delivery fees',
      'Refunds',
    ]);
    expect(steps.reduce((n, x) => n + Number(x[2]) * 100, 0)).toBe(215000);
    expect(csv.rows).toContainEqual([
      'Reconciliation note',
      'Tax already inside prices',
      '100.00',
      'INR',
    ]);
  });

  it('reads closed days from the rollup with the same figures', async () => {
    const live = await reports.getReport(R, october, USER_ROLES.MANAGER, NOW);
    expect(live.source).toEqual({ rolledDays: 0, liveDays: 31 });
    for (const day of dayKeys('2026-10-01', '2026-10-31')) {
      await db.transaction((tx) => recomputeSalesDay(raw(tx), R, day, TZ));
    }
    // As if recomputed after the month closed (the spec's now is 5 Nov).
    await db.query(
      `UPDATE sales_daily_days SET computed_at = '2026-11-05 06:00'`,
    );
    const rolled = await reports.getReport(R, october, USER_ROLES.MANAGER, NOW);
    expect(rolled.source).toEqual({ rolledDays: 31, liveDays: 0 });
    const strip = (r: typeof live) => ({ ...r, asOf: '', source: null });
    expect(strip(rolled)).toEqual(strip(live));
  });

  it('CSV: the first line names the period and timezone; negatives numeric', () => {
    return reports
      .getReport(R, october, USER_ROLES.ACCOUNTANT, NOW)
      .then((r) => {
        const csv = reports.toCsv(r);
        expect(csv.preamble).toBe(
          'Sales report,2026-10-01 to 2026-10-31,Asia/Kolkata',
        );
        expect(csv.headers).toEqual(['Section', 'Metric', 'Value', 'Currency']);
        expect(csv.rows).toContainEqual([
          'Summary',
          'Net sales (incl. tax)',
          '1312.50',
          'INR',
        ]);
        expect(csv.rows).toContainEqual([
          'Reconciliation',
          'Refunds',
          '-210.00',
          'INR',
        ]);
      });
  });
});

describe('sales register (orders/export, BE-ANA-16)', () => {
  const oct = () => parseFinanceRange('2026-10-01', '2026-10-31', TZ);

  it('invoices and credit notes in time order; 31 Oct 23:50 IST in, 1 Nov out', async () => {
    const rows = await salesRegister(prisma, R, oct(), 100);
    expect(rows.map((r) => [r.document, r.orderNumber])).toEqual([
      ['Invoice', 'ORD-a'],
      ['Credit note', 'ORD-a'],
      ['Invoice', 'ORD-b'],
    ]);
    expect(await salesRegisterCount(prisma, R, oct())).toBe(3);
    // Invoices carry no credit-note number.
    expect(
      rows
        .filter((r) => r.document === 'Invoice')
        .map((r) => r.creditNoteNumber),
    ).toEqual([null, null]);
  });

  it('Σ Net equals net sales; a credit note is negative with its pro-rata tax', async () => {
    const rows = await salesRegister(prisma, R, oct(), 100);
    const net = rows.reduce((n, r) => n + Math.round(r.net * 100), 0) / 100;
    expect(net).toBe(1312.5);
    const cn = rows.find((r) => r.document === 'Credit note');
    expect(cn).toMatchObject({
      creditNoteNumber: 'INV2627/C000001',
      gross: null,
      refunded: 210,
      net: -210,
      tax: -10,
    });
  });

  it('customer by name only: the erased label survives, none is Walk-in, no phone', async () => {
    const rows = await salesRegister(prisma, R, oct(), 100);
    expect(rows.map((r) => r.customer)).toEqual([
      'Meera',
      'Meera',
      'Erased customer',
    ]);
    expect(Object.keys(rows[0])).not.toContain('phone');
    await order('walk', '2026-10-15 12:00', { total: 10 });
    const again = await salesRegister(prisma, R, oct(), 100);
    expect(again.find((r) => r.orderNumber === 'ORD-walk')?.customer).toBe(
      'Walk-in',
    );
    await db.query(`DELETE FROM payments WHERE order_id = 'walk'`);
    await db.query(`DELETE FROM orders WHERE id = 'walk'`);
  });

  it('CQ-21 V-16: each row names who billed it and the bill salesperson', async () => {
    await db.query(
      `INSERT INTO users (id, name) VALUES ('u-vik', 'Vikram'), ('u-ravi', ' Ravi ')`,
    );
    await order('sp', '2026-10-16 12:00', { total: 100 });
    await db.query(
      `UPDATE orders SET staff_id = 'u-vik', sales_staff_id = 'u-ravi' WHERE id = 'sp'`,
    );
    const rows = await salesRegister(prisma, R, oct(), 100);
    const sp = rows.find((r) => r.orderNumber === 'ORD-sp');
    expect(sp).toMatchObject({ billedBy: 'Vikram', salesperson: 'Ravi' });
    // No staff or salesperson on the bill: empty, never another person's.
    for (const r of rows.filter((x) => x.orderNumber !== 'ORD-sp')) {
      expect(r).toMatchObject({ billedBy: '', salesperson: '' });
    }
    await db.query(`DELETE FROM payments WHERE order_id = 'sp'`);
    await db.query(`DELETE FROM orders WHERE id = 'sp'`);
    await db.query(`DELETE FROM users`);
  });

  it('an unreadable (encrypted, no key) snapshot never prints ciphertext or "Walk-in"', () => {
    expect(registerCustomer({ name: '  erased CUSTOMER ' })).toBe(
      'Erased customer',
    );
    expect(registerCustomer({ phone: '+919876543210' })).toBe('Walk-in');
    expect(registerCustomer('v1:not-decryptable')).toBe('Name unavailable');
  });

  it('more than 50,000 rows is a 413 EXPORT_TOO_LARGE, never a silent cap', async () => {
    const { OrderService } = await import('src/modules/order/order.service');
    const svc = Object.create(OrderService.prototype) as InstanceType<
      typeof OrderService
    >;
    const big = {
      business: prisma.business,
      $queryRaw: jest
        .fn()
        .mockResolvedValue([{ n: FINANCE_EXPORT_MAX_ROWS + 1 }]),
    };
    (svc as unknown as { prisma: unknown }).prisma = big;
    await expect(
      svc.exportSales(R, '2026-10-01', '2026-10-31'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'EXPORT_TOO_LARGE',
        details: {
          limit: FINANCE_EXPORT_MAX_ROWS,
          rows: FINANCE_EXPORT_MAX_ROWS + 1,
        },
      }) as unknown,
    });
    await expect(
      svc.exportSales(R, '2026-10-01', '2026-10-31'),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
    // Only the count ran: no row was read.
    expect(big.$queryRaw).toHaveBeenCalledTimes(2);
  });
});
