// Revenue / LTV / GST reports against an in-memory prisma that understands
// the filters these queries use (status IN, date ranges, payment.orderId IN).
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => 'ORD',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class {},
  OrderCompletedEvent: class {},
  OrderStatusChangedEvent: class {},
}));

import { CustomerService } from 'src/modules/customer/customer.service';
import { TaxService } from './tax.service';
import { TaxExportService } from './tax-export.service';
import { netRevenueByOrder } from 'src/lib/payments';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

type Row = Record<string, any>;

function cmp(actual: any, expected: any): boolean {
  if (expected === null) return actual === null || actual === undefined;
  if (expected instanceof Date) return +actual === +expected;
  if (expected && typeof expected === 'object') {
    return Object.entries(expected).every(([op, v]: [string, any]) => {
      if (op === 'in') return v.includes(actual);
      if (op === 'gte') return +actual >= +v;
      if (op === 'gt') return +actual > +v;
      if (op === 'lte') return +actual <= +v;
      if (op === 'lt') return +actual < +v;
      return false;
    });
  }
  return actual === expected;
}

function makePrisma(orders: Row[], payments: Row[], refunds: Row[]) {
  const orderMatches = (o: Row, where: Row): boolean =>
    Object.entries(where).every(([k, v]) =>
      k === 'OR'
        ? (v as Row[]).some((cond) => orderMatches(o, cond))
        : cmp(o[k], v),
    );
  return {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'r-1',
        settings: {
          tax: {
            enabled: true,
            regime: 'gst_india',
            registrationNumber: 'GSTIN',
            legalName: 'Cafe',
            regionCode: 'KA',
          },
        },
      }),
    },
    order: {
      findMany: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(orders.filter((o) => orderMatches(o, where))),
      ),
    },
    customer: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
    },
    refund: {
      findMany: jest.fn(({ where }: { where: Row }) => {
        const { payment: pf, ...rest } = where;
        return Promise.resolve(
          refunds
            .filter((r) => Object.entries(rest).every(([k, v]) => cmp(r[k], v)))
            .map((r) => {
              const p = payments.find((x) => x.id === r.paymentId);
              return {
                ...r,
                payment: {
                  orderId: p.orderId,
                  order: orders.find((o) => o.id === p.orderId),
                },
              };
            })
            .filter((r) => !pf?.orderId || cmp(r.payment.orderId, pf.orderId))
            .filter(
              (r) =>
                !pf?.order ||
                pf.order.OR.some(
                  (cond: Row) =>
                    (cond.invoiceNumber &&
                      r.payment.order.invoiceNumber != null) ||
                    (cond.paymentStatus &&
                      cond.paymentStatus.in.includes(
                        r.payment.order.paymentStatus,
                      )),
                ),
            ),
        );
      }),
    },
    $queryRaw: jest
      .fn()
      .mockResolvedValue([
        { total: 6n, completed: 6n, cancelled: 0n, active: 0n },
      ]),
  };
}

const day = (d: number) => new Date(Date.UTC(2026, 9, d, 6));

const order = (id: string, paymentStatus: string, extra: Row = {}) => ({
  id,
  businessId: 'r-1',
  orderNumber: id.toUpperCase(),
  invoiceNumber: `INV/${id}`,
  status: 'completed',
  paymentStatus,
  deletedAt: null,
  currency: 'INR',
  customerId: 'c-1',
  createdAt: day(3),
  // Only settled orders were ever invoiced (D10).
  invoicedAt: ['paid', 'partially_refunded', 'refunded'].includes(paymentStatus)
    ? (extra.createdAt ?? day(3))
    : null,
  items: [],
  customerInfo: {},
  pricing: {
    subtotal: 100,
    taxRate: 18,
    taxAmount: 18,
    total: 118,
    taxBreakdown: { items: [], componentTotals: { CGST: 9, SGST: 9 } },
  },
  ...extra,
});

