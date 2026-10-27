import { Prisma } from '@prisma/client';
import { priceOrder, type TaxContext } from '@ocopus/domain';
import { creditNoteFor } from 'src/modules/tax';
import {
  entryFingerprint,
  totals,
  ZERO,
  dec,
  type DesiredEntry,
  type Dec,
} from '../journal-math';
import {
  projectOrder,
  type OrderPaymentSnapshot,
  type OrderRefundSnapshot,
  type OrderSnapshot,
} from './order-projection';

const TZ = 'Asia/Kolkata';
const INTRA: TaxContext = {
  mode: 'regime',
  regime: 'gst_india',
  regionCode: 'MH',
  placeOfSupply: 'MH',
};
const INTER: TaxContext = { ...INTRA, placeOfSupply: 'KA' };

const at = (s: string) => new Date(`${s}+05:30`);

function order(over: Partial<OrderSnapshot> = {}): OrderSnapshot {
  return {
    id: 'o1',
    orderNumber: 'ORD-1',
    invoiceNumber: 'INV2627/000001',
    currency: 'INR',
    customerId: 'c1',
    deletedAt: null,
    invoicedAt: at('2026-10-12T12:00:00'),
    suppliedAt: null,
    createdAt: at('2026-10-12T11:50:00'),
    paymentStatus: 'paid',
    pricing: priceOrder({
      lines: [
        { id: 'l1', name: 'Kurta', amount: 1000, taxRate: 5 },
        { id: 'l2', name: 'Jacket', amount: 2000, taxRate: 12 },
      ],
      tax: INTRA,
    }),
    payments: [],
    returns: [],
    ...over,
  };
}

function payment(
  over: Partial<OrderPaymentSnapshot> = {},
): OrderPaymentSnapshot {
  return {
    id: 'p1',
    paymentNumber: 'PAY-1',
    amount: 3290,
    tipAmount: 0,
    receipt: null,
    method: 'cash',
    status: 'completed',
    verification: null,
    deletedAt: null,
    createdAt: at('2026-10-12T12:00:00'),
    clientCapturedAt: null,
    currency: 'INR',
    refundRecords: [],
    ...over,
  };
}

function refund(over: Partial<OrderRefundSnapshot> = {}): OrderRefundSnapshot {
  return {
    id: 'r1',
    amount: 1050,
    method: 'original',
    status: 'completed',
    refundedAt: at('2026-10-13T10:00:00'),
    creditNoteAmount: 1050,
    creditNoteNumber: 'INV2627/C000001',
    creditNoteTaxable: null,
    creditNoteTax: null,
    ...over,
  };
}

/** Σ (debit − credit) per account code (and party) over entries. */
function balances(entries: DesiredEntry[]): Map<string, Dec> {
  const m = new Map<string, Dec>();
  for (const e of entries) {
    for (const l of e.lines) {
      const k = l.account.code;
      m.set(k, (m.get(k) ?? ZERO()).plus(l.debit).minus(l.credit));
    }
  }
  return m;
}
const bal = (m: Map<string, Dec>, code: string) =>
  (m.get(code) ?? ZERO()).toFixed(2);
const sumPrefix = (m: Map<string, Dec>, prefix: string) =>
  [...m]
    .filter(([k]) => k.startsWith(prefix))
    .reduce((s, [, v]) => s.plus(v), ZERO())
    .toFixed(2);

function expectBalanced(e: DesiredEntry) {
  const t = totals(e.lines);
  expect(e.lines.length).toBeGreaterThanOrEqual(2);
  expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
  expect(t.debit.isPositive()).toBe(true);
  for (const l of e.lines) {
    expect(l.debit.isNegative() || l.credit.isNegative()).toBe(false);
    expect(l.debit.isZero() !== l.credit.isZero()).toBe(true);
  }
}

