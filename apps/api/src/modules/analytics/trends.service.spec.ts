/**
 * The analytics page's API (analytics-brief §6.2, §7.2; BE-ANA-03, -11,
 * -14, -15, -19) against a real Postgres (PGlite).
 *
 *  1. **Parity.** For October, `analytics/sales`, `analytics/trend` (its
 *     total and Σ of its points), Σ `breakdown?by=source`, Σ
 *     `breakdown?by=staff` and the phase A `analytics/overview` all equal the
 *     GST return folded by the real `buildGstReturn` over the same rows (its
 *     own loaders and predicates), to the paisa.
 *  2. **Comparison and buckets**: compare=prev/week windows, the ghost lined
 *     up bucket for bucket, the weekly grain beyond 92 days, the 00:30 IST
 *     order on its business day in the trend and the heatmap.
 *  3. **Breakdowns**: "Other" is total − listed on the server; staff grouped
 *     by id with the current name, a removed member labelled, "No staff"
 *     closing the sum; all 8 payment-method buckets listed.
 *  4. **Optional at every level**: costs are null (and their sources never
 *     called) when `expenses`/`inventory` are off.
 *  5. **Cache** (BE-ANA-11): a second read is served from cache with the
 *     first `asOf`; an order event bumps the version and the next read
 *     recomputes.
 */
import { PGlite } from '@electric-sql/pglite';
import {
  createCatalogTables,
  seedCatalog,
} from '../../../test/helpers/pglite-catalog';
import type { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { buildGstReturn } from 'src/modules/tax/utils/gst-return';
import { loadCreditNotes } from 'src/modules/tax/utils/credit-notes';
import { loadReturnInvoices } from 'src/modules/tax/utils/return-data';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { AnalyticsService } from './analytics.service';
import { AnalyticsTrendsService } from './trends.service';
import { AnalyticsCacheService } from './analytics-cache.service';

const TZ = 'Asia/Kolkata';
const R = 'r-1';
const R_ROLE = USER_ROLES.MANAGER;
/** Thursday 5 Nov 2026, 12:00 IST: October is closed. */
const NOW = new Date('2026-11-05T06:30:00.000Z');

let db: PGlite;
const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);

const gstPricing = (taxable: number, rate: number) => {
  const tax = Math.round(taxable * rate) / 100;
  const half = Math.round((tax / 2) * 100) / 100;
  return {
    subtotal: taxable,
    discountAmount: 0,
    serviceCharge: 0,
    taxRate: rate,
    taxAmount: tax,
    total: Math.round((taxable + tax) * 100) / 100,
    taxBreakdown: {
      items: [
        {
          itemId: 'l1',
          itemName: 'Thali',
          taxCode: '9963',
          taxRate: rate,
          taxableValue: taxable,
          totalTax: tax,
          components: [
            { name: 'CGST', amount: half },
            { name: 'SGST', amount: Math.round((tax - half) * 100) / 100 },
          ],
        },
      ],
      componentTotals: {
        CGST: half,
        SGST: Math.round((tax - half) * 100) / 100,
      },
    },
  };
};

const line = (name: string, qty: number, total: number, extra = {}) => ({
  menuItemId: `mi-${name.toLowerCase()}`,
  name,
  quantity: qty,
  totalPrice: total,
  status: 'served',
  categoryId: 'cat-main',
  ...extra,
});

let seq = 0;
async function order(o: {
  createdAt: string;
  pricing: Record<string, unknown>;
  source?: string;
  staff?: string | null;
  currency?: string;
  invoicedAt?: string | null;
  paymentStatus?: string;
  status?: string;
  items?: unknown[];
  id?: string;
}) {
  const id = o.id ?? `o${++seq}`;
  const invoiced = o.invoicedAt !== null;
  await db.query(
    `INSERT INTO orders (id, business_id, order_number, invoice_number, invoiced_at, created_at, deleted_at,
       currency, status, payment_status, order_source, staff_id, customer_id, pricing, items)
     VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,$9,$10,$11,NULL,$12,$13)`,
    [
      id,
      R,
      `ORD-${id}`,
      invoiced ? `INV-${id}` : null,
      invoiced ? ist(o.invoicedAt ?? o.createdAt) : null,
      ist(o.createdAt),
      o.currency ?? 'INR',
      o.status ?? 'completed',
      o.paymentStatus ?? (invoiced ? 'paid' : 'pending'),
      o.source ?? 'pos',
      o.staff === undefined ? 'u-asha' : o.staff,
      JSON.stringify(o.pricing),
      JSON.stringify(
        o.items ?? [line('Thali', 1, Number(o.pricing.subtotal ?? 0))],
      ),
    ],
  );
  await db.query(
    `INSERT INTO payments (id, business_id, order_id) VALUES ($1,$2,$3)`,
    [`pay-${id}`, R, id],
  );
  return id;
}

