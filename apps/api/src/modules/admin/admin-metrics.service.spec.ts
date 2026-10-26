/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await -- hand-built Prisma mocks are untyped */
/**
 * Platform metrics service (platform-admin brief §7, phase C "done when").
 *
 * Tenant sales (P11) run against a real Postgres (PGlite) with the
 * reporting library's own SQL: businesses in three zones and currencies,
 * orders on the day edges, an order in a currency its business doesn't use,
 * a refund. The parity: each currency bucket equals the sum of its
 * businesses' M1 net sales, each computed on its own with `salesFigures` in
 * its own zone, and nothing crosses currencies.
 */
import { PGlite } from '@electric-sql/pglite';
import { Prisma } from '@prisma/client';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { salesFigures, type ReportingClient } from 'src/lib/reporting';
import {
  AdminMetricsService,
  tenantSalesBuckets,
  topBusinessesByCurrency,
} from './admin-metrics.service';

let db: PGlite;
const client: ReportingClient = {
  $queryRaw: async <T>(q: Prisma.Sql) =>
    (await db.query(q.text, q.values)).rows as T,
};

const BUSINESSES = [
  {
    id: 'in-1',
    name: 'Bandra Social',
    type: 'restaurant',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
  },
  {
    id: 'in-2',
    name: 'Koramangala Cafe',
    type: 'cafe',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
  },
  {
    id: 'in-3',
    name: 'Quiet Kitchen',
    type: 'restaurant',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
  },
  {
    id: 'dxb',
    name: 'Marina Grill',
    type: 'restaurant',
    currency: 'AED',
    timezone: 'Asia/Dubai',
  },
  {
    id: 'ny',
    name: 'Hudson Diner',
    type: 'restaurant',
    currency: 'USD',
    timezone: 'America/New_York',
  },
  // A business with a broken zone falls back to IST rather than failing the page.
  {
    id: 'bad-tz',
    name: 'Typo Zone',
    type: 'bar',
    currency: 'INR',
    timezone: 'Mars/Olympus',
  },
];

let n = 0;
async function order(
  rid: string,
  at: Date,
  total: number,
  opts: { currency?: string; paymentStatus?: string; invoiced?: boolean } = {},
) {
  n++;
  const id = `o${n}`;
  await db.query(
    `INSERT INTO orders (id, business_id, order_number, invoice_number, invoiced_at, created_at, deleted_at,
       currency, status, payment_status, order_source, pricing, items)
     VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,'completed',$8,'pos',$9,'[]')`,
    [
      id,
      rid,
      `ORD-${id}`,
      `INV-${id}`,
      opts.invoiced === false ? null : at,
      at,
      opts.currency ?? BUSINESSES.find((b) => b.id === rid).currency,
      opts.paymentStatus ?? 'paid',
      JSON.stringify({ total, taxAmount: 0, subtotal: total }),
    ],
  );
  await db.query(
    `INSERT INTO payments (id, business_id, order_id) VALUES ($1,$2,$3)`,
    [`pay-${id}`, rid, id],
  );
  return id;
}

async function refund(rid: string, orderId: string, amount: number, at: Date) {
  n++;
  await db.query(
    `INSERT INTO refunds (id, business_id, payment_id, status, amount, credit_note_amount, refunded_at)
     VALUES ($1,$2,$3,'completed',$4,NULL,$5)`,
    [`rf${n}`, rid, `pay-${orderId}`, amount, at],
  );
}