describe('projectOrder (RX-28)', () => {
  it('posts the invoice by slab with CGST/SGST at half the rate, and balances', () => {
    const [inv] = projectOrder(order(), TZ);
    expectBalanced(inv);
    expect(inv.sourceType).toBe('sales_invoice');
    expect(inv.documentDate).toBe('2026-10-12');
    const b = balances([inv]);
    expect(bal(b, 'debtors')).toBe('3290.00');
    expect(bal(b, 'sales.gst.5')).toBe('-1000.00');
    expect(bal(b, 'sales.gst.12')).toBe('-2000.00');
    expect(bal(b, 'tax.output.cgst.2.5')).toBe('-25.00');
    expect(bal(b, 'tax.output.sgst.2.5')).toBe('-25.00');
    expect(bal(b, 'tax.output.cgst.6')).toBe('-120.00');
    expect(bal(b, 'tax.output.sgst.6')).toBe('-120.00');
    const debtors = inv.lines.find((l) => l.account.code === 'debtors');
    expect(debtors.partyType).toBe('customer');
    expect(debtors.partyId).toBe('c1');
  });

  it('posts IGST for an inter-state supply', () => {
    const o = order({
      pricing: priceOrder({
        lines: [{ id: 'l1', name: 'Kurta', amount: 1000, taxRate: 5 }],
        tax: INTER,
      }),
    });
    const b = balances(projectOrder(o, TZ));
    expect(bal(b, 'tax.output.igst.5')).toBe('-50.00');
    expect(b.has('tax.output.cgst.2.5')).toBe(false);
  });

  it('an untaxed delivery fee goes to Delivery charges; a taxed one sits in its slab', () => {
    const untaxed = order({
      pricing: priceOrder({
        lines: [{ id: 'l1', name: 'Thali', amount: 100, taxRate: 5 }],
        deliveryFee: 40,
        tax: INTRA,
      }),
    });
    const b1 = balances(projectOrder(untaxed, TZ));
    expect(bal(b1, 'delivery_charges')).toBe('-40.00');
    expect(bal(b1, 'debtors')).toBe('145.00');
    expect(bal(b1, 'round_off')).toBe('0.00');
    const taxed = order({
      pricing: priceOrder({
        lines: [{ id: 'l1', name: 'Thali', amount: 100, taxRate: 5 }],
        deliveryFee: 40,
        deliveryFeeTaxed: true,
        tax: INTRA,
      }),
    });
    const b2 = balances(projectOrder(taxed, TZ));
    expect(bal(b2, 'delivery_charges')).toBe('-40.00');
    expect(bal(b2, 'debtors')).toBe('147.00');
    expect(bal(b2, 'round_off')).toBe('0.00');
  });

  it('a flat (no breakdown) order posts Sales = total − tax, nothing to round off', () => {
    const o = order({
      pricing: priceOrder({
        lines: [{ id: 'l1', name: 'Tea', amount: 99.99, taxRate: 5 }],
        tax: { mode: 'flat' },
      }),
    });
    const [inv] = projectOrder(o, TZ);
    expectBalanced(inv);
    const b = balances([inv]);
    expect(b.has('round_off')).toBe(false);
    expect(bal(b, 'tax.output.tax')).toBe('-5.00');
  });

  it('an order not yet invoiced posts no invoice; its payment is an advance in Debtors', () => {
    const o = order({
      invoicedAt: null,
      invoiceNumber: null,
      paymentStatus: 'partial',
      payments: [payment({ amount: 500 })],
    });
    const entries = projectOrder(o, TZ);
    expect(entries.map((e) => e.sourceType)).toEqual(['sales_payment']);
    const b = balances(entries);
    expect(bal(b, 'cash')).toBe('500.00');
    expect(bal(b, 'debtors')).toBe('-500.00');
  });

  it('a paid invoice nets Debtors to zero; the tip is a liability outside the bill', () => {
    const o = order({
      payments: [
        payment({ amount: 2000, method: 'upi' }),
        payment({
          id: 'p2',
          paymentNumber: 'PAY-2',
          amount: 1290,
          tipAmount: 50,
          method: 'card',
        }),
      ],
    });
    const entries = projectOrder(o, TZ);
    entries.forEach(expectBalanced);
    const b = balances(entries);
    expect(bal(b, 'debtors')).toBe('0.00');
    expect(bal(b, 'upi_clearing')).toBe('2000.00');
    expect(bal(b, 'card_clearing')).toBe('1340.00');
    expect(bal(b, 'tips_payable')).toBe('-50.00');
  });

  it('a disputed UPI or a deleted payment posts nothing (the invoice stands: a receivable)', () => {
    const o = order({
      paymentStatus: 'partial',
      payments: [
        payment({ method: 'upi', verification: 'disputed' }),
        payment({ id: 'p2', deletedAt: new Date() }),
        payment({ id: 'p3', status: 'failed' }),
      ],
    });
    const entries = projectOrder(o, TZ);
    expect(entries.map((e) => e.sourceType)).toEqual(['sales_invoice']);
    expect(bal(balances(entries), 'debtors')).toBe('3290.00');
  });

  it('a refund posts its credit note (GST return figures) to returns and output tax', () => {
    const p = payment({
      refundRecords: [refund({ amount: 1050, creditNoteAmount: 1050 })],
    });
    const o = order({ payments: [p], paymentStatus: 'partially_refunded' });
    const entries = projectOrder(o, TZ);
    entries.forEach(expectBalanced);
    const ref = entries.find((e) => e.sourceType === 'refund');
    expect(ref.documentDate).toBe('2026-10-13');
    const note = creditNoteFor(
      {
        ...refund(),
        payment: {
          order: {
            id: 'o1',
            orderNumber: 'ORD-1',
            invoiceNumber: 'x',
            pricing: o.pricing,
          },
        },
      },
      TZ,
    );
    const b = balances([ref]);
    expect(bal(b, 'cash')).toBe('-1050.00');
    expect(sumPrefix(b, 'sales_returns.')).toBe(
      dec(note.taxableValue).toFixed(2),
    );
    expect(sumPrefix(b, 'tax.output.')).toBe(dec(note.totalTax).toFixed(2));
    // Output CGST = SGST on the note, as on the GST return.
    expect(sumPrefix(b, 'tax.output.cgst')).toBe(
      dec(note.components.CGST).toFixed(2),
    );
    expect(sumPrefix(b, 'tax.output.sgst')).toBe(
      dec(note.components.SGST).toFixed(2),
    );
  });

  it('a line return splits its note by the returned lines’ own slab (ORD-4)', () => {
    const p = payment({
      refundRecords: [
        refund({
          amount: 1050,
          creditNoteAmount: 1050,
          creditNoteTaxable: 1000,
          creditNoteTax: 50,
        }),
      ],
    });
    const o = order({
      payments: [p],
      returns: [
        {
          id: 'ret1',
          refundIds: ['r1'],
          lines: [{ taxRate: 5, taxableValue: 1000, taxValue: 50 }],
        },
      ],
    });
    const b = balances(
      projectOrder(o, TZ).filter((e) => e.sourceType === 'refund'),
    );
    expect(bal(b, 'sales_returns.gst.5')).toBe('1000.00');
    expect(b.has('sales_returns.gst.12')).toBe(false);
    expect(bal(b, 'tax.output.cgst.2.5')).toBe('25.00');
    expect(bal(b, 'tax.output.sgst.2.5')).toBe('25.00');
  });

  it('QA-F1 RCP-5: a split-tender return books its one note on the first refund; the other settles Debtors; each voucher balances', () => {
    // 1050 back (1000 + 50 GST at 5 %): 700 to the cash payment, carrying the
    // note, 350 to the card payment, carrying none.
    const o = order({
      payments: [
        payment({
          id: 'p1',
          amount: 2000,
          refundRecords: [
            refund({
              id: 'r1',
              amount: 700,
              method: 'cash',
              creditNoteAmount: 1050,
              creditNoteTaxable: 1000,
              creditNoteTax: 50,
            }),
          ],
        }),
        payment({
          id: 'p2',
          paymentNumber: 'PAY-2',
          amount: 1290,
          method: 'card',
          refundRecords: [
            refund({
              id: 'r2',
              amount: 350,
              method: 'card',
              creditNoteAmount: 0,
              creditNoteNumber: null,
              creditNoteTaxable: 0,
              creditNoteTax: 0,
            }),
          ],
        }),
      ],
      returns: [
        {
          id: 'ret1',
          refundIds: ['r1', 'r2'],
          lines: [{ taxRate: 5, taxableValue: 1000, taxValue: 50 }],
        },
      ],
    });
    const refunds = projectOrder(o, TZ).filter(
      (e) => e.sourceType === 'refund',
    );
    expect(refunds.map((e) => e.sourceId)).toEqual(['r1', 'r2']);
    refunds.forEach(expectBalanced);
    const [first, second] = refunds;
    // The note: sales returns + output tax on the first voucher only.
    expect(bal(balances([first]), 'sales_returns.gst.5')).toBe('1000.00');
    expect(sumPrefix(balances([second]), 'sales_returns')).toBe('0.00');
    expect(sumPrefix(balances([second]), 'tax.output')).toBe('0.00');
    // Debtors carries the card's share between the two, netting to zero.
    expect(bal(balances([first]), 'debtors')).toBe('-350.00');
    expect(bal(balances([second]), 'debtors')).toBe('350.00');
    expect(bal(balances(refunds), 'debtors')).toBe('0.00');
    expect(bal(balances(refunds), 'cash')).toBe('-700.00');
  });

  it('an exchange credits the Return Credit liability; spending it debits it (ORD-5)', () => {
    const old = order({
      payments: [
        payment({
          refundRecords: [
            refund({
              method: 'exchange_credit',
              creditNoteTaxable: 1000,
              creditNoteTax: 50,
            }),
          ],
        }),
      ],
      returns: [
        {
          id: 'ret1',
          refundIds: ['r1'],
          lines: [{ taxRate: 5, taxableValue: 1000, taxValue: 50 }],
        },
      ],
    });
    const oldEntries = projectOrder(old, TZ);
    const credit = oldEntries.find((e) => e.sourceId === 'r1');
    expect(credit.sourceType).toBe('return_credit');
    expect(bal(balances([credit]), 'return_credit_liability')).toBe('-1050.00');
    expect(credit.lines.some((l) => l.account.code === 'cash')).toBe(false);
    const spend = projectOrder(
      order({
        id: 'o2',
        pricing: priceOrder({
          lines: [{ id: 'l1', name: 'Kurta L', amount: 1000, taxRate: 5 }],
          tax: INTRA,
        }),
        payments: [
          payment({ id: 'p9', amount: 1050, method: 'return_credit' }),
        ],
      }),
      TZ,
    );
    const both = balances([...oldEntries, ...spend]);
    expect(bal(both, 'return_credit_liability')).toBe('0.00');
  });

  it('a refund on an order never invoiced returns the advance (no credit note)', () => {
    const o = order({
      invoicedAt: null,
      invoiceNumber: null,
      // (A `refunded` status counts as invoiced, as on the GST return.)
      paymentStatus: 'partial',
      payments: [
        payment({
          amount: 500,
          refundRecords: [
            refund({
              amount: 500,
              creditNoteAmount: null,
              creditNoteNumber: null,
            }),
          ],
        }),
      ],
    });
    const b = balances(projectOrder(o, TZ));
    expect(bal(b, 'debtors')).toBe('0.00');
    expect(bal(b, 'cash')).toBe('0.00');
    expect(sumPrefix(b, 'sales_returns')).toBe('0.00');
  });

  it('a pending gateway refund posts nothing until it completes', () => {
    const o = order({
      payments: [
        payment({
          method: 'razorpay',
          refundRecords: [refund({ status: 'pending' })],
        }),
      ],
    });
    expect(projectOrder(o, TZ).some((e) => e.sourceType === 'refund')).toBe(
      false,
    );
  });

  it('a deleted order posts no invoice', () => {
    expect(projectOrder(order({ deletedAt: new Date() }), TZ)).toEqual([]);
  });

  it('dates an offline sale by its time of supply and its payment by capture', () => {
    const o = order({
      suppliedAt: at('2026-10-11T23:30:00'),
      invoicedAt: at('2026-10-12T09:00:00'),
      payments: [
        payment({
          clientCapturedAt: at('2026-10-11T23:30:00'),
          createdAt: at('2026-10-12T09:00:00'),
        }),
      ],
    });
    expect(projectOrder(o, TZ).map((e) => e.documentDate)).toEqual([
      '2026-10-11',
      '2026-10-11',
    ]);
  });
});