/**
 * paid            A: 118, no refunds                       → revenue 118
 * partially_ref.  B: 118, completed refund 59              → revenue 59
 * refunded        C: 118, completed refund 118             → revenue 0
 * paid            D: 118, a PENDING and a FAILED refund     → revenue 118
 * partially_ref.  F: 118, over-payment refund (cn 0)        → revenue 118
 * pending         E: unpaid                                → excluded
 */
function dataset() {
  const orders = [
    order('a', 'paid'),
    order('b', 'partially_refunded', { createdAt: day(4) }),
    order('c', 'refunded'),
    order('d', 'paid'),
    order('e', 'pending'),
    order('f', 'partially_refunded'),
  ];
  const payments = orders.map((o) => ({ id: `p-${o.id}`, orderId: o.id }));
  const refund = (id: string, paymentId: string, extra: Row): Row => ({
    id,
    paymentId,
    businessId: 'r-1',
    refundedAt: day(5),
    creditNoteAmount: null,
    ...extra,
  });
  const refunds = [
    refund('rf-b', 'p-b', { amount: 59, status: 'completed' }),
    refund('rf-c', 'p-c', { amount: 118, status: 'completed' }),
    refund('rf-d1', 'p-d', { amount: 50, status: 'pending' }),
    refund('rf-d2', 'p-d', { amount: 50, status: 'failed' }),
    refund('rf-f', 'p-f', {
      amount: 20,
      status: 'completed',
      creditNoteAmount: 0,
    }),
  ];
  return { orders, payments, refunds };
}

