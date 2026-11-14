import { priceOrder, type TaxContext } from '@ocopus/domain';
import { buildOrderReceipt } from './order-receipt';
import {
  headerSection,
  identitySection,
  totalsSection,
} from './receipt/thermal-sections';
import { thermalLines } from './receipt/thermal-lines';
import type { OrderItem, OrderPricing } from './interfaces';
import type { ThermalOrder } from './receipt/thermal-order';

// CQ-16: what the bill carries: the FSSAI number (food), the customer (name,
// last 4), MRP and "You saved" (retail), and (R-6) a fully paid split bill is
// still the whole tax invoice with HSN and every payment.

const INTRA: TaxContext = {
  mode: 'regime',
  regime: 'gst_india',
  regionCode: 'MH',
  placeOfSupply: 'MH',
};
const GSTIN = '27AAPFU0939F1ZV';
const FSSAI = '11521998000123';

const business = (type: string, info: Record<string, unknown> = {}) => ({
  name: 'Spice Route',
  type,
  businessInfo: info,
  settings: { tax: { regime: 'gst_india', registrationNumber: GSTIN } },
});

const foodPricing = priceOrder({
  lines: [
    { id: 'l1', name: 'Butter Chicken', amount: 530, taxRate: 5 },
    { id: 'l2', name: 'Butter Naan', amount: 240, taxRate: 5 },
  ],
  tax: INTRA,
});

const foodOrder = (over: Record<string, unknown> = {}) => ({
  id: 'o1',
  orderNumber: 'ORD-1',
  dailyNumber: 1,
  invoiceNumber: 'INV2627/000001',
  invoicedAt: new Date('2026-11-14T07:35:00Z'),
  orderType: 'dine_in',
  status: 'served',
  paymentStatus: 'paid',
  tableNumber: 'T5',
  staffName: null,
  currency: 'INR',
  createdAt: new Date('2026-11-14T07:00:00Z'),
  taxRegime: 'regular',
  customerInfo: {
    name: 'Priya Sharma',
    phone: 'v1:k1:ciphertext',
    phoneLast4: '3210',
    email: 'v1:k1:ciphertext',
  },
  items: [
    {
      id: 'l1',
      menuItemId: 'm1',
      name: 'Butter Chicken',
      quantity: 1,
      basePrice: 530,
      totalPrice: 530,
      status: 'served',
    },
    {
      id: 'l2',
      menuItemId: 'm2',
      name: 'Butter Naan',
      quantity: 4,
      basePrice: 60,
      totalPrice: 240,
      status: 'served',
    },
  ],
  pricing: foodPricing,
  ...over,
});

const share = (part: number, amount: number) => ({
  split: {
    mode: 'equal',
    part,
    parts: 2,
    subtotal: 385,
    discount: 0,
    serviceCharge: 0,
    deliveryFee: 0,
    taxLines: [],
    taxAmount: 0,
    total: amount,
    final: part === 2,
  },
});

const half = Math.round((foodPricing.total / 2) * 100) / 100;
const splitPayments = [
  {
    id: 'p1',
    paymentNumber: 'PAY-1',
    method: 'cash',
    status: 'completed',
    amount: half,
    refunds: [],
    receipt: share(1, half),
    createdAt: new Date('2026-11-14T07:30:00Z'),
  },
  {
    id: 'p2',
    paymentNumber: 'PAY-2',
    method: 'upi',
    status: 'completed',
    amount: foodPricing.total - half,
    refunds: [],
    receipt: share(2, foodPricing.total - half),
    createdAt: new Date('2026-11-14T07:35:00Z'),
  },
];

describe('R-6 repro: a fully paid split bill (from the order page)', () => {
  it('is the whole tax invoice: title, invoice number, HSN per line and both payments', () => {
    const r = buildOrderReceipt(
      foodOrder(),
      splitPayments,
      business('restaurant', { fssaiNumber: FSSAI }),
    );
    expect(r.order.documentKind).toBe('tax_invoice');
    expect(r.order.invoiceNumber).toBe('INV2627/000001');
    expect(r.lines.map((l) => [l.hsn, l.taxRate])).toEqual([
      ['996331', 5],
      ['996331', 5],
    ]);
    expect(r.payments.map((p) => [p.method, p.amount])).toEqual([
      ['cash', half],
      ['upi', foodPricing.total - half],
    ]);
    expect(r.totals.balanceDue).toBe(0);
    expect(r.pricing.gstSummary).toHaveLength(1);
  });

  it('while only the first share is paid it is no invoice yet (no number, one payment)', () => {
    const r = buildOrderReceipt(
      foodOrder({
        invoiceNumber: null,
        invoicedAt: null,
        paymentStatus: 'partial',
      }),
      [splitPayments[0]],
      business('restaurant'),
    );
    expect(r.order.documentKind).toBeNull();
    expect(r.lines.every((l) => l.hsn === undefined)).toBe(true);
    expect(r.payments).toHaveLength(1);
  });
});