const ist = (s: string) => new Date(`${s}+05:30`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE orders (
      id text PRIMARY KEY, business_id text NOT NULL, order_number text NOT NULL,
      invoice_number text, invoiced_at timestamp(3), supplied_at timestamp(3), created_at timestamp(3) NOT NULL,
      deleted_at timestamp(3), currency text NOT NULL DEFAULT 'INR', status text NOT NULL,
      payment_status text NOT NULL, order_source text NOT NULL DEFAULT 'pos', staff_id text, sales_staff_id text,
      customer_id text, pricing jsonb NOT NULL, items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE payments (id text PRIMARY KEY, business_id text NOT NULL, order_id text NOT NULL, deleted_at timestamp(3));
    CREATE TABLE refunds (id text PRIMARY KEY, business_id text NOT NULL, payment_id text NOT NULL,
      status text NOT NULL, amount numeric(10,2) NOT NULL, credit_note_amount numeric(10,2), refunded_at timestamp(3) NOT NULL, credit_note_taxable numeric(10,2), credit_note_tax numeric(10,2));
  `);
  // Range under test: 1–5 Oct 2026, each business on its own clock.
  await order('in-1', ist('2026-10-01T00:05:00'), 1250.5);
  await order('in-1', ist('2026-10-05T23:30:00'), 999.99);
  await order('in-1', ist('2026-10-06T00:10:00'), 5000); // the 6th in India: out
  await order('in-1', ist('2026-10-03T12:00:00'), 777, { currency: 'USD' }); // not the business currency: excluded
  await order('in-1', ist('2026-10-03T13:00:00'), 400, {
    invoiced: false,
    paymentStatus: 'pending',
  }); // never invoiced: out
  const big = await order('in-2', ist('2026-10-02T20:00:00'), 3200);
  await refund('in-2', big, 200.25, ist('2026-10-04T10:00:00'));
  await order('in-2', ist('2026-09-30T23:59:00'), 10_000); // the 30th in India: out
  await order('dxb', new Date('2026-10-05T23:00:00+04:00'), 610); // Dubai 5th (India 6th 00:30): in
  await order('dxb', new Date('2026-10-01T00:30:00+04:00'), 90); // Dubai 1st (India 1 Oct 02:00): in
  await order('ny', new Date('2026-10-05T22:00:00-04:00'), 48.75); // New York 5th (India 6th): in
  await order('ny', new Date('2026-09-30T23:00:00-04:00'), 12); // New York 30 Sep (India 1 Oct): out
  await order('bad-tz', ist('2026-10-02T09:00:00'), 300);
});

afterAll(async () => {
  await db.close();
});

function service() {
  const prisma = {
    business: { findMany: jest.fn().mockResolvedValue(BUSINESSES) },
    $queryRaw: client.$queryRaw,
  };
  return new AdminMetricsService(prisma as never, {} as never);
}

describe('tenant sales (P11)', () => {
  it('each currency bucket equals the sum of its businesses’ own M1, on their own day', async () => {
    const svc = service();
    const rows = await svc.businessSales('2026-10-01', '2026-10-05');
    const buckets = tenantSalesBuckets(rows);

    // Independently: every business through `salesFigures` in its own zone.
    const expected = new Map<string, Prisma.Decimal>();
    for (const b of BUSINESSES) {
      const tz = b.timezone === 'Mars/Olympus' ? 'Asia/Kolkata' : b.timezone;
      const f = await salesFigures(client, {
        scope: b.id,
        currency: b.currency,
        window: parseFinanceRange('2026-10-01', '2026-10-05', tz),
      });
      expected.set(
        b.currency,
        (expected.get(b.currency) ?? new Prisma.Decimal(0)).plus(f.netSales),
      );
    }
    for (const bucket of buckets) {
      expect(bucket.netSales).toBe(expected.get(bucket.currency).toFixed(2));
    }
    expect(buckets.map((b) => b.currency)).toEqual(['INR', 'AED', 'USD']);
  });

  it('matches the hand count', async () => {
    const rows = await service().businessSales('2026-10-01', '2026-10-05');
    const buckets = tenantSalesBuckets(rows);
    // INR: in-1 1250.50 + 999.99; in-2 3200 − 200.25; bad-tz 300. in-3 sold nothing.
    expect(buckets[0]).toEqual({
      currency: 'INR',
      netSales: '5550.24',
      grossSales: '5750.49',
      refunds: '200.25',
      bills: 4,
      businesses: 3,
    });
    expect(buckets[1]).toMatchObject({
      currency: 'AED',
      netSales: '700.00',
      bills: 2,
      businesses: 1,
    });
    expect(buckets[2]).toMatchObject({
      currency: 'USD',
      netSales: '48.75',
      bills: 1,
      businesses: 1,
    });
  });

  it('ranks top businesses within a currency, never across', async () => {
    const rows = await service().businessSales('2026-10-01', '2026-10-05');
    const top = topBusinessesByCurrency(rows);
    expect(top.map((t) => t.currency)).toEqual(['INR', 'AED', 'USD']);
    expect(top[0].businesses.map((b) => [b.businessId, b.netSales])).toEqual([
      ['in-2', '2999.75'],
      ['in-1', '2250.49'],
      ['bad-tz', '300.00'],
    ]);
    // The AED business is not ranked against rupees.
    expect(top[0].businesses.some((b) => b.currency !== 'INR')).toBe(false);
  });

  it('a bucket is the exact Decimal sum: no float drift across many businesses', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      businessId: `b${i}`,
      businessName: `B${i}`,
      businessType: 'cafe',
      currency: 'INR',
      figures: {
        netSales: 0.1,
        grossSales: 0.1,
        refunds: 0,
        bills: 1,
        creditNotes: 0,
      } as never,
    }));
    expect(tenantSalesBuckets(rows)[0].netSales).toBe('100.00');
  });
});

describe('ranges', () => {
  it('rejects more than 366 days (BE-PA-31)', async () => {
    await expect(
      service().tenantSales({ from: '2025-01-01', to: '2026-01-02' }),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_RANGE_INVALID' } });
  });

  it('an MRR series is at most 24 months and in order', async () => {
    const svc = service();
    await expect(
      svc.mrr(
        { from: '2024-01', to: '2026-10' },
        new Date('2026-10-20T00:00:00Z'),
      ),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_RANGE_INVALID' },
    });
    await expect(
      svc.mrr({ from: '2026-10', to: '2026-09' }),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_RANGE_INVALID' },
    });
  });

  it('churn for a future month is refused', async () => {
    await expect(service().churn({ month: '2099-01' })).rejects.toMatchObject({
      response: { code: 'FINANCE_RANGE_INVALID' },
    });
  });
});

describe('MRR series over the ledger', () => {
  it('months are IST, the current one partial, and parity holds per month', async () => {
    const ev = (id: string, b: string, after: number, at: string) => ({
      id,
      businessId: b,
      subscriptionId: `s-${b}`,
      mrrAfterPaise: after,
      occurredAt: new Date(at),
      createdAt: new Date(at),
      cause: 'x',
    });
    const events = [
      ev('1', 'a', 99900, '2026-08-10T06:00:00Z'),
      ev('2', 'b', 249900, '2026-09-30T19:00:00Z'), // 1 Oct 00:30 IST: October
      ev('3', 'a', 0, '2026-10-12T06:00:00Z'),
      ev('4', 'c', 99900, '2026-10-15T06:00:00Z'),
    ];
    const prisma = {
      subscriptionMrrEvent: {
        findMany: jest.fn(
          async ({ where }: { where: { occurredAt: { lt: Date } } }) =>
            events.filter((e) => e.occurredAt < where.occurredAt.lt),
        ),
        findFirst: jest
          .fn()
          .mockResolvedValue({ occurredAt: events[0].occurredAt }),
        groupBy: jest.fn().mockResolvedValue([]),
      },
    };
    const svc = new AdminMetricsService(prisma as never, {} as never);
    const out = await svc.mrr(
      { from: '2026-08', to: '2026-10' },
      new Date('2026-10-20T00:00:00Z'),
    );
    expect(
      out.months.map((m) => [
        m.month,
        m.mrrStartPaise,
        m.mrrEndPaise,
        m.partial,
      ]),
    ).toEqual([
      ['2026-08', 0, 99900, false],
      ['2026-09', 99900, 99900, false],
      ['2026-10', 99900, 349800, true],
    ]);
    for (const m of out.months) {
      expect(m.mrrEndPaise - m.mrrStartPaise).toBe(m.movement.netNewPaise);
    }
    expect(out.months[2].movement).toMatchObject({
      newPaise: 249900 + 99900,
      churnPaise: 99900,
    });
    expect(out.ledgerStartsAt).toEqual(events[0].occurredAt);
  });
});

describe('collected (P9) refunds, against Postgres', () => {
  it('caps refunds at the charge and a payment refunded in parts nets to its ex-GST amount', async () => {
    await db.exec(`
      CREATE TABLE subscription_payments (id text PRIMARY KEY, amount_paise int NOT NULL, tax_paise int NOT NULL);
      CREATE TABLE subscription_refunds (id text PRIMARY KEY, dodo_payment_id text NOT NULL, payment_id text,
        amount_paise int NOT NULL, currency text NOT NULL, refunded_at timestamp(3) NOT NULL);
      -- ₹1,178.82 incl. 18% GST = ₹999.00 ex-GST.
      INSERT INTO subscription_payments VALUES ('p1', 117882, 17982);
      INSERT INTO subscription_refunds VALUES
        ('r1', 'dp1', 'p1', 33333, 'INR', '2026-10-02 10:00'),
        ('r2', 'dp1', 'p1', 33333, 'INR', '2026-10-03 10:00'),
        ('r3', 'dp1', 'p1', 33333, 'INR', '2026-10-04 10:00'),
        ('r4', 'dp1', 'p1', 50000, 'INR', '2026-10-05 10:00');
    `);
    const prisma = {
      subscriptionPayment: { groupBy: jest.fn().mockResolvedValue([]) },
      $queryRaw: client.$queryRaw,
    };
    const svc = new AdminMetricsService(prisma as never, {} as never);
    const [b] = await svc.collectedIn({
      start: new Date('2026-10-01T00:00:00Z'),
      end: new Date('2026-11-01T00:00:00Z'),
    });
    // 3 × 333.33 + the rest (178.83) of a 500.00 refund: capped at the charge.
    expect(b.refundedPaise).toBe(117882);
    expect(b.refundedExGstPaise).toBe(99900);
    // A window holding only the first part: its share alone, rounded once.
    const [first] = await svc.collectedIn({
      start: new Date('2026-10-02T00:00:00Z'),
      end: new Date('2026-10-03T00:00:00Z'),
    });
    expect(first.refundedPaise).toBe(33333);
    expect(first.refundedExGstPaise).toBe(Math.round((33333 * 99900) / 117882));
  });
});

describe('collected (P9)', () => {
  it('cash in, minus refunds in the window, ex-GST and incl. GST', async () => {
    const prisma = {
      subscriptionPayment: {
        groupBy: jest.fn().mockResolvedValue([
          {
            currency: 'INR',
            _sum: { amountPaise: 294882, taxPaise: 44982 },
            _count: { _all: 2 },
          },
        ]),
      },
      $queryRaw: jest
        .fn()
        .mockResolvedValue([
          { currency: 'INR', n: 1, refunded: 117882n, refunded_ex: 99900n },
        ]),
    };
    const svc = new AdminMetricsService(prisma as never, {} as never);
    const [b] = await svc.collectedIn({ start: new Date(0), end: new Date() });
    expect(b).toEqual({
      currency: 'INR',
      payments: 2,
      paidPaise: 294882,
      paidExGstPaise: 249900,
      refunds: 1,
      refundedPaise: 117882,
      refundedExGstPaise: 99900,
      netPaise: 177000,
      netExGstPaise: 150000,
    });
    // Succeeded payments only, paid in the window.
    expect(
      prisma.subscriptionPayment.groupBy.mock.calls[0][0].where,
    ).toMatchObject({
      status: 'succeeded',
      paidAt: { gte: expect.any(Date), lt: expect.any(Date) },
    });
  });
});