describe('projectOrder guards (RX-28)', () => {
  it('a service charge, an order discount and points: round off stays 0.00', () => {
    const o = order({
      pricing: priceOrder({
        lines: [
          { id: 'l1', name: 'Thali', amount: 333.33, taxRate: 5 },
          { id: 'l2', name: 'Lassi', amount: 99.99, taxRate: 12 },
        ],
        discount: { type: 'percentage', value: 7 },
        pointsValue: 12.5,
        serviceChargeRate: 10,
        tax: INTRA,
      }),
    });
    const [inv] = projectOrder(o, TZ);
    expectBalanced(inv);
    const ro = balances([inv]).get('round_off') ?? ZERO();
    expect(ro.abs().lessThanOrEqualTo(0.05)).toBe(true);
  });

  it('a breakdown more than ₹1 off its total refuses to post (never hidden in round off)', () => {
    const pricing = priceOrder({
      lines: [{ id: 'l1', name: 'Kurta', amount: 1000, taxRate: 5 }],
      tax: INTRA,
    });
    const o = order({ pricing: { ...pricing, total: pricing.total + 100 } });
    expect(() => projectOrder(o, TZ)).toThrow(/LEDGER_ROUND_OFF_TOO_LARGE/);
  });

  it('a payment in another currency than its order is refused', () => {
    const o = order({ payments: [payment({ currency: 'USD' })] });
    expect(() => projectOrder(o, TZ)).toThrow(/LEDGER_CURRENCY_MISMATCH/);
  });

  it('an s.9(5) app order books to its own sales head, with no output tax', () => {
    const o = order({
      taxRegime: 'ecom_9_5',
      pricing: priceOrder({
        lines: [{ id: 'l1', name: 'Biryani', amount: 300, taxRate: 5 }],
        tax: { ...INTRA, orderTaxRegime: 'ecom_9_5' },
      }),
    });
    const b = balances(projectOrder(o, TZ));
    expect(bal(b, 'sales.ecom_9_5')).toBe('-300.00');
    expect(sumPrefix(b, 'tax.output.')).toBe('0.00');
  });

  it('a refund on an order with an untaxed delivery fee returns the fee’s share to Delivery charges', () => {
    const pricing = priceOrder({
      lines: [{ id: 'l1', name: 'Thali', amount: 100, taxRate: 5 }],
      deliveryFee: 40,
      tax: INTRA,
    });
    const o = order({
      pricing,
      payments: [
        payment({
          amount: 145,
          refundRecords: [refund({ amount: 145, creditNoteAmount: 145 })],
        }),
      ],
      paymentStatus: 'refunded',
    });
    const entries = projectOrder(o, TZ);
    entries.forEach(expectBalanced);
    const b = balances(entries);
    // Fully refunded: every head nets to zero.
    for (const code of ['debtors', 'cash', 'delivery_charges', 'round_off']) {
      expect(bal(b, code)).toBe('0.00');
    }
    expect(
      new Prisma.Decimal(sumPrefix(b, 'sales'))
        .plus(sumPrefix(b, 'tax.output.'))
        .toFixed(2),
    ).toBe('0.00');
  });
});