async function refund(
  orderId: string,
  amount: number,
  at: string,
  creditNote: number | null = null,
) {
  await db.query(
    `INSERT INTO refunds (id, business_id, payment_id, status, amount, credit_note_amount, refunded_at)
     VALUES ($1,$2,$3,'completed',$4,$5,$6)`,
    [`rf${++seq}`, R, `pay-${orderId}`, amount, creditNote, ist(at)],
  );
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE orders (
      id text PRIMARY KEY, business_id text NOT NULL, order_number text NOT NULL,
      invoice_number text, invoiced_at timestamp(3), supplied_at timestamp(3), created_at timestamp(3) NOT NULL,
      deleted_at timestamp(3), currency text NOT NULL DEFAULT 'INR', status text NOT NULL,
      payment_status text NOT NULL, order_source text NOT NULL DEFAULT 'pos', staff_id text, sales_staff_id text,
      customer_id text, pricing jsonb NOT NULL, items jsonb NOT NULL DEFAULT '[]');
    CREATE TABLE payments (id text PRIMARY KEY, business_id text NOT NULL, order_id text NOT NULL, deleted_at timestamp(3),
      -- UI-4h: the overview's paid-by tile reads these (defaults: not money received, so parity is unchanged).
      method text NOT NULL DEFAULT 'cash', status text NOT NULL DEFAULT 'pending', amount numeric(10,2) NOT NULL DEFAULT 0,
      currency text NOT NULL DEFAULT 'INR', verification text, created_at timestamp(3) NOT NULL DEFAULT now());
    CREATE TABLE refunds (id text PRIMARY KEY, business_id text NOT NULL, payment_id text NOT NULL,
      status text NOT NULL, amount numeric(10,2) NOT NULL, credit_note_amount numeric(10,2), refunded_at timestamp(3) NOT NULL, credit_note_taxable numeric(10,2), credit_note_tax numeric(10,2), method text NOT NULL DEFAULT 'cash');
    CREATE TABLE customers (id text PRIMARY KEY, business_id text NOT NULL, merged_into_id text);
    CREATE TABLE stock_transactions (id text PRIMARY KEY, business_id text NOT NULL, kind text NOT NULL,
      qty_base numeric(14,3) NOT NULL DEFAULT 0, unit_cost_base numeric(14,6),
      value numeric(14,2), performed_at timestamp(3) NOT NULL);
  `);
  await createCatalogTables(db);
  await seedCatalog(db, R, { categories: [{ id: 'cat-main', name: 'Mains' }] });

  // October: GST-shaped bills across sources and staff, paisa rounding.
  const g1 = await order({
    createdAt: '2026-10-02 13:15',
    pricing: gstPricing(847.46, 18),
    source: 'customer_qr',
  });
  await order({
    createdAt: '2026-10-03 20:10',
    pricing: gstPricing(333.33, 5),
    staff: 'u-ravi',
  });
  await order({
    createdAt: '2026-10-06 00:30',
    pricing: gstPricing(1000, 5),
    source: 'online',
    staff: null,
  });
  await order({
    createdAt: '2026-10-09 19:45',
    pricing: gstPricing(1200, 18),
    staff: 'u-gone',
  });
  await order({
    createdAt: '2026-10-12 13:30',
    pricing: gstPricing(560, 5),
    items: [
      line('Dosa', 2, 400),
      line('Lassi', 1.5, 160),
      line('Dosa', 1, 200, { status: 'cancelled' }),
    ],
  });
  for (let d = 13; d <= 31; d++) {
    await order({
      createdAt: `2026-10-${d} ${d % 2 ? '13' : '20'}:20`,
      pricing: gstPricing(100 + d * 10, 5),
      source: d % 3 === 0 ? 'customer_qr' : 'pos',
      staff: d % 4 === 0 ? 'u-ravi' : 'u-asha',
      items: [line(d % 2 ? 'Thali' : 'Paneer', 1, 100 + d * 10)],
    });
  }
  // A legacy unstamped settled bill with discount and service charge.
  await order({
    createdAt: '2026-10-20 14:00',
    invoicedAt: null,
    paymentStatus: 'paid',
    pricing: {
      subtotal: 500,
      discount: 50,
      serviceCharge: 25,
      taxAmount: 23.75,
      taxRate: 5,
      total: 498.75,
    },
  });
  // Refunds in October: a partial credit note on g1, and a September bill.
  await refund(g1, 333.33, '2026-10-10 12:00');
  const sept = await order({
    createdAt: '2026-09-28 12:00',
    pricing: gstPricing(200, 5),
  });
  await refund(sept, 105, '2026-10-02 10:00');
  // Not sales: an unpaid open order, a cancelled order, a USD bill.
  await order({
    createdAt: '2026-10-14 12:00',
    invoicedAt: null,
    status: 'active',
    pricing: { total: 500 },
  });
  await order({
    createdAt: '2026-10-14 12:30',
    invoicedAt: null,
    status: 'cancelled',
    pricing: { total: 200 },
  });
  await order({
    createdAt: '2026-10-15 12:00',
    currency: 'USD',
    pricing: { subtotal: 40, taxAmount: 0, total: 40 },
  });
  // September, lightly, for the previous period.
  for (let d = 1; d <= 30; d += 3) {
    await order({
      createdAt: `2026-09-${String(d).padStart(2, '0')} 13:00`,
      pricing: gstPricing(300, 5),
    });
  }
  // Stock: costed sales and waste in October.
  await db.query(
    `INSERT INTO stock_transactions (id, business_id, kind, qty_base, unit_cost_base, value, performed_at)
     VALUES ('s1',$1,'sale',-4,300.10,-1200.40,$2),('s2',$1,'sale_reversal',1,100.40,100.40,$3),('s3',$1,'waste',-1,75,-75,$3)`,
    [R, ist('2026-10-12 13:31'), ist('2026-10-13 10:00')],
  );
  // November: a costed sale and a sale of an item with no cost (0.00).
  await order({ createdAt: '2026-11-02 13:00', pricing: gstPricing(1000, 5) });
  await db.query(
    `INSERT INTO stock_transactions (id, business_id, kind, qty_base, unit_cost_base, value, performed_at)
     VALUES ('s4',$1,'sale',-1,250,-250,$2),('s5',$1,'sale',-2,0,0,$2)`,
    [R, ist('2026-11-02 13:01')],
  );
}, 60_000);

afterAll(async () => {
  await db?.close();
});

// ── Fakes ───────────────────────────────────────────────────────────────

const USERS = [
  // Renamed since their first order: one row, the current name.
  { id: 'u-asha', name: 'Asha K.' },
  { id: 'u-ravi', name: 'Ravi Menon' },
  // u-gone is no longer a member: "Removed staff".
];

function fakePrisma(features: string[]) {
  return {
    $queryRaw: async <T>(q: Prisma.Sql) =>
      (await db.query(q.text, q.values)).rows as T,
    business: {
      // The analytics context is one read since perf PR 2; answer only the
      // columns asked for.
      findUnique: jest.fn(({ select }: { select: Record<string, boolean> }) =>
        Promise.resolve({
          ...(select.enabledFeatures && { enabledFeatures: features }),
          ...(select.timezone && { timezone: TZ }),
          ...(select.currency && { currency: 'INR' }),
        }),
      ),
    },
    order: {
      findFirst: jest.fn(async () => {
        const r = await db.query<{ created_at: Date }>(
          `SELECT created_at FROM orders WHERE business_id = $1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`,
          [R],
        );
        return r.rows[0] ? { createdAt: r.rows[0].created_at } : null;
      }),
      findMany: jest.fn(() => Promise.resolve([])),
    },
    user: {
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(USERS.filter((u) => where.id.in.includes(u.id))),
      ),
    },
  };
}

const METHODS = [
  'cash',
  'card',
  'upi',
  'net_banking',
  'wallet',
  'razorpay',
  'stripe',
  'other',
];
function fakePayments() {
  const byMethod = Object.fromEntries(
    METHODS.map((m) => [
      m,
      m === 'upi'
        ? { count: 3, gross: 900, refunds: 100, net: 800, amount: 800 }
        : m === 'cash'
          ? { count: 2, gross: 400, refunds: 0, net: 400, amount: 400 }
          : { count: 0, gross: 0, refunds: 0, net: 0, amount: 0 },
    ]),
  );
  return {
    getPaymentSummary: jest.fn(() =>
      Promise.resolve({
        summary: {
          netAmount: 1200,
          grossAmount: 1300,
          settledCount: 5,
          byMethod,
          pendingSelfReportAmount: 0,
          pendingSelfReportCount: 0,
          pendingRefundAmount: 0,
        },
      }),
    ),
  };
}

function build(features = ['expenses', 'inventory']) {
  const prisma = fakePrisma(features);
  const payments = fakePayments();
  const expenses = {
    getSummary: jest.fn(() =>
      Promise.resolve({ approvedAmount: 1500.5, paidAmount: 499.5 }),
    ),
  };
  const drawers = {
    getCurrentSession: jest.fn(() => Promise.resolve({ session: null })),
  };
  const store = new Map<string, unknown>();
  const cacheManager = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
  const cache = new AnalyticsCacheService(cacheManager as never);
  const analytics = new AnalyticsService(
    prisma as never,
    payments as never,
    drawers as never,
    expenses as never,
  );
  const trends = new AnalyticsTrendsService(
    prisma as never,
    analytics,
    payments as never,
    expenses as never,
    cache,
  );
  return { prisma, payments, expenses, analytics, trends, cache, cacheManager };
}

// ── The GST loaders over the same rows (the parity side) ─────────────────

type Row = Record<string, unknown>;
const OPS = new Set(['in', 'gte', 'gt', 'lt', 'lte', 'not', 'equals']);

function matches(row: Row | null | undefined, where: Row): boolean {
  if (!row) return false;
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'OR') return (cond as Row[]).some((c) => matches(row, c));
    if (k === 'AND') return (cond as Row[]).every((c) => matches(row, c));
    const v = row[k];
    if (cond === null) return v === null || v === undefined;
    if (cond instanceof Date) return +(v as Date) === +cond;
    if (typeof cond === 'object' && !Array.isArray(cond)) {
      const c = cond as Row;
      if (Object.keys(c).some((o) => OPS.has(o))) {
        return Object.entries(c).every(([op, x]) => {
          const n = v instanceof Date ? +v : v;
          const m = x instanceof Date ? +x : x;
          switch (op) {
            case 'in':
              return (x as unknown[]).includes(v);
            case 'gte':
              return (n as number) >= (m as number);
            case 'gt':
              return (n as number) > (m as number);
            case 'lt':
              return (n as number) < (m as number);
            case 'lte':
              return (n as number) <= (m as number);
            case 'not':
              return x === null ? v !== null && v !== undefined : v !== x;
            default:
              return v === x;
          }
        });
      }
      return matches(v as Row, c);
    }
    return v === cond;
  });
}

async function gstFor(from: string, to: string) {
  const orders = (await db.query<Row>(`SELECT * FROM orders`)).rows.map(
    (o) => ({
      id: o.id,
      businessId: o.business_id,
      orderNumber: o.order_number,
      invoiceNumber: o.invoice_number,
      invoicedAt: o.invoiced_at,
      createdAt: o.created_at,
      deletedAt: o.deleted_at,
      currency: o.currency,
      status: o.status,
      paymentStatus: o.payment_status,
      customerId: o.customer_id,
      customerInfo: null,
      pricing: o.pricing,
      items: o.items,
    }),
  );
  const payments = (await db.query<Row>(`SELECT * FROM payments`)).rows;
  const refunds = (await db.query<Row>(`SELECT * FROM refunds`)).rows.map(
    (r) => {
      const p: Row = payments.find((x) => x.id === r.payment_id) ?? {};
      return {
        id: r.id,
        businessId: r.business_id,
        status: r.status,
        amount: r.amount,
        creditNoteAmount: r.credit_note_amount,
        refundedAt: r.refunded_at,
        payment: {
          businessId: p.business_id,
          deletedAt: p.deleted_at,
          order: orders.find((o) => o.id === p.order_id) ?? null,
        },
      };
    },
  );
  const fake = {
    order: {
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(orders.filter((o) => matches(o, where))),
    },
    refund: {
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(
          refunds
            .filter((r) => matches(r, where))
            .sort((a, b) => +(a.refundedAt as Date) - +(b.refundedAt as Date)),
        ),
    },
  };
  const range = parseFinanceRange(from, to, TZ);
  const invoices = await loadReturnInvoices(fake as never, R, range, 'INR');
  const creditNotes = await loadCreditNotes(fake as never, R, {
    start: range.start,
    end: range.end,
    timeZone: TZ,
    currency: 'INR',
  });
  return buildGstReturn({
    invoices,
    creditNotes,
    buyers: new Map(),
    timeZone: TZ,
    placeOfSupply: 'KA',
  });
}

const cents = (xs: number[]) =>
  Math.round(xs.reduce((a, x) => a + x * 100, 0)) / 100;
const OCT = { from: '2026-10-01', to: '2026-10-31' };

// ── 1. Parity ───────────────────────────────────────────────────────────

describe('parity: analytics/sales = trend = sources = staff = overview = GST (October)', () => {
  it('to the paisa', async () => {
    const { trends, analytics } = build();
    const [sales, trend, sources, staff, overview, gst] = await Promise.all([
      trends.computeSales(R, OCT, R_ROLE, NOW),
      trends.computeTrend(R, OCT, NOW),
      trends.computeBreakdown(R, { ...OCT, by: 'source' }, NOW),
      trends.computeBreakdown(R, { ...OCT, by: 'staff', limit: '50' }, NOW),
      analytics.getOverview(R, OCT, R_ROLE, NOW),
      gstFor(OCT.from, OCT.to),
    ]);
    const gstNet =
      Math.round((gst.invoices.invoiceValue - gst.creditNotes.value) * 100) /
      100;

    // The worked example for the PR: 25 bills worth 11,286.75, two credit
    // notes worth 438.33 (333.33 on a 2 Oct bill, 105 on a September one),
    // net sales 10,848.42 incl. tax 735.11 on taxable 10,113.31.
    expect(gst.invoices.invoiceCount).toBe(25);
    expect(gst.creditNotes.count).toBe(2);
    expect(gst.invoices.invoiceValue).toBe(11286.75);
    expect(gstNet).toBe(10848.42);
    expect(gst.net.taxableValue).toBe(10113.31);
    expect(gst.netTaxLiability).toBe(735.11);
    expect(sales.figures.averageBill.value).toBe(451.47);
    expect(sales.summary.grossSales).toBe(gst.invoices.invoiceValue);
    expect(sales.summary.refunds).toBe(gst.creditNotes.value);
    expect(sales.summary.netSales).toBe(gstNet);
    expect(sales.summary.bills).toBe(gst.invoices.invoiceCount);
    expect(sales.summary.taxableValue).toBe(gst.net.taxableValue);
    expect(sales.summary.tax).toBe(gst.netTaxLiability);

    // Strip, trend total, Σ trend points, Σ sources, Σ staff, overview.
    expect(sales.figures.netSales.value).toBe(gstNet);
    expect(trend.total.netSales).toBe(gstNet);
    expect(cents(trend.points.map((p) => p.netSales))).toBe(gstNet);
    expect(cents(trend.points.map((p) => p.grossSales))).toBe(
      gst.invoices.invoiceValue,
    );
    expect(cents(trend.points.map((p) => p.refunds))).toBe(
      gst.creditNotes.value,
    );
    expect(trend.points.reduce((a, p) => a + p.bills, 0)).toBe(
      gst.invoices.invoiceCount,
    );
    expect(sources.total.value).toBe(gstNet);
    expect(cents(sources.rows.map((r) => r.value))).toBe(gstNet);
    expect(staff.total.value).toBe(gstNet);
    expect(cents(staff.rows.map((r) => r.value))).toBe(gstNet);
    expect(overview.figures.netSales.value).toBe(gstNet);
    expect(overview.figures.bills.value).toBe(sales.figures.bills.value);
    expect(overview.figures.averageBill.value).toBe(
      sales.figures.averageBill.value,
    );

    // USD is excluded and counted, everywhere money is summed.
    expect(sales.excluded).toEqual({ count: 1, currencies: ['USD'] });
    expect(trend.excluded).toEqual(sales.excluded);
  });
});

// ── 2. Comparison and buckets ───────────────────────────────────────────

describe('trend: comparison, buckets, business days', () => {
  it('31 daily points with the previous 31 days as the ghost, bucket for bucket', async () => {
    const { trends } = build();
    const t = await trends.computeTrend(R, OCT, NOW);
    expect(t.grain).toBe('day');
    expect(t.comparison).toEqual({
      mode: 'previous_period',
      from: '2026-08-31',
      to: '2026-09-30',
      cutoff: null,
    });
    expect(t.points).toHaveLength(31);
    expect(t.points[0]).toMatchObject({
      from: '2026-10-01',
      previous: { from: '2026-08-31' },
    });
    expect(t.points[1].previous).toMatchObject({
      from: '2026-09-01',
      bills: 1,
    });
    expect(t.open).toBe(false);
    // The 00:30 IST bill is 6 Oct's, not 5 Oct's (its UTC date).
    expect(t.points.find((p) => p.from === '2026-10-05').bills).toBe(0);
    expect(t.points.find((p) => p.from === '2026-10-06').grossSales).toBe(1050);
    expect(t.netSalesChange.previous).toBe(t.previousTotal.netSales);
  });

  it('compare=week on a 7-day range: the same days a week earlier', async () => {
    const { trends } = build();
    const t = await trends.computeTrend(
      R,
      { from: '2026-10-12', to: '2026-10-18', compare: 'week' },
      NOW,
    );
    expect(t.comparison.mode).toBe('previous_week');
    expect(t.comparison.from).toBe('2026-10-05');
    expect(t.points[0].previous.from).toBe('2026-10-05');
  });

  it('beyond 92 days the grain is weekly, from the range start', async () => {
    const { trends } = build();
    const t = await trends.computeTrend(
      R,
      { from: '2026-07-01', to: '2026-10-31' },
      NOW,
    );
    expect(t.grain).toBe('week');
    expect(t.points[0]).toMatchObject({ from: '2026-07-01', to: '2026-07-07' });
    expect(t.points.at(-1)).toMatchObject({
      from: '2026-10-28',
      to: '2026-10-31',
    });
    expect(cents(t.points.map((p) => p.netSales))).toBe(t.total.netSales);
  });

  it('a range ending today is open: the comparison stops at the same time', async () => {
    const { trends } = build();
    const now = new Date('2026-10-14T08:35:00.000Z'); // 14 Oct, 14:05 IST
    const t = await trends.computeTrend(
      R,
      { from: '2026-10-08', to: '2026-10-14' },
      now,
    );
    expect(t.open).toBe(true);
    expect(t.comparison.cutoff).toBe('14:05');
  });

  it('heatmap: the 00:30 IST order is Tuesday 00:00; history gate at 14 days', async () => {
    const { trends } = build();
    const h = await trends.computeHeatmap(R, OCT, NOW);
    expect(h.cells.find((c) => c.weekday === 2 && c.hour === 0).orders).toBe(1);
    expect(h.totalOrders).toBe(h.cells.reduce((a, c) => a + c.orders, 0));
    expect(h.weekdayDays).toEqual([4, 4, 4, 5, 5, 5, 4]);
    expect(h.firstOrderOn).toBe('2026-09-01');
    expect(h.enoughHistory).toBe(true);
    const early = await trends.computeHeatmap(
      R,
      { from: '2026-09-01', to: '2026-09-10' },
      NOW,
    );
    expect(early.enoughHistory).toBe(false);
  });
});

// ── 3. Breakdowns ───────────────────────────────────────────────────────

describe('breakdowns', () => {
  it('items: cancelled lines out, fractional quantities, "Other" = total − listed (server)', async () => {
    const { trends } = build();
    const b = await trends.computeBreakdown(
      R,
      { ...OCT, by: 'item', limit: '2' },
      NOW,
    );
    expect(b.metric).toBe('item_sales');
    const dosa = await trends.computeBreakdown(
      R,
      { ...OCT, by: 'item', limit: '50' },
      NOW,
    );
    expect(dosa.rows.find((r) => r.label === 'Dosa')).toMatchObject({
      quantity: 2,
      value: 400,
    });
    expect(dosa.rows.find((r) => r.label === 'Lassi')).toMatchObject({
      quantity: 1.5,
    });
    expect(b.rows).toHaveLength(2);
    expect(b.other).not.toBeNull();
    expect(cents([...b.rows.map((r) => r.value), b.other.value])).toBe(
      b.total.value,
    );
    expect(b.other.rows).toBe(dosa.rows.length - 2);
  });

  it('items and categories say what another currency left out', async () => {
    const { trends } = build();
    for (const by of ['item', 'category'] as const) {
      const b = await trends.computeBreakdown(R, { ...OCT, by }, NOW);
      expect(b.excluded).toEqual({ count: 1, currencies: ['USD'] });
    }
  });

  it('staff: by id with the current name; removed member and "No staff" rows close the sum', async () => {
    const { trends } = build();
    const b = await trends.computeBreakdown(
      R,
      { ...OCT, by: 'staff', limit: '50' },
      NOW,
    );
    const labels = b.rows.map((r) => r.label);
    expect(labels.filter((l) => l === 'Asha K.')).toHaveLength(1);
    expect(labels).toEqual(
      expect.arrayContaining(['Ravi Menon', 'Removed staff', 'No staff']),
    );
    expect(b.rows.find((r) => r.label === 'No staff').count).toBe(1);
    expect(
      b.rows.find((r) => r.label === 'Asha K.').averageBill,
    ).not.toBeNull();
  });

  it('sources: labelled, sum to net sales', async () => {
    const { trends } = build();
    const b = await trends.computeBreakdown(R, { ...OCT, by: 'source' }, NOW);
    expect(b.rows.map((r) => r.label).sort()).toEqual(['Online', 'POS', 'QR']);
    expect(b.other).toBeNull();
  });

  it('payment methods: Finance summary, all 8 buckets, `other` always listed', async () => {
    const { trends, payments } = build();
    const b = await trends.computeBreakdown(R, { ...OCT, by: 'method' }, NOW);
    expect(payments.getPaymentSummary).toHaveBeenCalledWith(R, OCT);
    expect(b.metric).toBe('money_taken');
    // Every ORDER_PAYMENT_METHODS bucket, including AG-02 `aggregator`.
    expect(b.rows).toHaveLength(9);
    expect(b.rows[0]).toMatchObject({
      key: 'upi',
      value: 800,
      refunds: 100,
      share: 66.7,
    });
    expect(b.rows.map((r) => r.key)).toContain('other');
    expect(b.total).toEqual({
      value: 1200,
      quantity: null,
      count: 5,
      grossSales: 1300,
    });
  });
});

// ── 4. Sales blocks and optional features ───────────────────────────────

describe('analytics/sales blocks', () => {
  it('voids, cancellation rate, customers and costs (profit after stock cost)', async () => {
    const { trends } = build();
    const s = await trends.computeSales(R, OCT, R_ROLE, NOW);
    expect(s.voids).toEqual({ lines: 1, quantity: 1, value: 200 });
    // One cancelled order among everything created in October.
    expect(s.figures.cancellationRate.cancelled).toBe(1);
    expect(s.figures.cancellationRate.created).toBe(s.orders.orders + 1);
    expect(s.figures.cancellationRate.value).toBeCloseTo(
      Math.round((1 / s.figures.cancellationRate.created) * 1000) / 10,
      5,
    );
    expect(s.customers.walkInBills).toBe(25);
    expect(s.costs).toMatchObject({
      expenses: 2000,
      costOfSales: 1100,
      wastage: 75,
      profitIncludesStockCost: true,
    });
    expect(s.costs.profit).toBe(
      Math.round((s.summary.taxableValue - 2000 - 1100) * 100) / 100,
    );
    expect(s.costs.foodCostPct).toBe(
      Math.round((1100 / s.summary.taxableValue) * 1000) / 10,
    );
  });

  it('features off: no cost block and its sources are never read', async () => {
    const { trends, expenses } = build([]);
    const spy = jest.spyOn(db, 'query');
    const s = await trends.computeSales(R, OCT, R_ROLE, NOW);
    expect(s.costs).toBeNull();
    expect(s.features).toEqual({ expenses: false, inventory: false });
    expect(expenses.getSummary).not.toHaveBeenCalled();
    expect(
      spy.mock.calls.some(([sql]) => /stock_transactions/.test(String(sql))),
    ).toBe(false);
    spy.mockRestore();
  });

  it('expenses on, inventory off: "profit before stock cost"', async () => {
    const { trends } = build(['expenses']);
    const s = await trends.computeSales(R, OCT, R_ROLE, NOW);
    expect(s.costs).toMatchObject({
      expenses: 2000,
      costOfSales: null,
      foodCostPct: null,
      wastage: null,
      profitIncludesStockCost: false,
    });
  });

  it('partly costed: cost of sales said partial, never taken off profit or turned into food cost', async () => {
    const { trends } = build();
    const s = await trends.computeSales(
      R,
      { from: '2026-11-01', to: '2026-11-04' },
      R_ROLE,
      NOW,
    );
    expect(s.costs).toMatchObject({
      costOfSales: 250,
      costOfSalesPartial: true,
      foodCostPct: null,
      profitIncludesStockCost: false,
    });
    expect(s.costs?.profit).toBe(
      Math.round((s.summary.taxableValue - 2000) * 100) / 100,
    );
  });

  it('compare=week is refused beyond 7 days', async () => {
    const { trends } = build();
    await expect(
      trends.computeSales(R, { ...OCT, compare: 'week' }, R_ROLE, NOW),
    ).rejects.toMatchObject({
      response: { code: 'ANALYTICS_COMPARE_INVALID' },
    });
  });
});

// ── 5. Cache (BE-ANA-11) ────────────────────────────────────────────────

describe('role floor (§4): the service refuses STAFF and ACCOUNTANT too', () => {
  it.each([USER_ROLES.STAFF, USER_ROLES.ACCOUNTANT, ''])(
    '%s → 403 ROLE_REQUIRED, nothing computed',
    (role) => {
      const { trends, payments } = build();
      for (const call of [
        () => trends.getSales(R, OCT, role),
        () => trends.getTrend(R, OCT, role),
        () => trends.getBreakdown(R, { ...OCT, by: 'method' }, role),
        () => trends.getHeatmap(R, OCT, role),
      ]) {
        expect(call).toThrow(
          expect.objectContaining({
            response: expect.objectContaining({
              code: 'ROLE_REQUIRED',
            }) as unknown,
          }),
        );
      }
      expect(payments.getPaymentSummary).not.toHaveBeenCalled();
    },
  );
});

describe('range cache', () => {
  it('serves the cached figures with their asOf; an order event invalidates', async () => {
    const { trends, cache, payments } = build();
    const a = await trends.getBreakdown(R, { ...OCT, by: 'method' }, R_ROLE);
    const b = await trends.getBreakdown(R, { ...OCT, by: 'method' }, R_ROLE);
    expect(b.asOf).toBe(a.asOf);
    expect(payments.getPaymentSummary).toHaveBeenCalledTimes(1);
    // A different role is a different entry (role-shaped responses never leak).
    await trends.getBreakdown(
      R,
      { ...OCT, by: 'method' },
      USER_ROLES.RESTAURANT_OWNER,
    );
    expect(payments.getPaymentSummary).toHaveBeenCalledTimes(2);

    await cache.onOrderEvent({ businessId: R, cause: 'refund' });
    await trends.getBreakdown(R, { ...OCT, by: 'method' }, R_ROLE);
    expect(payments.getPaymentSummary).toHaveBeenCalledTimes(3);
  });

  it('a broken cache never fails the request', async () => {
    const { trends } = build();
    const broken = new AnalyticsCacheService({
      get: () => Promise.reject(new Error('redis down')),
      set: () => Promise.reject(new Error('redis down')),
    } as never);
    (trends as unknown as { cache: AnalyticsCacheService }).cache = broken;
    await expect(trends.getHeatmap(R, OCT, R_ROLE)).resolves.toMatchObject({
      totalOrders: expect.any(Number) as unknown,
    });
  });
});
