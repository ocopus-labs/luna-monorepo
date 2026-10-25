import { describe, expect, it } from 'vitest';
import { receiptDocument, type ReceiptData } from '../src';

/** RX-21: a shop bill with a buy-1-get-1 shared by both jackets. */
const base: ReceiptData = {
  businessName: 'Threads',
  receiptNumber: 'INV2627/000011',
  items: [
    { name: 'Kurta', quantity: 1, price: 1500, lineTotal: 1500, promotion: { name: 'Buy 1 get 1', amount: 599.64 } },
    {
      name: 'Cotton tee',
      quantity: 1,
      price: 999,
      lineTotal: 999,
      promotion: { name: 'Buy 1 get 1', amount: 399.36 },
      lineDiscount: 50,
    },
  ],
  subtotal: 1450,
  taxBreakdown: [
    { name: 'CGST', amount: 36.25 },
    { name: 'SGST', amount: 36.25 },
  ],
  total: 1522.5,
  paymentMethod: 'cash',
  amountPaid: 1522.5,
  timestamp: '2026-10-25T09:00:00Z',
};

const rows = (data: ReceiptData) =>
  receiptDocument(data, { formatTimestamp: () => 'x' }).ops.flatMap((o) =>
    o.op === 'pair' ? [`${o.left}=${o.right}`] : o.op === 'line' ? [o.text] : [],
  );

describe('schemes on the receipt (RX-21)', () => {
  it('prints the scheme under its line, before the line discount and the subtotal', () => {
    const r = rows(base);
    const tee = r.indexOf('1x Cotton tee=999.00');
    expect(r[tee + 1]).toBe('   Buy 1 get 1=-399.36');
    expect(r[tee + 2]).toBe('   Line discount=-50.00');
    expect(r.indexOf('   Buy 1 get 1=-599.64')).toBeLessThan(r.indexOf('Subtotal=1450.00'));
  });

  it('without a scheme the bill is unchanged', () => {
    const plain: ReceiptData = { ...base, items: base.items.map(({ promotion: _p, ...i }) => i) };
    expect(rows(plain).some((l) => l.includes('Buy 1 get 1'))).toBe(false);
  });
});