// ── Property: random document streams always balance ───────────────────

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomOrder(r: () => number, n: number): OrderSnapshot {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  const lines = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => ({
    id: `l${i}`,
    name: `Item ${i}`,
    amount: Math.round(r() * 500000) / 100 + 1,
    taxRate: pick([0, 5, 12, 18, 28]),
    taxInclusive: r() < 0.3,
  }));
  const pricing = priceOrder({
    lines,
    tax: r() < 0.5 ? INTRA : r() < 0.8 ? INTER : { mode: 'flat' },
    ...(r() < 0.3 && {
      discount: { type: 'percentage' as const, value: Math.round(r() * 20) },
    }),
    ...(r() < 0.3 && {
      deliveryFee: Math.round(r() * 8000) / 100,
      deliveryFeeTaxed: r() < 0.5,
    }),
  });
  const total = pricing.total;
  const invoiced = r() < 0.8;
  const parts = 1 + Math.floor(r() * 3);
  const payments: OrderPaymentSnapshot[] = [];
  let left = total;
  for (let i = 0; i < parts && left > 0.005; i++) {
    const amount = i === parts - 1 ? left : Math.round(left * r() * 100) / 100;
    if (amount <= 0) continue;
    left = Math.round((left - amount) * 100) / 100;
    const refunds: OrderRefundSnapshot[] = [];
    if (r() < 0.4) {
      const rAmount = Math.max(0.01, Math.round(amount * r() * 100) / 100);
      refunds.push(
        refund({
          id: `r${n}-${i}`,
          amount: rAmount,
          creditNoteAmount:
            r() < 0.8 ? rAmount : Math.round(rAmount * r() * 100) / 100,
          method: pick(['original', 'cash', 'exchange_credit', 'other']),
          status: r() < 0.9 ? 'completed' : 'pending',
        }),
      );
    }
    payments.push(
      payment({
        id: `p${n}-${i}`,
        paymentNumber: `PAY-${n}-${i}`,
        amount,
        tipAmount: r() < 0.2 ? Math.round(r() * 10000) / 100 : 0,
        method: pick([
          'cash',
          'card',
          'upi',
          'razorpay',
          'aggregator',
          'return_credit',
          'wallet',
        ]),
        verification: r() < 0.1 ? 'disputed' : null,
        refundRecords: refunds,
      }),
    );
  }
  return order({
    id: `o${n}`,
    customerId: r() < 0.5 ? `c${n % 7}` : null,
    invoicedAt: invoiced ? at('2026-10-12T12:00:00') : null,
    invoiceNumber: invoiced ? `INV/${n}` : null,
    paymentStatus: invoiced ? 'paid' : 'partial',
    pricing,
    payments,
  });
}