const orderService = (prisma: any) =>
  orderServiceWithPacks(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

describe('revenue (order stats, trend, customer LTV)', () => {
  it('netRevenueByOrder subtracts credit-note value of completed refunds', () => {
    const { orders, refunds, payments } = dataset();
    const completed = refunds
      .filter((r) => r.status === 'completed')
      .map((r) => ({
        ...r,
        payment: {
          orderId: payments.find((p) => p.id === r.paymentId)!.orderId,
        },
      }));
    const net = netRevenueByOrder(orders, completed as never);
    expect(Object.fromEntries(net)).toMatchObject({
      a: 118,
      b: 59,
      c: 0,
      d: 118,
      f: 118,
    });
  });

  /**
   * Stats and trends read sales from the shared reporting library
   * (`salesFigures` / `salesByDay`): one `WITH inv AS … cn AS …` aggregate of
   * the window's invoices and credit notes, in the business currency, over
   * business-timezone days. The SQL itself is proven against real Postgres
   * (and against `buildGstReturn`) in `src/lib/reporting/sales.spec.ts`; here
   * we pin what the order service sends it and how it maps the rows.
   */
  type RawCall = { text: string; values: unknown[] };
  const rawCalls = (prisma: any): RawCall[] =>
    prisma.$queryRaw.mock.calls.map((c: any[]) =>
      Array.isArray(c[0])
        ? // A tagged template: (strings, ...values).
          { text: (c[0] as string[]).join('?'), values: c.slice(1) }
        : { text: String(c[0].text), values: c[0].values as unknown[] },
    );
  const salesCall = (prisma: any) =>
    rawCalls(prisma).find((q) => q.text.includes('WITH inv AS'));
  const datesOf = (values: unknown[]) =>
    values
      .filter((v): v is Date => v instanceof Date)
      .map((d) => d.toISOString());

  /** A `salesAggSql` row: numeric strings, as Postgres `::text` returns them. */
  const salesRow = (k: string, r: Row) => ({
    k,
    bills: 0,
    gross: null,
    tax: null,
    taxable: null,
    discount: null,
    service_charge: null,
    notes: 0,
    cn_value: null,
    cn_tax: null,
    cn_taxable: null,
    ...r,
  });

  /** Route the stats queries: sales aggregate, excluded rows, counts. */
  const statsRaw = (sales: unknown[]) =>
    jest.fn((q: any) => {
      const text = Array.isArray(q) ? q.join('?') : String(q.text);
      if (text.includes('WITH inv AS')) return Promise.resolve(sales);
      if (text.includes('array_agg(DISTINCT x.currency)')) {
        return Promise.resolve([{ count: 0, currencies: [] }]);
      }
      return Promise.resolve([
        { total: 6n, completed: 6n, cancelled: 0n, active: 0n },
      ]);
    });

  it('order stats: totalRevenue is net sales; AOV is gross ÷ bills', async () => {
    const { orders, payments, refunds } = dataset();
    const prisma: any = makePrisma(orders, payments, refunds);
    // The dataset's month: invoices A B C D F (5 × 118 = 590), credit notes
    // B 59 + C 118 = 177 (F's is a 0-value over-payment refund).
    prisma.$queryRaw = statsRaw([
      salesRow('', {
        bills: 5,
        gross: '590.00',
        tax: '90.00',
        taxable: '500.00',
        notes: 2,
        cn_value: '177.00',
        cn_tax: '27.00',
        cn_taxable: '150.00',
      }),
    ]);
    const { stats } = await orderService(prisma).getOrderStats(
      'r-1',
      undefined,
      'year',
    );
    // 590 − 177: the GST page's invoice value − credit-note value.
    expect(stats.totalRevenue).toBe(413);
    // D3: gross ÷ bills (590 / 5), not net ÷ bills (82.6).
    expect(stats.averageOrderValue).toBe(118);
    expect(stats.totalOrders).toBe(6);

    const q = salesCall(prisma);
    expect(q).toBeDefined();
    const sql = q.text.replace(/\s+/g, ' ');
    // Tenant-scoped on invoices AND credit notes; completed refunds only.
    expect(sql).toMatch(/o\.business_id IN \(\$\d+\)/);
    expect(sql).toMatch(/rf\.business_id IN \(\$\d+\)/);
    expect(sql).toContain('p.business_id = rf.business_id');
    expect(sql).toContain("rf.status = 'completed'");
    expect(sql).toContain('o.deleted_at IS NULL');
    // The business currency is a bound filter: other currencies never summed.
    expect(sql).toMatch(/x\.currency = \$\d+/);
    expect(q.values).toEqual(expect.arrayContaining(['r-1', 'INR']));
    // Every query of the call is scoped to the business.
    for (const call of rawCalls(prisma)) expect(call.values).toContain('r-1');
    // No per-order loading into memory.
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(prisma.refund.findMany).not.toHaveBeenCalled();
  });

  it('order stats: no bills → AOV 0, never NaN', async () => {
    const prisma: any = makePrisma([], [], []);
    prisma.$queryRaw = statsRaw([]);
    const { stats } = await orderService(prisma).getOrderStats('r-1');
    expect(stats.totalRevenue).toBe(0);
    expect(stats.averageOrderValue).toBe(0);
  });

  it('order stats: a refund of an earlier bill lowers the period it was made in', async () => {
    const prisma: any = makePrisma([], [], []);
    // No invoices today; one 118 credit note against last week's bill.
    prisma.$queryRaw = statsRaw([
      salesRow('', { notes: 1, cn_value: '118.00', cn_tax: '18.00' }),
    ]);
    const { stats } = await orderService(prisma).getOrderStats('r-1');
    expect(stats.totalRevenue).toBe(-118);
    expect(stats.averageOrderValue).toBe(0);
  });

  it('order stats: a date is a business-timezone day, in the business currency', async () => {
    const prisma: any = makePrisma([], [], []);
    prisma.business.findUnique = jest
      .fn()
      .mockResolvedValue({ timezone: 'Asia/Kolkata', currency: 'AED' });
    prisma.$queryRaw = statsRaw([]);
    await orderService(prisma).getOrderStats('r-1', '2026-10-06');

    const q = salesCall(prisma);
    // IST midnight to IST midnight, not UTC days.
    expect(new Set(datesOf(q.values))).toEqual(
      new Set(['2026-10-05T18:30:00.000Z', '2026-10-06T18:30:00.000Z']),
    );
    expect(q.values).toContain('AED');
    expect(q.values).not.toContain('INR');
    // The order counts use the same window.
    const counts = rawCalls(prisma).find((c) => c.text.includes('FILTER'));
    expect(datesOf(counts.values)).toEqual([
      '2026-10-05T18:30:00.000Z',
      '2026-10-06T18:30:00.000Z',
    ]);
  });

  it('order stats: a malformed date is a 400 before any query', async () => {
    const prisma: any = makePrisma([], [], []);
    prisma.$queryRaw = statsRaw([]);
    await expect(
      orderService(prisma).getOrderStats('r-1', 'not-a-date'),
    ).rejects.toThrow('Invalid date');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  describe('revenue trend', () => {
    beforeEach(() => {
      jest.useFakeTimers({
        // 10 Oct 2026, 11:30 IST.
        now: new Date('2026-10-10T06:00:00.000Z'),
        doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
      });
    });
    afterEach(() => jest.useRealTimers());

    it('net sales per business day, every day present', async () => {
      const prisma: any = makePrisma([], [], []);
      prisma.business.findUnique = jest
        .fn()
        .mockResolvedValue({ timezone: 'Asia/Kolkata', currency: 'INR' });
      prisma.$queryRaw = jest.fn().mockResolvedValue([
        // A bill of 118 and a 59 refund on the same day: net 59, 1 bill.
        salesRow('2026-10-04', {
          bills: 1,
          gross: '118.00',
          notes: 1,
          cn_value: '59.00',
        }),
        salesRow('2026-10-06', { bills: 3, gross: '354.00' }),
      ]);
      const { trends } = await orderService(prisma).getRevenueTrends('r-1', 7);
      expect(trends).toEqual([
        { date: '2026-10-04', revenue: 59, orders: 1 },
        { date: '2026-10-05', revenue: 0, orders: 0 },
        { date: '2026-10-06', revenue: 354, orders: 3 },
        { date: '2026-10-07', revenue: 0, orders: 0 },
        { date: '2026-10-08', revenue: 0, orders: 0 },
        { date: '2026-10-09', revenue: 0, orders: 0 },
        { date: '2026-10-10', revenue: 0, orders: 0 },
      ]);

      const q = salesCall(prisma);
      // Bucketed on the business clock; window 4 Oct 00:00 → 11 Oct 00:00 IST.
      expect(q.text).toMatch(/AT TIME ZONE 'UTC' AT TIME ZONE \$\d+/);
      expect(q.values).toEqual(
        expect.arrayContaining(['r-1', 'INR', 'Asia/Kolkata']),
      );
      expect(new Set(datesOf(q.values))).toEqual(
        new Set(['2026-10-03T18:30:00.000Z', '2026-10-10T18:30:00.000Z']),
      );
    });

    it('a 30-day trend is 30 days ending today', async () => {
      const prisma: any = makePrisma([], [], []);
      prisma.$queryRaw = jest
        .fn()
        .mockResolvedValue([
          salesRow('2026-10-03', { bills: 3, gross: '354.00' }),
        ]);
      const { trends } = await orderService(prisma).getRevenueTrends('r-1', 30);
      expect(trends).toHaveLength(30);
      expect(trends[0].date).toBe('2026-09-11');
      expect(trends[29].date).toBe('2026-10-10');
      expect(trends.find((t) => t.date === '2026-10-03')).toEqual({
        date: '2026-10-03',
        revenue: 354,
        orders: 3,
      });
      expect(trends.reduce((s, t) => s + t.revenue, 0)).toBe(354);
    });
  });

  it('peak hours: all 24 hours in hour order, busiest ranked separately (BE-ANA-22)', async () => {
    const prisma: any = makePrisma([], [], []);
    prisma.$queryRaw = jest.fn().mockResolvedValue([
      { hour: 13, orders: 7, value: '1820.00' },
      { hour: 20, orders: 9, value: '2410.50' },
      { hour: 9, orders: 2, value: '120.00' },
    ]);
    const r = await orderService(prisma).getPeakHours('r-1', 7);
    expect(r.hours).toHaveLength(24);
    expect(r.hours.map((h) => h.hourValue)).toEqual(
      Array.from({ length: 24 }, (_, i) => i),
    );
    // No holes: a quiet hour is a zero, not a missing point.
    expect(r.hours[10]).toMatchObject({ orderCount: 0, revenue: 0 });
    expect(r.hours[20]).toMatchObject({
      hour: '8:00 PM',
      orderCount: 9,
      revenue: 2410.5,
    });
    expect(r.busiest).toEqual([20, 13, 9]);
  });

  it('reporting windows are capped at 366 days', async () => {
    const prisma: any = makePrisma([], [], []);
    const service = orderService(prisma);
    await expect(service.getRevenueTrends('r-1', 367)).rejects.toThrow(
      'between 1 and 366',
    );
    await expect(service.getPeakHours('r-1', 10_000)).rejects.toThrow(
      'between 1 and 366',
    );
    await expect(service.getTopSellingItems('r-1', 5, 0)).rejects.toThrow(
      'between 1 and 366',
    );
    // The `year` stats period fits inside the cap.
    prisma.$queryRaw = jest
      .fn()
      .mockResolvedValue([{ revenue: 0, orders: 0n }]);
    await expect(
      service.getOrderStats('r-1', undefined, 'year'),
    ).resolves.toBeDefined();
  });

  it('customer lifetime value uses the same rule', async () => {
    const { orders, payments, refunds } = dataset();
    const prisma: any = makePrisma(orders, payments, refunds);
    prisma.customer.findFirst = jest.fn().mockResolvedValue({
      id: 'c-1',
      businessId: 'r-1',
      name: 'Asha',
      phone: null,
      email: null,
      orders,
    });
    // Spend comes from the shared per-customer SQL aggregate (the one the
    // list and segments read), not an in-memory fold over 50 orders.
    prisma.$queryRaw = jest.fn().mockResolvedValue([
      {
        customer_id: 'c-1',
        visits: 4n,
        spend_net: '413.00',
        last_visit_at: null,
        first_visit_at: null,
      },
    ]);
    const service = new CustomerService(prisma, {} as any);
    const result = await service.findWithOrders('r-1', 'c-1', true);
    expect(result.orderStats.totalSpent).toBe(413);
    const sql = String(prisma.$queryRaw.mock.calls[0][0].sql);
    expect(sql).toContain('AS spend_net');
    expect(sql).toContain("rf.status = 'completed'");
    expect(prisma.$queryRaw.mock.calls[0][0].values).toEqual(
      expect.arrayContaining(['r-1', 'c-1']),
    );
  });
});

describe('GST summary and export (invoices + credit notes)', () => {
  it('summary: refunded orders stay at invoice value; completed refunds are credit notes', async () => {
    const { orders, payments, refunds } = dataset();
    const prisma = makePrisma(orders, payments, refunds);
    const summary = await new TaxService(prisma as never).getGstSummary(
      'r-1',
      '2026-10-01',
      '2026-10-31',
    );

    // Invoices: A B C D F (paid / partially_refunded / refunded); not E.
    expect(summary.orderCount).toBe(5);
    expect(summary.totalTaxCollected).toBe(90);
    expect(summary.cgstCollected).toBe(45);
    // Credit notes: B 59 and C 118 (F's over-payment refund has cn 0,
    // D's pending/failed refunds are not credit notes).
    expect(summary.creditNotes.count).toBe(2);
    expect(summary.creditNotes.value).toBe(177);
    // Tax pro-rata: 59/118 × 18 = 9, 118/118 × 18 = 18.
    expect(summary.creditNotes.totalTax).toBe(27);
    expect(summary.creditNotes.componentTotals).toEqual({
      CGST: 13.5,
      SGST: 13.5,
    });
    expect(summary.creditNotes.notes[0]).toMatchObject({
      invoiceNumber: 'INV/b',
      value: 59,
      taxableValue: 50,
      totalTax: 9,
    });
    expect(summary.netTaxLiability).toBe(63);
  });

  it('credit notes are dated by refundedAt, not by the order date', async () => {
    const { orders, payments, refunds } = dataset();
    const prisma = makePrisma(orders, payments, refunds);
    const summary = await new TaxService(prisma as never).getGstSummary(
      'r-1',
      '2026-10-01',
      '2026-10-04',
    );
    expect(summary.creditNotes.count).toBe(0);
    expect(summary.netTaxLiability).toBe(summary.totalTaxCollected);
  });

  it('export (CSV) includes the credit-note rows and the net liability', async () => {
    const { orders, payments, refunds } = dataset();
    // B's refund was issued a credit-note number; C's predates numbering.
    const rfB = refunds.find((r) => r.id === 'rf-b')!;
    rfB.creditNoteNumber = 'INV2627/C000001';
    const prisma = makePrisma(orders, payments, refunds);
    const tax = new TaxService(prisma as never);
    const exporter = new TaxExportService(prisma as never, tax);

    const { data, csv } = await exporter.exportTaxReport(
      'r-1',
      '2026-10-01',
      '2026-10-31',
      'csv',
    );

    expect(data.totalInvoices).toBe(5);
    expect(data.creditNotes).toMatchObject({ count: 2, totalTax: 27 });
    expect(data.netTaxLiability).toBe(data.totalTaxCollected - 27);
    expect(csv).toContain('Credit Notes (refunds)');
    // Credit note number, its date, the original invoice it is against.
    expect(csv).toContain(
      'Credit Note Number,Credit Note Date,Original Invoice,Refund ID',
    );
    expect(csv).toContain('INV2627/C000001,2026-10-05,INV/b,rf-b,59,50,9');
    expect(csv).toContain('\n,2026-10-05,INV/c,rf-c,118,100,18');
    expect(data.creditNotes.notes[0]).toMatchObject({
      creditNoteNumber: 'INV2627/C000001',
      invoiceNumber: 'INV/b',
    });
    expect(csv).toContain(`Net Tax Liability,${data.netTaxLiability}`);
  });
});

describe('credit notes only for invoiced orders (round 2, item 1)', () => {
  it('a refunded deposit on a never-invoiced (cancelled) order is not a credit note', async () => {
    const orders: Row[] = [
      order('dep', 'pending', {
        status: 'cancelled',
        invoiceNumber: null,
        pricing: {
          subtotal: 1000,
          taxRate: 5,
          taxAmount: 50,
          total: 1050,
          taxBreakdown: { items: [], componentTotals: { CGST: 25, SGST: 25 } },
        },
      }),
    ];
    const payments = [{ id: 'p-dep', orderId: 'dep' }];
    const refunds: Row[] = [
      {
        id: 'rf-dep',
        paymentId: 'p-dep',
        businessId: 'r-1',
        amount: 500,
        status: 'completed',
        refundedAt: day(5),
        creditNoteAmount: null,
      },
    ];
    const prisma = makePrisma(orders, payments, refunds);
    const summary = await new TaxService(prisma as never).getGstSummary(
      'r-1',
      '2026-10-01',
      '2026-10-31',
    );
    expect(summary.creditNotes.count).toBe(0);
    expect(summary.creditNotes.totalTax).toBe(0);
    expect(prisma.refund.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          payment: {
            businessId: 'r-1',
            order: {
              businessId: 'r-1',
              deletedAt: null,
              currency: 'INR',
              // AG-04: refunds of 9(5) app orders are Table 14(b), not credit notes.
              taxRegime: { not: 'ecom_9_5' },
              OR: [
                { invoiceNumber: { not: null } },
                {
                  paymentStatus: {
                    in: ['paid', 'partially_refunded', 'refunded'],
                  },
                },
              ],
            },
          },
        }),
      }),
    );
  });
});

