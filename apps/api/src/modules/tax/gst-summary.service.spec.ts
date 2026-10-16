jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { TaxService } from './tax.service';
import { TaxExportService } from './tax-export.service';
import { priceOrder } from './utils/order-pricing';

/**
 * GST summary and the tax-return export on one return (finance-brief §5.4,
 * §5.5; BE-FIN-05, -06, -20, -21, -30, -31): business-timezone ranges,
 * invoices dated by `invoicedAt`, the JSON and CSV export equal to the
 * summary, typed refusals, an audit row per export.
 */

type Row = Record<string, any>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as Row[]).some((c) => matches(row, c));
    const actual = row[k];
    if (v === null) return actual === null || actual === undefined;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      return Object.entries(v).every(([op, x]: [string, any]) => {
        if (op === 'in') return x.includes(actual);
        if (op === 'gte') return +actual >= +x;
        if (op === 'lt') return +actual < +x;
        if (op === 'lte') return +actual <= +x;
        if (op === 'not') return actual !== x;
        return matches(actual ?? {}, { [op]: x });
      });
    }
    return actual === v;
  });
}

const PRICING = priceOrder({
  lines: [
    { id: 'thali', name: 'Thali', amount: 1000, taxRate: 5, taxCode: '9963' },
  ],
  discount: { type: 'fixed', value: 100 },
  serviceChargeRate: 10,
  tax: {
    mode: 'regime',
    regime: 'gst_india',
    regionCode: '29',
    placeOfSupply: '29',
  },
});

function setup(
  opts: {
    tax?: Row;
    orders?: Row[];
    refunds?: Row[];
    timezone?: string;
  } = {},
) {
  const orders = opts.orders ?? [];
  const refunds = opts.refunds ?? [];
  const audit: Row[] = [];
  const prisma = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'r-1',
        timezone: opts.timezone ?? 'Asia/Kolkata',
        currency: 'INR',
        settings: {
          tax: opts.tax ?? {
            enabled: true,
            regime: 'gst_india',
            registrationNumber: '29ABCDE1234F1Z5',
            legalName: 'Masala Junction Foods',
            regionCode: '29',
          },
        },
      }),
    },
    order: {
      findMany: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(orders.filter((o) => matches(o, where))),
      ),
    },
    customer: { findMany: jest.fn().mockResolvedValue([]) },
    refund: {
      findMany: jest.fn(({ where }: { where: Row }) => {
        const { payment: _p, ...rest } = where;
        return Promise.resolve(refunds.filter((r) => matches(r, rest)));
      }),
    },
    auditLog: {
      create: jest.fn(({ data }: { data: Row }) => {
        audit.push(data);
        return Promise.resolve(data);
      }),
    },
  };
  const tax = new TaxService(prisma as never);
  const exporter = new TaxExportService(prisma as never, tax);
  return { prisma, tax, exporter, audit };
}

const order = (id: string, extra: Row = {}): Row => ({
  id,
  restaurantId: 'r-1',
  orderNumber: `ORD-${id}`,
  invoiceNumber: `INV/2026-27/${id}`,
  currency: 'INR',
  deletedAt: null,
  paymentStatus: 'paid',
  status: 'completed',
  customerId: null,
  customerInfo: {},
  items: [{ id: 'thali', name: 'Thali', quantity: 2, totalPrice: 1000 }],
  pricing: PRICING,
  createdAt: new Date('2026-10-10T06:00:00Z'),
  invoicedAt: new Date('2026-10-10T06:05:00Z'),
  ...extra,
});

const refundRow = (id: string, amount: number, refundedAt: string, o: Row) => ({
  id,
  restaurantId: 'r-1',
  status: 'completed',
  amount,
  creditNoteAmount: null,
  refundedAt: new Date(refundedAt),
  payment: {
    order: {
      id: o.id,
      orderNumber: o.orderNumber,
      invoiceNumber: o.invoiceNumber,
      pricing: o.pricing,
    },
  },
});