describe('projectOrder property: random document streams (RX-28)', () => {
  const r = rng(20261221);
  const orders = Array.from({ length: 400 }, (_, n) => randomOrder(r, n));

  it('every entry balances, so the trial balance of the whole stream is zero', () => {
    let debit = ZERO();
    let credit = ZERO();
    for (const o of orders) {
      for (const e of projectOrder(o, TZ)) {
        expectBalanced(e);
        const t = totals(e.lines);
        debit = debit.plus(t.debit);
        credit = credit.plus(t.credit);
      }
    }
    expect(debit.toFixed(2)).toBe(credit.toFixed(2));
    expect(debit.isPositive()).toBe(true);
  });

  it('net output tax = invoice tax − credit-note tax, as the GST return computes it', () => {
    for (const o of orders.filter(
      (x) =>
        x.invoicedAt &&
        x.pricing &&
        (x.pricing as { taxAmount: number }).taxAmount > 0,
    )) {
      const b = balances(projectOrder(o, TZ));
      let expected = dec((o.pricing as { taxAmount: number }).taxAmount);
      for (const p of o.payments) {
        for (const rf of p.refundRecords) {
          if (rf.status !== 'completed') continue;
          const note = creditNoteFor(
            {
              ...rf,
              payment: {
                order: {
                  id: o.id,
                  orderNumber: o.orderNumber,
                  invoiceNumber: o.invoiceNumber,
                  pricing: o.pricing,
                },
              },
            },
            TZ,
          );
          if (note) expected = expected.minus(dec(note.totalTax));
        }
      }
      // The invoice's output heads may hold a paisa of breakdown rounding,
      // which round off carries; the credit notes are exact.
      const posted = new Prisma.Decimal(sumPrefix(b, 'tax.output.')).negated();
      expect(posted.minus(expected).abs().lessThanOrEqualTo(0.05)).toBe(true);
    }
  });

  it('a fully paid, unrefunded invoice leaves Debtors at zero', () => {
    for (const o of orders) {
      const clean = o.payments.every(
        (p) => p.refundRecords.length === 0 && p.verification !== 'disputed',
      );
      const paid = o.payments.reduce((s, p) => s + Number(p.amount), 0);
      if (
        !o.invoicedAt ||
        !clean ||
        Math.abs(paid - Number((o.pricing as { total: number }).total)) > 0.005
      )
        continue;
      expect(bal(balances(projectOrder(o, TZ)), 'debtors')).toBe('0.00');
    }
  });

  it('re-projection is deterministic (same fingerprints, same order)', () => {
    for (const o of orders.slice(0, 100)) {
      const a = projectOrder(o, TZ).map(entryFingerprint);
      const b = projectOrder(structuredClone(o), TZ).map(entryFingerprint);
      expect(b).toEqual(a);
    }
  });
});
