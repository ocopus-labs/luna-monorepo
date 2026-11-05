/**
 * Books for a restaurant (user decision 2026-11-05: Books, purchase bills,
 * transfers, e-invoice files and promotions are offered to the food types).
 * The projections are type-neutral; these pin what a restaurant's own order
 * kinds post, so a dine-in, takeaway, delivery, QR or split bill can never
 * mis-post or post twice, and the recipe consumption lands in COGS.
 */
import { priceOrder, type TaxContext } from '@ocopus/domain';
import { totals, ZERO, type Dec, type DesiredEntry } from '../journal-math';
import {
  projectOrder,
  type OrderPaymentSnapshot,
  type OrderSnapshot,
} from './order-projection';
import { projectOrderStock, type StockRowSnapshot } from './stock-projection';

const TZ = 'Asia/Kolkata';
const GST: TaxContext = {
  mode: 'regime',
  regime: 'gst_india',
  regionCode: 'MH',
  placeOfSupply: 'MH',
};
const at = (s: string) => new Date(`${s}+05:30`);

/** Paneer tikka + dal + naan at the 5 % restaurant rate. */
const LINES = [
  { id: 'l1', name: 'Paneer tikka', amount: 320, taxRate: 5 },
  { id: 'l2', name: 'Dal makhani', amount: 280, taxRate: 5 },
  { id: 'l3', name: 'Butter naan', amount: 120, taxRate: 5 },
];

function order(
  pricing: ReturnType<typeof priceOrder>,
  over: Partial<OrderSnapshot> = {},
): OrderSnapshot {
  return {
    id: 'o1',
    orderNumber: 'T4-17',
    invoiceNumber: 'INV2627/000101',
    currency: 'INR',
    customerId: null,
    deletedAt: null,
    invoicedAt: at('2026-11-05T21:30:00'),
    suppliedAt: null,
    createdAt: at('2026-11-05T20:10:00'),
    paymentStatus: 'paid',
    pricing,
    payments: [],
    returns: [],
    ...over,
  };
}

function payment(over: Partial<OrderPaymentSnapshot>): OrderPaymentSnapshot {
  return {
    id: 'p1',
    paymentNumber: 'PAY-1',
    amount: 0,
    tipAmount: 0,
    receipt: null,
    method: 'cash',
    status: 'completed',
    verification: null,
    deletedAt: null,
    createdAt: at('2026-11-05T21:30:00'),
    clientCapturedAt: null,
    currency: 'INR',
    refundRecords: [],
    ...over,
  };
}

function net(entries: DesiredEntry[]): Map<string, Dec> {
  const m = new Map<string, Dec>();
  for (const e of entries) {
    const t = totals(e.lines);
    expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
    for (const l of e.lines) {
      m.set(
        l.account.code,
        (m.get(l.account.code) ?? ZERO()).plus(l.debit).minus(l.credit),
      );
    }
  }
  return m;
}
const bal = (m: Map<string, Dec>, code: string) =>
  (m.get(code) ?? ZERO()).toFixed(2);
const outputTax = (m: Map<string, Dec>) =>
  [...m]
    .filter(([k]) => k.startsWith('tax.output.'))
    .reduce((s, [, v]) => s.plus(v), ZERO())
    .toFixed(2);