describe('GST summary (BE-FIN-05/-06/-20)', () => {
  it('October in IST includes an invoice at 23:59 IST on 31 Oct and not one at 00:10 IST on 1 Nov', async () => {
    const { tax } = setup({
      orders: [
        // 18:29 UTC = 23:59 IST on 31 Oct.
        order('late-oct', { invoicedAt: new Date('2026-10-31T18:29:00Z') }),
        // Opened 31 Oct 23:50 IST, paid 1 Nov 00:10 IST: a November invoice.
        order('nov', {
          createdAt: new Date('2026-10-31T18:20:00Z'),
          invoicedAt: new Date('2026-10-31T18:40:00Z'),
        }),
      ],
    });
    const oct = await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    expect(oct.orderCount).toBe(1);
    expect(oct.period).toEqual({
      startDate: '2026-10-01',
      endDate: '2026-10-31',
      from: '2026-10-01',
      to: '2026-10-31',
      timeZone: 'Asia/Kolkata',
    });
    const nov = await tax.getGstSummary('r-1', '2026-11-01', '2026-11-30');
    expect(nov.orderCount).toBe(1);
  });

  it('taxable value is after discount with service charge: 990, tax 49.50', async () => {
    const { tax } = setup({ orders: [order('a')] });
    const s = await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    expect(s).toMatchObject({
      totalTaxableValue: 990,
      totalTaxCollected: 49.5,
      cgstCollected: 24.75,
      sgstCollected: 24.75,
      currency: 'INR',
    });
    expect(s.hsnSummary).toEqual([
      expect.objectContaining({
        hsnCode: '9963',
        quantity: 2,
        taxableValue: 990,
      }),
    ]);
    expect(s.supplies.b2cSmall.invoiceCount).toBe(1);
  });

  it('a September sale refunded in October is an October credit note', async () => {
    const sept = order('sept', {
      createdAt: new Date('2026-09-20T06:00:00Z'),
      invoicedAt: new Date('2026-09-20T06:00:00Z'),
      paymentStatus: 'refunded',
    });
    const { tax } = setup({
      orders: [sept],
      refunds: [refundRow('rf-1', 1039.5, '2026-10-05T06:00:00Z', sept)],
    });
    const oct = await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    expect(oct.orderCount).toBe(0);
    expect(oct.creditNotes).toMatchObject({
      count: 1,
      taxableValue: 990,
      totalTax: 49.5,
    });
    expect(oct.net.taxableValue).toBe(-990);
    expect(oct.netTaxLiability).toBe(-49.5);
    expect(oct.netTaxLiabilityLabel).toBe('adjustment carried forward');
  });

  it('queries are tenant- and currency-scoped and use a half-open window', async () => {
    const { tax, prisma } = setup({ orders: [order('a')] });
    await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    const where = prisma.order.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      restaurantId: 'r-1',
      currency: 'INR',
      deletedAt: null,
    });
    const window = {
      gte: new Date('2026-09-30T18:30:00Z'),
      lt: new Date('2026-10-31T18:30:00Z'),
    };
    // OFF-05a: the time of supply of an offline sale, else the invoice date.
    expect(where.OR[0]).toEqual({ suppliedAt: window });
    expect(where.OR[1]).toEqual({ suppliedAt: null, invoicedAt: window });
    const rf = prisma.refund.findMany.mock.calls[0][0].where;
    expect(rf.restaurantId).toBe('r-1');
    expect(rf.payment).toMatchObject({
      restaurantId: 'r-1',
      order: { restaurantId: 'r-1' },
    });
  });

  it('OFF-05a: an offline sale is in the period it was paid in (time of supply), not the one it was invoiced in', async () => {
    // Paid offline at 23:30 IST on 31 October, synced and invoiced at
    // 00:10 IST on 1 November (CGST s.13(2)(a): payment came first).
    const offline = order('off', {
      invoiceNumber: 'INV2627/000042',
      clientCapturedAt: new Date('2026-10-31T17:55:00Z'),
      suppliedAt: new Date('2026-10-31T18:00:00Z'),
      invoicedAt: new Date('2026-10-31T18:40:00Z'),
    });
    // Invoiced on 31 October 23:50 IST online: October, as always.
    const online = order('on', {
      invoicedAt: new Date('2026-10-31T18:20:00Z'),
    });
    const { tax } = setup({ orders: [offline, online] });
    const oct = await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    const nov = await tax.getGstSummary('r-1', '2026-11-01', '2026-11-30');
    expect(oct.orderCount).toBe(2);
    expect(nov.orderCount).toBe(0);
    expect(oct.totalTaxCollected).toBeCloseTo(2 * PRICING.taxAmount, 2);
  });

  it('a business not on GST gets 409 GST_NOT_ENABLED', async () => {
    const { tax } = setup({ tax: { enabled: true, regime: 'vat_uk' } });
    await expect(
      tax.getGstSummary('r-1', '2026-10-01', '2026-10-31'),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'GST_NOT_ENABLED', details: { regime: 'vat_uk' } },
    });
    const off = setup({ tax: { enabled: false, regime: 'gst_india' } });
    await expect(
      off.tax.getGstSummary('r-1', '2026-10-01', '2026-10-31'),
    ).rejects.toMatchObject({ response: { code: 'GST_NOT_ENABLED' } });
  });

  it.each([
    ['2026-10-31', '2026-10-01'],
    ['2026-10-01', undefined],
    ['2025-01-01', '2026-10-31'],
    ['2026-02-30', '2026-03-01'],
  ])('a bad range (%s → %s) is 400 FINANCE_RANGE_INVALID', async (from, to) => {
    const { tax } = setup();
    await expect(tax.getGstSummary('r-1', from, to)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_RANGE_INVALID' },
    });
  });
});

