import { describe, expect, it } from 'vitest';
import { receiptDocument, type ReceiptData } from '../src';

/** TAX-2: a bill whose prices include GST. */
const base: ReceiptData = {
  businessName: 'Threads',
  receiptNumber: 'INV2627/000009',
  items: [{ name: 'Linen blazer', quantity: 1, price: 3000, lineTotal: 3000 }],
  subtotal: 3000,
  taxBreakdown: [
    { name: 'CGST', amount: 60.71 },
    { name: 'SGST', amount: 60.71 },
  ],
  discounts: [{ label: 'Discount (15%)', amount: 450 }],
  total: 2550,
  paymentMethod: 'cash',
  amountPaid: 2550,
  timestamp: '2026-10-24T09:00:00Z',
};

const rows = (data: ReceiptData) =>
  receiptDocument(data, { formatTimestamp: () => 'x' }).ops.flatMap((o) =>
    o.op === 'pair' ? [`${o.left}=${o.right}`] : o.op === 'line' ? [o.text] : [],
  );

describe('tax-inclusive receipt (TAX-2)', () => {
  it('prints the total, then what it contains: taxable value and each head', () => {
    const r = rows({ ...base, taxInclusive: { taxableValue: 2428.58, taxAdded: 0 } });
    const total = r.indexOf('TOTAL=2550.00');
    expect(total).toBeGreaterThan(-1);
    expect(r.slice(0, total)).not.toContain('CGST=60.71');
    expect(r.slice(0, total).some((l) => l.startsWith('GST added'))).toBe(false);
    const after = r.slice(total);
    expect(after).toEqual(
      expect.arrayContaining(['Prices include GST', 'Taxable value=2428.58', 'CGST=60.71', 'SGST=60.71']),
    );
    expect(after.indexOf('Taxable value=2428.58')).toBeLessThan(after.indexOf('CGST=60.71'));
  });

  it('a mixed bill adds only the GST of its tax-exclusive lines before the total', () => {
    const r = rows({ ...base, taxInclusive: { taxableValue: 2628.58, taxAdded: 36 } });
    expect(r.indexOf('GST added=36.00')).toBeLessThan(r.indexOf('TOTAL=2550.00'));
  });

  it('a tax-exclusive bill prints its GST lines before the total, as before', () => {
    const r = rows(base);
    expect(r.indexOf('CGST=60.71')).toBeLessThan(r.indexOf('TOTAL=2550.00'));
    expect(r).not.toContain('Prices include GST');
  });
});
