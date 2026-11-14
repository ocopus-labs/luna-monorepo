import { describe, expect, it } from 'vitest';
import { receiptDocument, type ReceiptData } from '../src';

/** CQ-26 (CE-6): a café bill that earned loyalty points. */
const base: ReceiptData = {
  businessName: 'Brew & Bite',
  receiptNumber: 'INV2627/000042',
  items: [{ name: 'Espresso', quantity: 2, price: 120, lineTotal: 240 }],
  subtotal: 240,
  total: 240,
  paymentMethod: 'cash',
  amountPaid: 240,
  timestamp: '2026-11-14T09:00:00Z',
};

const rows = (data: ReceiptData) =>
  receiptDocument(data, { formatTimestamp: () => 'x' }).ops.flatMap((o) =>
    o.op === 'pair' ? [`${o.left}=${o.right}`] : o.op === 'line' ? [o.text] : [],
  );

describe('points on the receipt (CQ-26)', () => {
  it('prints what the bill earned and the balance, above the thank-you line', () => {
    const r = rows({ ...base, loyalty: { pointsEarned: 24, pointsBalance: 1037 } });
    const earned = r.indexOf('Points earned=24 pts');
    expect(earned).toBeGreaterThan(r.indexOf('Paid (cash)=240.00'));
    expect(r[earned + 1]).toBe('Points balance=1,037 pts');
    expect(earned).toBeLessThan(r.indexOf('Thank you! Visit again.'));
    expect(r).toMatchSnapshot();
  });

  it('says "pt" for one point', () => {
    const r = rows({ ...base, loyalty: { pointsEarned: 1, pointsBalance: 1 } });
    expect(r).toContain('Points earned=1 pt');
  });

  it('prints nothing without points earned, or on a provisional bill', () => {
    expect(rows(base).some((l) => l.startsWith('Points'))).toBe(false);
    expect(
      rows({ ...base, loyalty: { pointsEarned: 0, pointsBalance: 50 } }).some((l) =>
        l.startsWith('Points'),
      ),
    ).toBe(false);
    expect(
      rows({
        ...base,
        provisional: { reference: 'P-1' },
        loyalty: { pointsEarned: 5, pointsBalance: 5 },
      }).some((l) => l.startsWith('Points')),
    ).toBe(false);
  });
});