describe('review follow-ups', () => {
  it('a settled order reopened later (partial again) stays in the period it was invoiced in', async () => {
    const { tax } = setup({
      orders: [
        order('reopened', {
          paymentStatus: 'partial',
          invoicedAt: new Date('2026-09-28T06:00:00Z'),
          createdAt: new Date('2026-09-28T05:00:00Z'),
        }),
        // Never settled, never invoiced: not an invoice anywhere.
        order('open', { paymentStatus: 'partial', invoicedAt: null }),
      ],
    });
    const sept = await tax.getGstSummary('r-1', '2026-09-01', '2026-09-30');
    expect(sept.orderCount).toBe(1);
    const oct = await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    expect(oct.orderCount).toBe(0);
  });

  it('the summary carries no buyer names or GSTINs', async () => {
    const { tax, prisma } = setup({
      orders: [order('b2b', { customerId: 'c-1' })],
    });
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-1', name: 'Acme Foods LLP', taxId: '29AAACR5055K1Z3' },
    ]);
    const s = await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    expect(s.supplies.b2b.invoiceCount).toBe(1);
    const json = JSON.stringify(s);
    expect(json).not.toContain('Acme');
    expect(json).not.toContain('29AAACR5055K1Z3');
    expect(json).not.toMatch(/buyerName|buyerGstin|b2bInvoices/);
  });

  it('a taxId that is not a valid GSTIN (PAN, typo, undecryptable) is B2C, never printed', async () => {
    const { exporter, prisma } = setup({
      orders: [order('x', { customerId: 'c-1' })],
    });
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-1', name: 'Walk-in Ravi', taxId: 'AAAPL1234C' },
    ]);
    const { data, csv } = await exporter.exportTaxReport(
      'r-1',
      '2026-10-01',
      '2026-10-31',
      'csv',
    );
    const supplies = (data as { supplies: { b2b: { invoiceCount: number } } })
      .supplies;
    expect(supplies.b2b.invoiceCount).toBe(0);
    expect(csv).not.toContain('AAAPL1234C');
  });

  it('more than the export row limit is 413 EXPORT_TOO_LARGE', async () => {
    const many = Array.from({ length: 50_001 }, (_, i) => order(`o${i}`));
    const { exporter } = setup({ orders: many });
    await expect(
      exporter.exportTaxReport('r-1', '2026-10-01', '2026-10-31'),
    ).rejects.toMatchObject({
      status: 413,
      response: { code: 'EXPORT_TOO_LARGE' },
    });
  });
});

