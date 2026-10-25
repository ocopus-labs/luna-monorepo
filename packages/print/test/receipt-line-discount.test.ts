import { describe, expect, it } from 'vitest';
import { receiptDocument, type ReceiptData } from '../src';

/** RX-20: a shop bill with a line discount and a salesperson. */
const base: ReceiptData = {
  businessName: 'Threads',
  receiptNumber: 'INV2627/000010',
  items: [
    { name: 'Linen blazer', quantity: 1, price: 2800, lineTotal: 2800, lineDiscount: 420 },
    { name: 'Cotton tee', quantity: 2, price: 999, lineTotal: 1998 },
  ],
  subtotal: 4378,
  taxBreakdown: [
    { name: 'CGST', amount: 109.45 },
    { name: 'SGST', amount: 109.45 },
  ],
  total: 4596.9,
  paymentMethod: 'cash',
  amountPaid: 4596.9,
  timestamp: '2026-10-25T09:00:00Z',
};

const rows = (data: ReceiptData) =>
  receiptDocument(data, { formatTimestamp: () => 'x' }).ops.flatMap((o) =>
    o.op === 'pair' ? [`${o.left}=${o.right}`] : o.op === 'line' ? [o.text] : [],
  );

describe('line discounts and salesperson on the receipt (RX-20)', () => {
  it('prints the line discount under its line, before the net subtotal', () => {
    const r = rows(base);
    const line = r.indexOf('1x Linen blazer=2800.00');
    expect(r[line + 1]).toBe('   Line discount=-420.00');
    expect(r.indexOf('   Line discount=-420.00')).toBeLessThan(r.indexOf('Subtotal=4378.00'));
    expect(r.filter((l) => l.includes('Line discount'))).toHaveLength(1);
  });

  it('prints the salesperson in the header', () => {
    expect(rows({ ...base, salesperson: 'Priya, Arun' })).toContain('Salesperson: Priya, Arun');
  });

  it('without either field the bill is unchanged', () => {
    const plain: ReceiptData = { ...base, items: base.items.map(({ lineDiscount: _d, ...i }) => i) };
    const r = rows(plain);
    expect(r.some((l) => l.includes('Line discount') || l.startsWith('Salesperson'))).toBe(false);
  });
});
