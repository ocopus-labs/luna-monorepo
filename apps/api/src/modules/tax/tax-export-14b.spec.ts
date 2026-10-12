/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- jest mocks and fake-db rows are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { TaxService } from './tax.service';
import { TaxExportService } from './tax-export.service';
import { priceOrder } from './utils/order-pricing';

/**
 * AG-04 end to end through TaxService.getGstSummary and the tax export: app
 * orders (s.9(5)) are reported in GSTR-1 Table 14(b) per operator GSTIN from
 * Settings › Online apps, and nowhere in the restaurant's own invoices.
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
        if (op === 'not') return actual !== x;
        return matches(actual ?? {}, { [op]: x });
      });
    }
    return actual === v;
  });
}

const GST = {
  mode: 'regime' as const,
  regime: 'gst_india' as const,
  regionCode: '29',
  placeOfSupply: '29',
};
const at = new Date('2026-10-10T08:00:00Z');
const row = (id: string, over: Row) => ({
  id,
  orderNumber: `ORD-${id}`,
  restaurantId: 'r-1',
  deletedAt: null,
  currency: 'INR',
  invoicedAt: at,
  createdAt: at,
  customerId: null,
  customerInfo: {},
  items: [],
  status: 'completed',
  paymentStatus: 'paid',
  taxRegime: 'regular',
  channel: null,
  ...over,
});

function setup() {
  const orders = [
    row('pos', {
      invoiceNumber: 'INV/2026-27/0001',
      pricing: priceOrder({
        lines: [
          {
            id: 'l',
            name: 'Thali',
            amount: 1000,
            taxRate: 5,
            taxCode: '996331',
          },
        ],
        tax: GST,
      }),
    }),
    row('sw', {
      invoiceNumber: null,
      taxRegime: 'ecom_9_5',
      channel: 'swiggy',
      pricing: priceOrder({
        lines: [{ id: 'l', name: 'Biryani', amount: 600, taxRate: 0 }],
        tax: { ...GST, orderTaxRegime: 'ecom_9_5' },
      }),
    }),
    row('zo', {
      invoiceNumber: null,
      taxRegime: 'ecom_9_5',
      channel: 'zomato',
      pricing: priceOrder({
        lines: [{ id: 'l', name: 'Kebab', amount: 400, taxRate: 0 }],
        tax: { ...GST, orderTaxRegime: 'ecom_9_5' },
      }),
    }),
  ];
  const prisma = {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'r-1',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        settings: {
          tax: {
            enabled: true,
            regime: 'gst_india',
            registrationNumber: '29ABCDE1234F1Z5',
            legalName: 'Masala Junction Foods',
            regionCode: '29',
          },
          aggregators: {
            channels: [
              {
                channel: 'swiggy',
                enabled: true,
                operatorGstin: '29AABCB1234C1Z5',
              },
            ],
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
    refund: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const tax = new TaxService(prisma as never);
  return { tax, exporter: new TaxExportService(prisma as never, tax) };
}

describe('GSTR-1 Table 14(b) in the GST summary and export', () => {
  it('the summary keeps app orders out of the invoices and lists them per operator', async () => {
    const { tax } = setup();
    const s = await tax.getGstSummary('r-1', '2026-10-01', '2026-10-31');
    expect(s.orderCount).toBe(1);
    expect(s.totalTaxableValue).toBe(1000);
    expect(s.totalTaxCollected).toBe(50);
    expect(s.supplies.b2cSmall.invoiceCount).toBe(1);
    expect(s.ecoSupplies).toMatchObject({
      orderCount: 2,
      netValue: 1000,
      missingOperatorGstin: true,
      rows: [
        { channel: 'swiggy', operatorGstin: '29AABCB1234C1Z5', netValue: 600 },
        { channel: 'zomato', operatorGstin: null, netValue: 400 },
      ],
    });
  });

  it('the CSV has the Table 14(b) section, and says which GSTIN is missing', async () => {
    const { exporter } = setup();
    const { csv, data } = await exporter.exportTaxReport(
      'r-1',
      '2026-10-01',
      '2026-10-31',
      'csv',
    );
    expect(csv).toContain(
      'Table 14(b) - Supplies through e-commerce operators liable to pay tax u/s 9(5)',
    );
    expect(csv).toContain('Swiggy,29AABCB1234C1Z5,1,600,0,600');
    expect(csv).toContain(
      'Zomato,GSTIN missing (Settings > Online apps),1,400,0,400',
    );
    expect(data).toMatchObject({
      totalInvoices: 1,
      table14b: { orderCount: 2 },
    });
    // Not in the B2C or HSN totals.
    expect(csv).toMatch(
      /B2C Small \(aggregate\)\nInvoices,Taxable Value,CGST,SGST,IGST,Total Tax\n1,1000,/,
    );
  });
});