describe('restaurant order kinds in the books', () => {
  it('dine-in (POS or QR table): the service charge is part of the 5 % taxable sale, round off nil', () => {
    const pricing = priceOrder({
      lines: LINES,
      serviceChargeRate: 10,
      orderType: 'dine_in',
      tax: GST,
    });
    expect(pricing.serviceCharge).toBe(72);
    const o = order(pricing, {
      payments: [payment({ amount: pricing.total })],
    });
    const b = net(projectOrder(o, TZ));
    // 720 food + 72 service charge, taxed together (GST on the service charge).
    expect(bal(b, 'sales.gst.5')).toBe('-792.00');
    expect(outputTax(b)).toBe('-39.60');
    expect(bal(b, 'round_off')).toBe('0.00');
    expect(bal(b, 'debtors')).toBe('0.00');
    expect(bal(b, 'cash')).toBe(pricing.total.toFixed(2));
  });

  it('takeaway carries no service charge even with a rate set (QA P0-4)', () => {
    const pricing = priceOrder({
      lines: LINES,
      serviceChargeRate: 10,
      orderType: 'takeaway',
      tax: GST,
    });
    const b = net(
      projectOrder(
        order(pricing, { payments: [payment({ amount: pricing.total })] }),
        TZ,
      ),
    );
    expect(bal(b, 'sales.gst.5')).toBe('-720.00');
    expect(outputTax(b)).toBe('-36.00');
  });

  it('delivery: an untaxed fee goes to Delivery charges, food to Sales', () => {
    const pricing = priceOrder({
      lines: LINES,
      orderType: 'delivery',
      deliveryFee: 40,
      tax: GST,
    });
    const b = net(
      projectOrder(
        order(pricing, {
          payments: [payment({ method: 'upi', amount: pricing.total })],
        }),
        TZ,
      ),
    );
    expect(bal(b, 'sales.gst.5')).toBe('-720.00');
    expect(bal(b, 'delivery_charges')).toBe('-40.00');
    expect(bal(b, 'round_off')).toBe('0.00');
    expect(bal(b, 'debtors')).toBe('0.00');
  });

  it('split bill across cash and card with a tip on the card: one invoice, Debtors settles, tip is a liability', () => {
    const pricing = priceOrder({
      lines: LINES,
      serviceChargeRate: 10,
      orderType: 'dine_in',
      tax: GST,
    });
    const cash = 400;
    const card = Math.round((pricing.total - cash) * 100) / 100;
    const o = order(pricing, {
      payments: [
        payment({ id: 'p1', amount: cash }),
        payment({
          id: 'p2',
          paymentNumber: 'PAY-2',
          method: 'card',
          amount: card,
          tipAmount: 50,
        }),
      ],
    });
    const entries = projectOrder(o, TZ);
    expect(
      entries.filter((e) => e.sourceType === 'sales_invoice'),
    ).toHaveLength(1);
    expect(
      entries.filter((e) => e.sourceType === 'sales_payment'),
    ).toHaveLength(2);
    const b = net(entries);
    expect(bal(b, 'debtors')).toBe('0.00');
    expect(bal(b, 'tips_payable')).toBe('-50.00');
    // The tip is never sales or output tax.
    expect(bal(b, 'sales.gst.5')).toBe('-792.00');
  });

  it('KOT rounds added to one table re-price one order: still one invoice for the whole bill', () => {
    // First round, then a second KOT adds naan: the order is re-priced, and
    // the projection reads only its current pricing.
    const first = priceOrder({
      lines: LINES.slice(0, 2),
      serviceChargeRate: 10,
      orderType: 'dine_in',
      tax: GST,
    });
    const both = priceOrder({
      lines: LINES,
      serviceChargeRate: first.serviceChargeRate,
      orderType: 'dine_in',
      tax: GST,
    });
    const entries = projectOrder(
      order(both, { payments: [payment({ amount: both.total })] }),
      TZ,
    );
    expect(
      entries.filter((e) => e.sourceType === 'sales_invoice'),
    ).toHaveLength(1);
    expect(bal(net(entries), 'sales.gst.5')).toBe('-792.00');
  });

  it('an open table (not yet paid, not invoiced) posts nothing yet', () => {
    const pricing = priceOrder({
      lines: LINES,
      orderType: 'dine_in',
      tax: GST,
    });
    const entries = projectOrder(
      order(pricing, {
        invoiceNumber: null,
        invoicedAt: null,
        paymentStatus: 'pending',
      }),
      TZ,
    );
    expect(entries).toEqual([]);
  });

  it('a Swiggy/Zomato order under s.9(5) books to its own head with no output tax', () => {
    const pricing = priceOrder({
      lines: LINES,
      orderType: 'delivery',
      tax: { ...GST, orderTaxRegime: 'ecom_9_5' },
    });
    const b = net(
      projectOrder(
        order(pricing, { taxRegime: 'ecom_9_5', channel: 'swiggy' }),
        TZ,
      ),
    );
    expect(bal(b, 'sales.ecom_9_5')).toBe('-720.00');
    expect(outputTax(b)).toBe('0.00');
  });
});

describe('restaurant COGS from recipe consumption', () => {
  const row = (
    id: string,
    kind: string,
    value: string,
    when: string,
    reasonCode: string | null = null,
  ): StockRowSnapshot => ({
    id,
    kind,
    value,
    reasonCode,
    performedAt: at(when),
  });

  it('each ingredient the recipes took is COGS at its value, dated on the invoice; a void after prep is wastage, not COGS', () => {
    // Paneer tikka: 150 g paneer (₹54) + 20 g spice mix (₹6); dal: 120 g dal
    // (₹14.40) + 30 ml cream (₹7.50). Naan voided after the tandoor started:
    // its flour comes back as a reversal and goes out again as waste.
    const rows = [
      row('s1', 'sale', '-54.00', '2026-11-05T20:12:00'),
      row('s2', 'sale', '-6.00', '2026-11-05T20:12:00'),
      row('s3', 'sale', '-14.40', '2026-11-05T20:12:00'),
      row('s4', 'sale', '-7.50', '2026-11-05T20:12:00'),
      row('s5', 'sale', '-9.00', '2026-11-05T20:40:00'),
      row('r5', 'sale_reversal', '9.00', '2026-11-05T20:45:00'),
      row('w5', 'waste', '-9.00', '2026-11-05T20:45:00', 'void_after_prep'),
    ];
    const entries = projectOrderStock(
      { id: 'o1', label: 'order INV2627/000101', rows },
      { currency: 'INR', timeZone: TZ, taxPoint: '2026-11-05' },
    );
    expect(entries.every((e) => e.sourceType === 'sales_invoice')).toBe(true);
    expect(entries.map((e) => e.documentDate)).toEqual(['2026-11-05']);
    const b = net(entries);
    expect(bal(b, 'cogs')).toBe('81.90');
    expect(bal(b, 'stock_adj.wastage')).toBe('9.00');
    expect(bal(b, 'inventory')).toBe('-90.90');
  });

  it('consumption at KOT before midnight, invoiced after: COGS moves to the invoice’s day', () => {
    const entries = projectOrderStock(
      {
        id: 'o1',
        label: 'order INV2627/000102',
        rows: [row('s1', 'sale', '-40.00', '2026-11-05T23:50:00')],
      },
      { currency: 'INR', timeZone: TZ, taxPoint: '2026-11-06' },
    );
    expect(entries.map((e) => e.documentDate)).toEqual(['2026-11-06']);
    expect(bal(net(entries), 'cogs')).toBe('40.00');
  });

  it('legacy rows without a value post nothing (no invented cost)', () => {
    const entries = projectOrderStock(
      {
        id: 'o1',
        label: 'order 1',
        rows: [
          {
            id: 's1',
            kind: 'sale',
            value: null,
            reasonCode: null,
            performedAt: at('2026-11-05T20:00:00'),
          },
        ],
      },
      { currency: 'INR', timeZone: TZ, taxPoint: '2026-11-05' },
    );
    expect(entries).toEqual([]);
  });
});
