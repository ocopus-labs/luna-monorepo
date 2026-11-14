import { priceOrder, withTaxRules, type TaxContext } from '@ocopus/domain';
import { thermalLines } from './receipt/thermal-lines';
import {
  buildOrderReceipt,
  gstRateSummary,
  receiptGstRegistration,
} from './order-receipt';
import type { OrderPricing } from './interfaces';

// QA-F1 (RCP-1, RCP-3): what the receipt says about the GST document and an
// on-account sale, from stored figures only.

const INTRA: TaxContext = {
  mode: 'regime',
  regime: 'gst_india',
  regionCode: 'MH',
  placeOfSupply: 'MH',
};
const GSTIN = '27AAPFU0939F1ZV';

const pricing = priceOrder({
  lines: [
    { id: 'l1', name: 'Linen Kurta', amount: 1499, taxRate: 5 },
    { id: 'l2', name: 'Blazer', amount: 3000, taxRate: 18 },
  ],
  tax: INTRA,
});

const order = (over: Record<string, unknown> = {}) => ({
  id: 'o1',
  orderNumber: 'ORD-1',
  dailyNumber: 1,
  invoiceNumber: 'INV2627/000001',
  invoicedAt: new Date('2026-10-27T05:39:00Z'),
  orderType: 'counter',
  status: 'completed',
  paymentStatus: 'paid',
  tableNumber: null,
  staffName: null,
  currency: 'INR',
  createdAt: new Date('2026-10-27T05:39:00Z'),
  taxRegime: 'regular',
  items: [
    {
      id: 'l1',
      menuItemId: 'm1',
      name: 'Linen Kurta',
      quantity: 1,
      basePrice: 1499,
      totalPrice: 1499,
      status: 'served',
    },
    {
      id: 'l2',
      menuItemId: 'm2',
      name: 'Blazer',
      quantity: 1,
      basePrice: 3000,
      totalPrice: 3000,
      status: 'served',
    },
  ],
  pricing,
  ...over,
});

const pay = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  paymentNumber: 'PAY-1',
  method: 'cash',
  status: 'completed',
  amount: pricing.total,
  refunds: [],
  createdAt: new Date('2026-10-27T05:39:00Z'),
  ...over,
});

const registered = (gst: Record<string, unknown> = {}) => ({
  name: 'Priya Threads',
  type: 'retail',
  settings: {
    tax: {
      regime: 'gst_india',
      registrationNumber: GSTIN,
      gstConfig: { compositionScheme: false, ...gst },
    },
  },
});