describe('tax export (BE-FIN-21/-30/-31)', () => {
  const dataset = () => {
    const sept = order('sept', {
      createdAt: new Date('2026-09-20T06:00:00Z'),
      invoicedAt: new Date('2026-09-20T06:00:00Z'),
      paymentStatus: 'partially_refunded',
    });
    return {
      orders: [order('a'), order('b'), sept],
      refunds: [refundRow('rf-1', 519.75, '2026-10-05T06:00:00Z', sept)],
    };
  };

  it('the JSON export equals the GST summary to the paisa', async () => {
    const { tax, exporter } = setup(dataset());
    const summary = await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    const { data } = await exporter.exportTaxReport(
      'r-1',
      '2026-10-01',
      '2026-10-31',
      'json',
    );
    expect(data.totalInvoices).toBe(summary.orderCount);
    expect(data.totalTaxableValue).toBe(summary.totalTaxableValue);
    expect(data.totalTaxCollected).toBe(summary.totalTaxCollected);
    expect(data.componentTotals).toEqual({
      CGST: summary.cgstCollected,
      SGST: summary.sgstCollected,
    });
    expect(data.creditNotes).toEqual(summary.creditNotes);
    expect(data.net).toEqual(summary.net);
    expect(data.netTaxLiability).toBe(summary.netTaxLiability);
    expect(data.netTaxLiabilityLabel).toBe(summary.netTaxLiabilityLabel);
    expect((data as { supplies: unknown }).supplies).toEqual(summary.supplies);
  });

  it('the CSV carries the post-discount taxable value, credit notes and net liability', async () => {
    const { exporter } = setup(dataset());
    const { csv, filename } = await exporter.exportTaxReport(
      'r-1',
      '2026-10-01',
      '2026-10-31',
      'csv',
    );
    expect(filename).toBe('tax-return-2026-10-01-to-2026-10-31.csv');
    expect(csv).toContain('Total Taxable Value,1980');
    expect(csv).toContain('Credit Notes (refunds)');
    // No credit-note number on a refund recorded before numbering existed.
    expect(csv).toContain(
      '\n,2026-10-05,INV/2026-27/sept,rf-1,519.75,495,24.75',
    );
    expect(csv).toContain('Net Tax Liability,74.25,payable');
    expect(csv).toContain('9963,Thali,4,1980,5,49.5,49.5,0,99');
  });

  it('leaves one audit row per export, without the content', async () => {
    const { exporter, audit } = setup(dataset());
    await exporter.exportTaxReport('r-1', '2026-10-01', '2026-10-31', 'csv', {
      userId: 'u-acct',
    });
    expect(audit).toEqual([
      expect.objectContaining({
        restaurantId: 'r-1',
        userId: 'u-acct',
        action: 'finance.tax_return.export',
        details: {
          kind: 'tax_return',
          from: '2026-10-01',
          to: '2026-10-31',
          format: 'csv',
          rows: 3,
        },
      }),
    ]);
  });

  it('tax off is 409 TAX_NOT_ENABLED; a bad range is 400 before any query', async () => {
    const off = setup({ tax: { enabled: false } });
    await expect(
      off.exporter.exportTaxReport('r-1', '2026-10-01', '2026-10-31'),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'TAX_NOT_ENABLED' },
    });

    const { exporter, prisma } = setup(dataset());
    await expect(
      exporter.exportTaxReport('r-1', '2026-10-01";rm', '2026-10-31'),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_RANGE_INVALID' } });
    expect(prisma.order.findMany).not.toHaveBeenCalled();
  });

  it('other regimes use the same taxable value (VAT)', async () => {
    const { exporter } = setup({
      tax: {
        enabled: true,
        regime: 'vat_uk',
        registrationNumber: 'GB1',
        regionCode: '',
      },
      orders: [order('a')],
    });
    const { data } = await exporter.exportTaxReport(
      'r-1',
      '2026-10-01',
      '2026-10-31',
    );
    expect(data.totalTaxableValue).toBe(990);
    expect((data as { domesticSales: Row[] }).domesticSales[0]).toMatchObject({
      invoiceDate: '2026-10-10',
      taxableValue: 990,
    });
  });
});
