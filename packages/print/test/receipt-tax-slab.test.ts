import { describe, expect, it } from 'vitest';
import { encodeReceipt, receiptDocument, type ReceiptData } from '../src';

/**
 * CQ-6A: a tax invoice line rated by the apparel slab says why ("GST 18%
 * (price above ₹2,500)"), beside its HSN; the rupee prints as `Rs.` on a
 * text printer. Lines without a note print exactly as before.
 */
const invoice: ReceiptData = {
  businessName: 'Trendz Andheri',
  gstin: '27AAPFU0939F1ZV',
  documentTitle: 'TAX INVOICE',
  receiptNumber: 'ANDH2627/000341',
  items: [
    {
      name: 'Anarkali Kurta',
      quantity: 1,
      price: 2799,
      lineTotal: 2799,
      hsn: '620442',
      taxRate: 18,
      taxRateNote: 'price above ₹2,500',
    },
    { name: 'Cotton Tee', quantity: 1, price: 799, lineTotal: 799, hsn: '6109', taxRate: 5 },
  ],
  subtotal: 3598,
  taxBreakdown: [
    { name: 'CGST', amount: 232.42 },
    { name: 'SGST', amount: 232.42 },
  ],
  total: 3598,
  paymentMethod: 'Cash',
  amountPaid: 3598,
  timestamp: '2026-11-14T09:00:00Z',
};

const rows = (data: ReceiptData, paperWidth: 58 | 80 = 80) =>
  receiptDocument(data, { formatTimestamp: () => 'x', paperWidth }).ops.flatMap((o) =>
    o.op === 'pair' ? [`${o.left}=${o.right}`] : o.op === 'line' ? [o.text] : [],
  );

describe('CQ-6A: the slab reason on the invoice line', () => {
  it('prints the reason after the rate; a line without one is unchanged', () => {
    const r = rows(invoice);
    const kurta = r.indexOf('1x Anarkali Kurta=2799.00');
    expect(r.slice(kurta + 1, kurta + 3)).toEqual([
      '   HSN 620442 | GST 18%',
      '   (price above Rs.2,500)',
    ]);
    const tee = r.indexOf('1x Cotton Tee=799.00');
    expect(r[tee + 1]).toBe('   HSN 6109 | GST 5%');
  });

  it('snapshot of the item block at 80 mm and 58 mm', () => {
    const block = (w: 58 | 80) => {
      const r = rows(invoice, w);
      const from = r.findIndex((l) => l.startsWith('1x Anarkali'));
      return r.slice(
        from,
        r.findIndex((l) => l.startsWith('Subtotal')),
      );
    };
    expect({ mm80: block(80), mm58: block(58) }).toMatchSnapshot();
  });

  it('the rupee prints as Rs. on a text printer', () => {
    const text = Buffer.from(encodeReceipt(invoice, { paperWidth: 80 })).toString('latin1');
    expect(text).toContain('(price above Rs.2,500)');
    expect(text).not.toContain('₹');
  });
});