describe('QA-F1 RCP-1: the GST document on the receipt', () => {
  it('prints the GSTIN saved in Settings › Tax, before the old business-info field', () => {
    expect(
      receiptGstRegistration({
        ...registered(),
        businessInfo: { gstin: 'OLD' },
      }),
    ).toEqual({ gstin: GSTIN, registered: GSTIN, composition: false });
    // No registration in Settings › Tax: the older field still prints, but
    // it is not a registration (it never makes a tax invoice).
    expect(
      receiptGstRegistration({ name: 'x', businessInfo: { gstin: 'OLD' } }),
    ).toEqual({ gstin: 'OLD', registered: null, composition: false });
  });

  it('only the validated Settings › Tax registration makes a GST document', () => {
    // A legacy business-info GSTIN / tax id alone: GSTIN line, no title.
    const legacy = buildOrderReceipt(order(), [pay()], {
      name: 'x',
      type: 'retail',
      businessInfo: { taxId: 'AE-TRN-100' },
    });
    expect(legacy.business.gstin).toBe('AE-TRN-100');
    expect(legacy.order.documentKind).toBeNull();
    expect(legacy.pricing.gstSummary).toEqual([]);
    expect(legacy.lines.every((l) => l.hsn === undefined)).toBe(true);
    // Another regime with an old GSTIN on business info: no tax invoice.
    const vat = buildOrderReceipt(order(), [pay()], {
      name: 'x',
      type: 'retail',
      businessInfo: { gstin: GSTIN },
      settings: { tax: { regime: 'vat_uk', registrationNumber: 'GB123' } },
    });
    expect(vat.order.documentKind).toBeNull();
    // Settings › Tax says composition while an old business-info GSTIN is
    // set: a bill of supply, never a tax invoice.
    const composition = buildOrderReceipt(order(), [pay()], {
      ...registered({ compositionScheme: true }),
      businessInfo: { gstin: 'OLD' },
    });
    expect(composition.order.documentKind).toBe('bill_of_supply');
  });

  it('a registered seller’s invoiced sale is a tax invoice: HSN and rate per line, GST by rate', () => {
    const r = buildOrderReceipt(
      order({
        pricing: {
          ...pricing,
          taxBreakdown: {
            ...pricing.taxBreakdown!,
            items: pricing.taxBreakdown!.items.map((i) =>
              i.itemId === 'l1' ? { ...i, taxCode: '6211' } : i,
            ),
          },
        },
      }),
      [pay()],
      registered(),
    );
    expect(r.business.gstin).toBe(GSTIN);
    expect(r.order.documentKind).toBe('tax_invoice');
    // The kurta has its own HSN; the blazer has none and retail has no
    // default, so only its rate prints.
    expect(r.lines.map((l) => [l.hsn, l.taxRate])).toEqual([
      ['6211', 5],
      [undefined, 18],
    ]);
    expect(r.pricing.gstSummary).toEqual([
      {
        rate: 5,
        taxableValue: 1499,
        components: [
          { name: 'CGST', rate: 2.5, amount: 37.48 },
          { name: 'SGST', rate: 2.5, amount: 37.48 },
        ],
        tax: 74.96,
      },
      {
        rate: 18,
        taxableValue: 3000,
        components: [
          { name: 'CGST', rate: 9, amount: 270 },
          { name: 'SGST', rate: 9, amount: 270 },
        ],
        tax: 540,
      },
    ]);
    // The rate lines add up to the bill's tax.
    const tax = r.pricing.gstSummary.reduce((s, g) => s + g.tax, 0);
    expect(tax).toBeCloseTo(r.pricing.taxAmount, 2);
  });

  it('CQ-6A: a slab-rated line names its rule; the thermal line says why', () => {
    const slabbed = priceOrder({
      lines: [
        {
          id: 'l1',
          name: 'Linen Kurta',
          amount: 1499,
          taxRate: 5,
          taxCode: '6211',
        },
        {
          id: 'l2',
          name: 'Blazer',
          amount: 3000,
          taxRate: 5,
          taxCode: '620331',
        },
      ],
      tax: withTaxRules(INTRA, '2026-10-27T05:39:00Z'),
    });
    const o = order({ pricing: slabbed });
    const r = buildOrderReceipt(o, [pay()], registered());
    expect(r.lines.map((l) => [l.hsn, l.taxRate, l.taxRule])).toEqual([
      ['6211', 5, 'in-apparel-62-lte'],
      ['620331', 18, 'in-apparel-62-gt'],
    ]);
    const thermal = thermalLines(o.items as never, r.lines);
    expect(thermal.map((l) => [l.hsn, l.taxRate, l.taxRateNote])).toEqual([
      ['6211', 5, 'price up to ₹2,500'],
      ['620331', 18, 'price above ₹2,500'],
    ]);
    // Not a tax invoice: no HSN, rate or reason.
    const plain = buildOrderReceipt(
      order({ pricing: slabbed, invoiceNumber: null }),
      [pay()],
      registered(),
    );
    expect(plain.lines.every((l) => l.taxRule === undefined)).toBe(true);
    expect(
      thermalLines(o.items as never, plain.lines).every(
        (l) => l.taxRateNote === undefined,
      ),
    ).toBe(true);
  });

  it('a food-service line with no HSN of its own prints SAC 996331', () => {
    const r = buildOrderReceipt(order(), [pay()], {
      ...registered(),
      type: 'restaurant',
    });
    expect(r.lines.every((l) => l.hsn === '996331')).toBe(true);
  });

  it('a composition dealer issues a bill of supply: no HSN/rate lines, no GST summary', () => {
    const r = buildOrderReceipt(
      order(),
      [pay()],
      registered({ compositionScheme: true }),
    );
    expect(r.order.documentKind).toBe('bill_of_supply');
    expect(r.pricing.gstSummary).toEqual([]);
    expect(r.lines.every((l) => l.hsn === undefined)).toBe(true);
  });

  it('no GST document without a registration, before the invoice, or on an s.9(5) app order', () => {
    expect(
      buildOrderReceipt(order(), [pay()], { name: 'x', type: 'retail' }).order
        .documentKind,
    ).toBeNull();
    expect(
      buildOrderReceipt(order({ invoiceNumber: null }), [], registered()).order
        .documentKind,
    ).toBeNull();
    const app = buildOrderReceipt(
      order({ taxRegime: 'ecom_9_5', channel: 'swiggy' }),
      [pay({ method: 'aggregator' })],
      registered(),
    );
    expect(app.order.documentKind).toBeNull();
    expect(app.pricing.gstSummary).toEqual([]);
  });

  it('gstRateSummary is empty for a legacy order with no per-line breakdown', () => {
    expect(
      gstRateSummary({
        subtotal: 100,
        taxRate: 5,
        taxAmount: 5,
        discountAmount: 0,
        total: 105,
      } as OrderPricing),
    ).toEqual([]);
  });
});

describe('QA-F1 RCP-3: an on-account sale', () => {
  it('carries its due date when the bill was put on the customer’s account', () => {
    const r = buildOrderReceipt(
      order({ dueDate: new Date('2026-11-26T00:00:00.000Z') }),
      [pay({ method: 'on_account' })],
      registered(),
    );
    expect(r.order.dueDate).toBe('2026-11-26');
    expect(r.payments.map((p) => p.method)).toEqual(['on_account']);
  });

  it('no due date on a bill paid with money (even if the order row has one)', () => {
    const r = buildOrderReceipt(
      order({ dueDate: new Date('2026-11-26T00:00:00.000Z') }),
      [pay()],
      registered(),
    );
    expect(r.order.dueDate).toBeNull();
  });
});