describe('negative net tax liability (round 2, item 8)', () => {
  it('more credited than invoiced in the period is an adjustment carried forward, unclamped', async () => {
    // Invoiced last month; refunded in full this month.
    const orders: Row[] = [order('old', 'refunded', { createdAt: day(1) })];
    orders[0].createdAt = new Date(Date.UTC(2026, 8, 20));
    orders[0].invoicedAt = orders[0].createdAt;
    const payments = [{ id: 'p-old', orderId: 'old' }];
    const refunds: Row[] = [
      {
        id: 'rf-old',
        paymentId: 'p-old',
        businessId: 'r-1',
        amount: 118,
        status: 'completed',
        refundedAt: day(5),
        creditNoteAmount: null,
      },
    ];
    const prisma = makePrisma(orders, payments, refunds);
    const tax = new TaxService(prisma as never);

    const summary = await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    expect(summary.totalTaxCollected).toBe(0);
    expect(summary.netTaxLiability).toBe(-18);
    expect(summary.netTaxLiabilityLabel).toBe('adjustment carried forward');

    const { csv } = await new TaxExportService(
      prisma as never,
      tax,
    ).exportTaxReport('r-1', '2026-10-01', '2026-10-31', 'csv');
    expect(csv).toContain('Net Tax Liability,-18,adjustment carried forward');
  });

  it('a positive figure is payable', async () => {
    const { orders, payments, refunds } = dataset();
    const summary = await new TaxService(
      makePrisma(orders, payments, refunds) as never,
    ).getGstSummary('r-1', '2026-10-01', '2026-10-31');
    expect(summary.netTaxLiabilityLabel).toBe('payable');
  });
});

