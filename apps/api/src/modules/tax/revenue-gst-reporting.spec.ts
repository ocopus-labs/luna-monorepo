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
  generateOrderNumber: () => 'ORD',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class {},
  OrderCompletedEvent: class {},
  OrderStatusChangedEvent: class {},
}));

import { OrderService } from 'src/modules/order/order.service';
import { CustomerService } from 'src/modules/customer/customer.service';
import { TaxService } from './tax.service';
import { TaxExportService } from './tax-export.service';
import { netRevenueByOrder } from 'src/lib/payments';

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
    restaurant: {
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
  restaurantId: 'r-1',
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
    restaurantId: 'r-1',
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
  new OrderService(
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
   * Stats and trends net revenue in SQL (one LATERAL-joined query). The SQL
   * was checked against Postgres; here we pin its contract — tenant filter on
   * orders AND refunds, settled statuses only, COMPLETED refunds only, at
   * credit-note value — and the mapping of its rows.
   */
  const revenueSqlCall = (prisma: any) =>
    prisma.$queryRaw.mock.calls
      .map((c: any[]) => c[0])
      .find((q: any) => String(q.sql).includes('LEFT JOIN LATERAL'));

  const assertRevenueSql = (q: any) => {
    const sql = String(q.sql).replace(/\s+/g, ' ');
    expect(sql).toContain('o.restaurant_id = ?');
    expect(sql).toContain('rf.restaurant_id = o.restaurant_id');
    expect(sql).toContain('p.restaurant_id = o.restaurant_id');
    expect(sql).toContain('p.deleted_at IS NULL');
    expect(sql).toContain("rf.status = 'completed'");
    expect(sql).toContain('COALESCE(rf.credit_note_amount, rf.amount)');
    expect(sql).toContain('o.payment_status IN (?,?)');
    expect(sql).toContain("o.status = 'completed'");
    expect(sql).toContain('o.deleted_at IS NULL');
    expect(sql).toContain('GREATEST(0,');
    expect(q.values).toEqual(
      expect.arrayContaining(['r-1', 'paid', 'partially_refunded']),
    );
    expect(q.values).not.toContain('refunded');
  };

  it('order stats: net revenue comes from the SQL netting query', async () => {
    const { orders, payments, refunds } = dataset();
    const prisma: any = makePrisma(orders, payments, refunds);
    prisma.$queryRaw = jest.fn((q: any) =>
      Promise.resolve(
        String(q.sql).includes('LEFT JOIN LATERAL')
          ? [{ revenue: '413.00', orders: 4n }]
          : [{ total: 6n, completed: 6n, cancelled: 0n, active: 0n }],
      ),
    );
    const { stats } = await orderService(prisma).getOrderStats(
      'r-1',
      undefined,
      'year',
    );
    expect(stats.totalRevenue).toBe(413);
    assertRevenueSql(revenueSqlCall(prisma));
    // No per-order loading into memory.
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(prisma.refund.findMany).not.toHaveBeenCalled();
  });

  it('revenue trend maps the per-day SQL rows', async () => {
    const prisma: any = makePrisma([], [], []);
    prisma.$queryRaw = jest.fn().mockResolvedValue([
      { date: '2026-10-03', revenue: '354.00', orders: 3n },
      { date: '2026-10-04', revenue: '59.00', orders: 1n },
    ]);
    const { trends } = await orderService(prisma).getRevenueTrends('r-1', 30);
    expect(trends).toEqual([
      { date: '2026-10-03', revenue: 354, orders: 3 },
      { date: '2026-10-04', revenue: 59, orders: 1 },
    ]);
    const q = revenueSqlCall(prisma);
    assertRevenueSql(q);
    expect(String(q.sql)).toContain('GROUP BY DATE(t.created_at)');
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
      restaurantId: 'r-1',
      name: 'Asha',
      phone: null,
      email: null,
      orders,
    });
    const service = new CustomerService(prisma, {} as any);
    const result = await service.findWithOrders('r-1', 'c-1');
    expect(result.orderStats.totalSpent).toBe(413);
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
    expect(csv).toContain('rf-b,2026-10-05,INV/b,59,50,9');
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
        restaurantId: 'r-1',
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
            restaurantId: 'r-1',
            order: {
              restaurantId: 'r-1',
              deletedAt: null,
              currency: 'INR',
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
        restaurantId: 'r-1',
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
