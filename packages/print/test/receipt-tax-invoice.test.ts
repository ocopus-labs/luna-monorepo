import { describe, expect, it } from 'vitest';
import {
  encodeHybrid,
  encodeReceipt,
  needsRaster,
  percent,
  receiptDocument,
  receiptDocumentTitle,
  receiptDueDate,
  type ReceiptData,
} from '../src';
import { fakeCanvas } from './fake-canvas';

/**
 * QA-F1: a retail tax invoice (RCP-1: GSTIN, "TAX INVOICE", HSN and rate per
 * line, GST by rate; CGST Rule 46), the tenders by their printed words and
 * an on-account bill (RCP-2/3), and the line discount (RCP-4).
 */
const invoice: ReceiptData = {
  businessName: 'Trendz Andheri',
  gstin: '27AAPFU0939F1ZV',
  documentTitle: 'TAX INVOICE',
  receiptNumber: 'ANDH2627/000340',
  items: [
    {
      name: 'Slim Fit Oxford Shirt',
      quantity: 1,
      price: 1799,
      lineTotal: 1799,
      lineDiscount: 179.9,
      hsn: '6205',
      taxRate: 5,
    },
  ],
  subtotal: 1619.1,
  taxBreakdown: [
    { name: 'CGST', amount: 38.55 },
    { name: 'SGST', amount: 38.55 },
  ],
  taxInclusive: { taxableValue: 1542, taxAdded: 0 },
  gstSummary: [
    {
      rate: 5,
      taxableValue: 1542,
      components: [
        { name: 'CGST', rate: 2.5, amount: 38.55 },
        { name: 'SGST', rate: 2.5, amount: 38.55 },
      ],
    },
  ],
  total: 1619.1,
  paymentMethod: 'Cash + Card',
  amountPaid: 1619.1,
  tenders: [
    { label: 'Cash', amount: 1000 },
    { label: 'Card', amount: 619.1 },
  ],
  timestamp: '2026-10-27T09:00:00Z',
};

const rows = (data: ReceiptData, paperWidth: 58 | 80 = 80) =>
  receiptDocument(data, { formatTimestamp: () => 'x', paperWidth }).ops.flatMap((o) =>
    o.op === 'pair' ? [`${o.left}=${o.right}`] : o.op === 'line' ? [o.text] : [],
  );

describe('QA-F1 RCP-1: the tax invoice (CGST Rule 46)', () => {
  it('prints the GSTIN, then the title, before the bill number', () => {
    const r = rows(invoice);
    const gstin = r.indexOf('GSTIN: 27AAPFU0939F1ZV');
    expect(gstin).toBeGreaterThan(-1);
    expect(r[gstin + 1]).toBe('TAX INVOICE');
    expect(r.indexOf('TAX INVOICE')).toBeLessThan(r.indexOf('Bill #: ANDH2627/000340'));
  });

  it('prints each line’s HSN and GST rate under it', () => {
    const r = rows(invoice);
    const line = r.indexOf('1x Slim Fit Oxford Shirt=1799.00');
    expect(r.slice(line + 1, line + 3)).toEqual([
      '   Line discount=-179.90',
      '   HSN 6205 | GST 5%',
    ]);
  });

  it('prints the taxable value and each head with its rate, per GST rate', () => {
    const r = rows(invoice);
    const head = r.indexOf('Prices include GST');
    expect(r.slice(head + 1, head + 4)).toEqual([
      'Taxable @ 5%=1542.00',
      '   CGST 2.5%=38.55',
      '   SGST 2.5%=38.55',
    ]);
    // The rate summary replaces the TAX-2 block (no second "Taxable value").
    expect(r.some((l) => l.startsWith('Taxable value'))).toBe(false);
  });

  it('a tax-exclusive bill heads the block "GST summary"', () => {
    const { taxInclusive: _t, ...exclusive } = invoice;
    expect(rows(exclusive)).toContain('GST summary');
  });

  it('never on a provisional (offline) bill', () => {
    const r = rows({ ...invoice, provisional: { reference: 'A1-0042' } });
    expect(r).not.toContain('TAX INVOICE');
    expect(r.some((l) => l.startsWith('Taxable @'))).toBe(false);
    expect(r).toContain('BILL - NOT A TAX INVOICE');
  });

  it('fits 58 mm: every row within 32 columns', () => {
    for (const row of rows(invoice, 58)) {
      expect(row.replace('=', '').length).toBeLessThanOrEqual(32);
    }
  });

  it('receiptDocumentTitle and percent', () => {
    expect(receiptDocumentTitle('tax_invoice')).toBe('TAX INVOICE');
    expect(receiptDocumentTitle('bill_of_supply')).toBe('BILL OF SUPPLY');
    expect(receiptDocumentTitle(null)).toBeUndefined();
    expect([percent(5), percent(2.5), percent(0.25), percent(18)]).toEqual([
      '5%',
      '2.5%',
      '0.25%',
      '18%',
    ]);
  });
});

describe('QA-F1 RCP-2/3: tenders and on account', () => {
  it('prints each tender by its word, never a stored code', () => {
    const r = rows(invoice);
    expect(r).toContain('Paid by Cash=1000.00');
    expect(r).toContain('Paid by Card=619.10');
    expect(r.some((l) => l.startsWith('Paid ('))).toBe(false);
  });

  it('an on-account bill says "On account" and its due date, not "Paid"', () => {
    const r = rows({
      ...invoice,
      tenders: [{ label: 'On account', amount: 1619.1, onAccount: true }],
      dueDate: receiptDueDate('2026-11-26'),
    });
    expect(r).toContain('On account=1619.10');
    expect(r).toContain('On account, due 26/11/2026');
    expect(r.some((l) => l.startsWith('Paid'))).toBe(false);
  });

  it('without tenders the one "Paid (…)" line prints as before', () => {
    const { tenders: _t, ...old } = invoice;
    expect(rows(old)).toContain('Paid (Cash + Card)=1619.10');
  });
});

describe('QA-F1: bytes', () => {
  it('stays text-only (no raster) in English, on both widths', () => {
    for (const paperWidth of [58, 80] as const) {
      const doc = receiptDocument(invoice, { formatTimestamp: () => 'x', paperWidth });
      expect(doc.ops.some((o) => o.op === 'line' && needsRaster(o.text))).toBe(false);
      const bytes = encodeReceipt(invoice, { formatTimestamp: () => 'x', paperWidth });
      // The hybrid encoder sends exactly the same bytes for an English bill.
      expect(Buffer.from(encodeHybrid(doc, fakeCanvas(), { paperWidth })).toString('hex')).toBe(
        Buffer.from(bytes).toString('hex'),
      );
      const text = Buffer.from(bytes).toString('latin1');
      expect(text).toContain('TAX INVOICE');
      expect(text).toContain('HSN 6205 | GST 5%');
    }
  });

  it('a local item name still rasters only its own line', () => {
    const local: ReceiptData = {
      ...invoice,
      items: invoice.items.map((i) => ({ ...i, localName: 'स्लिम फिट शर्ट' })),
    };
    const doc = receiptDocument(local, { formatTimestamp: () => 'x' });
    const rastered = doc.ops.filter((o) => o.op === 'line' && needsRaster(o.text));
    expect(rastered).toHaveLength(1);
    // The HSN line under it stays text.
    expect(rows(local)).toContain('   HSN 6205 | GST 5%');
  });
});