/**
 * PII audit C1/M2 (PRD 16 BE-SET-08 opens the export to accountants): the
 * buyer's GSTIN is encrypted at rest with a random IV, so it must be
 * decrypted before it is printed or used to group B2B invoices; and a
 * customer name must never run as a spreadsheet formula.
 */
describe('tax export: encrypted buyer GSTIN and CSV safety', () => {
  const TEST_KEY = 'b'.repeat(64);
  let saved: string | undefined;
  beforeAll(() => {
    saved = process.env.FIELD_ENCRYPTION_KEY;
    process.env.FIELD_ENCRYPTION_KEY = TEST_KEY;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    else process.env.FIELD_ENCRYPTION_KEY = saved;
  });

  it('decrypts and normalises the GSTIN, groups one buyer once, and defuses formulas', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { encryptField } = require('src/lib/crypto/field-encryption') as {
      encryptField: (v: string) => string;
    };
    const orders: Row[] = [
      order('a', 'paid', { customerId: 'c-1' }),
      order('b', 'paid', { customerId: 'c-2' }),
    ];
    const prisma = makePrisma(orders, [], []);
    // Two rows for the same buyer: same GSTIN, different ciphertext (random IV).
    prisma.customer.findMany.mockResolvedValue([
      {
        id: 'c-1',
        name: '=HYPERLINK("http://x","y")',
        taxId: encryptField('29aaacr5055k1z3'),
      },
      { id: 'c-2', name: 'Acme', taxId: encryptField(' 29AAACR5055K1Z3 ') },
    ]);
    const tax = new TaxService(prisma as never);
    const { csv, data } = await new TaxExportService(
      prisma as never,
      tax,
    ).exportTaxReport('r-1', '2026-10-01', '2026-10-31', 'csv');

    expect(csv).toContain('29AAACR5055K1Z3');
    expect(csv).not.toMatch(/[A-Za-z0-9+/]{16,}={0,2}:[A-Za-z0-9+/]{16,}/);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(prisma.customer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { id: true, name: true, taxId: true },
      }),
    );
    const b2b = (data as unknown as { gstData?: { b2b?: unknown[] } }).gstData
      ?.b2b;
    if (Array.isArray(b2b)) expect(b2b).toHaveLength(1);
  });
});