describe('FSSAI on the bill (CQ-16)', () => {
  it('a food business with a valid number prints it', () => {
    for (const type of ['restaurant', 'cafe', 'bar', 'food_truck']) {
      const r = buildOrderReceipt(
        foodOrder(),
        splitPayments,
        business(type, { fssaiNumber: FSSAI }),
      );
      expect(r.business.fssai).toBe(FSSAI);
    }
  });

  it('a non-food business never does, and an invalid number never prints', () => {
    expect(
      buildOrderReceipt(
        foodOrder(),
        splitPayments,
        business('retail', { fssaiNumber: FSSAI }),
      ).business.fssai,
    ).toBeUndefined();
    expect(
      buildOrderReceipt(
        foodOrder(),
        splitPayments,
        business('restaurant', { fssaiNumber: '123' }),
      ).business.fssai,
    ).toBeUndefined();
  });

  it('the thermal header prints it under the GSTIN', () => {
    const o = foodOrder();
    const summary = buildOrderReceipt(
      o,
      splitPayments,
      business('cafe', { fssaiNumber: FSSAI }),
    );
    const head = headerSection(
      {
        ...o,
        business: { name: 'Spice Route', address: null, contact: null },
      } as unknown as ThermalOrder,
      summary,
    );
    expect(head).toMatchObject({
      gstin: GSTIN,
      fssai: FSSAI,
      documentTitle: 'TAX INVOICE',
    });
  });
});

describe('the customer on the bill (CQ-16)', () => {
  it('name and last four digits only: never the number, email or ciphertext', () => {
    const r = buildOrderReceipt(
      foodOrder(),
      splitPayments,
      business('restaurant'),
    );
    expect(r.order.customer).toEqual({
      name: 'Priya Sharma',
      phoneLast4: '3210',
    });
    expect(JSON.stringify(r)).not.toContain('ciphertext');
  });

  it('none without a name, and none once erased', () => {
    expect(
      buildOrderReceipt(
        foodOrder({ customerInfo: {} }),
        splitPayments,
        business('restaurant'),
      ).order.customer,
    ).toBeUndefined();
    expect(
      buildOrderReceipt(
        foodOrder({ customerInfo: { name: 'Erased customer' } }),
        splitPayments,
        business('restaurant'),
      ).order.customer,
    ).toBeUndefined();
  });

  it('the thermal identity section carries it', () => {
    const o = foodOrder();
    const summary = buildOrderReceipt(o, splitPayments, business('restaurant'));
    const thermal = {
      ...o,
      business: { timezone: 'Asia/Kolkata' },
    } as unknown as ThermalOrder;
    expect(identitySection(thermal, summary, ['Arun'])).toMatchObject({
      customer: { name: 'Priya Sharma', phoneLast4: '3210' },
      salesperson: 'Arun',
    });
  });
});

describe('MRP and "You saved" (CQ-16, retail)', () => {
  const retailPricing = {
    ...priceOrder({
      lines: [
        {
          id: 's1',
          name: 'Formal shirt',
          amount: 2598,
          taxRate: 5,
          taxInclusive: true,
        },
        {
          id: 's2',
          name: 'Socks',
          amount: 199,
          taxRate: 5,
          taxInclusive: true,
        },
      ],
      tax: { ...INTRA, pricesIncludeTax: true },
    }),
  } as OrderPricing;
  const retailOrder = foodOrder({
    customerInfo: {},
    pricing: retailPricing,
    items: [
      {
        id: 's1',
        menuItemId: 'm1',
        name: 'Formal shirt',
        quantity: 2,
        basePrice: 1299,
        totalPrice: 2598,
        mrp: 1499,
        taxInclusive: true,
        status: 'served',
      },
      {
        id: 's2',
        menuItemId: 'm2',
        name: 'Socks',
        quantity: 1,
        basePrice: 199,
        totalPrice: 199,
        mrp: 199,
        taxInclusive: true,
        status: 'served',
      },
    ] as OrderItem[],
  });
  const paid = [
    { ...splitPayments[0], amount: retailPricing.total, receipt: {} },
  ];

  it('a line sold under its MRP shows it; the bill shows what was saved', () => {
    const r = buildOrderReceipt(retailOrder, paid, business('retail'), [
      'Arun',
    ]);
    expect(r.lines[0].mrp).toBe(1499);
    expect(r.lines[1].mrp).toBeUndefined();
    expect(r.pricing.youSaved).toBe(400);
    expect(r.order.salespeople).toEqual(['Arun']);
  });

  it('the thermal lines and totals carry them', () => {
    const r = buildOrderReceipt(retailOrder, paid, business('retail'));
    const lines = thermalLines(retailOrder.items as OrderItem[], r.lines);
    expect(lines[0].mrp).toBe(1499);
    expect(lines[1].mrp).toBeUndefined();
    expect(totalsSection(retailPricing, r).youSaved).toBe(400);
  });

  it('no saving when nothing was sold under MRP, or on a tax-exclusive line', () => {
    const atMrp = buildOrderReceipt(
      foodOrder({
        customerInfo: {},
        items: [{ ...(retailOrder.items as OrderItem[])[1] }],
        pricing: retailPricing,
      }),
      paid,
      business('retail'),
    );
    expect(atMrp.pricing.youSaved).toBeUndefined();
    const exclusive = buildOrderReceipt(
      foodOrder({
        customerInfo: {},
        items: [
          { ...(retailOrder.items as OrderItem[])[0], taxInclusive: false },
        ],
      }),
      paid,
      business('retail'),
    );
    expect(exclusive.pricing.youSaved).toBeUndefined();
    expect(exclusive.lines[0].mrp).toBeUndefined();
  });
});
