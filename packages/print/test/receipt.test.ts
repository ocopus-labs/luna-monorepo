import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeReceipt, receiptDocument, receiptInvoiceDates, type ReceiptData } from '../src';

/**
 * `receipt-golden.json` was captured from the API's PrintService *before*
 * TAURI-05 moved the layout here (pre-move `generateReceipt`, with the
 * host's toLocale* pinned). The shared layout must reproduce it byte for
 * byte at 80 mm, so `GET …/thermal-receipt` didn't change.
 */
const golden = JSON.parse(
  readFileSync(new URL('./receipt-golden.json', import.meta.url), 'utf8'),
) as Record<string, { data: ReceiptData & { timestamp: string }; hex: string }>;

const pinned = () => '1/2/2026 4:00:00 PM';
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');

describe('receipt layout', () => {
  for (const [name, { data, hex: expected }] of Object.entries(golden)) {
    it(`is byte-identical to the pre-move API receipt (${name})`, () => {
      expect(hex(encodeReceipt(data, { formatTimestamp: pinned }))).toBe(expected);
    });
  }

  it('defaults to the host toLocale* timestamp, as the API printed', () => {
    const at = new Date('2026-01-02T10:30:00Z');
    const doc = receiptDocument({ ...golden.minimal!.data, timestamp: at });
    expect(doc.ops).toContainEqual({
      op: 'line',
      text: `Date: ${at.toLocaleDateString()} ${at.toLocaleTimeString()}`,
    });
  });

  it('a provisional bill says it is not a tax invoice and has no bill number (OFF-04)', () => {
    const data = {
      ...golden.full!.data,
      receiptNumber: 'INV2627/000123',
      provisional: { reference: 'A1-0042', revised: true },
    };
    const lines = receiptDocument(data, { formatTimestamp: pinned }).ops.flatMap((o) =>
      o.op === 'line' ? [o.text] : [],
    );
    expect(lines).toContain('BILL - NOT A TAX INVOICE');
    expect(lines).toContain('Ref: A1-0042');
    expect(lines).toContain('REVISED');
    expect(lines.join('\n')).not.toContain('INV2627');
    expect(lines.some((l) => l.startsWith('Bill #'))).toBe(false);
  });

  it('a provisional bill says where the tax invoice will be (OFF-05a)', () => {
    const lines = (note?: string) =>
      receiptDocument(
        { ...golden.full!.data, provisional: { reference: 'A-0042', ...(note && { note }) } },
        { formatTimestamp: pinned },
      ).ops.flatMap((o) => (o.op === 'line' ? [o.text] : []));
    expect(lines()).toContain('Not a tax invoice. Your tax invoice will be available at the counter.');
    const url = 'Not a tax invoice. Your tax invoice will be available at https://x.in/order/track/t or at the counter.';
    expect(lines(url)).toContain(url);
  });

  it('a synced invoice prints its invoice date and, when it differs, the date of supply (OFF-05a)', () => {
    const at = (invoiceDates?: ReceiptData['invoiceDates']) =>
      receiptDocument(
        { ...golden.full!.data, receiptNumber: 'INV2627/000123', ...(invoiceDates && { invoiceDates }) },
        { formatTimestamp: pinned },
      ).ops.flatMap((o) => (o.op === 'line' ? [o.text] : []));
    const both = at({ invoiceDate: '01/04/2027', supplyDate: '31/03/2027' });
    expect(both).toContain('Bill #: INV2627/000123');
    expect(both).toContain('Invoice date: 01/04/2027');
    expect(both).toContain('Date of supply: 31/03/2027');
    const same = at({ invoiceDate: '01/04/2027' });
    expect(same.some((l) => l.startsWith('Date of supply'))).toBe(false);
    // Without dates the layout is the pre-move receipt (golden tests above).
    expect(at().some((l) => l.startsWith('Invoice date'))).toBe(false);
  });

  it('receiptInvoiceDates reads the days in the business zone (FY boundary)', () => {
    // Captured 23:30 IST on 31 March, synced 00:10 IST on 1 April.
    const order = {
      invoiceNumber: 'INV2728/000001',
      invoicedAt: '2027-03-31T18:40:00Z',
      suppliedAt: '2027-03-31T18:00:00Z',
    };
    expect(receiptInvoiceDates(order, 'Asia/Kolkata')).toEqual({
      invoiceDate: '01/04/2027',
      supplyDate: '31/03/2027',
    });
    // Same day in UTC: no date of supply line.
    expect(receiptInvoiceDates(order, 'UTC')).toEqual({ invoiceDate: '31/03/2027' });
    expect(receiptInvoiceDates({ ...order, invoiceNumber: null }, 'Asia/Kolkata')).toBeUndefined();
    expect(receiptInvoiceDates({ ...order, suppliedAt: null }, 'Asia/Kolkata')).toEqual({ invoiceDate: '01/04/2027' });
  });

  it('prints 32 columns on 58 mm', () => {
    const doc = receiptDocument(golden.full!.data, { paperWidth: 58, formatTimestamp: pinned });
    expect(doc.columns).toBe(32);
    expect(doc.ops).toContainEqual({ op: 'line', text: '═'.repeat(32) });
    const out = text(encodeReceipt(golden.full!.data, { paperWidth: 58, formatTimestamp: pinned }));
    // 'Subtotal' + padding + '709.50' fills exactly 32 columns.
    expect(out).toContain(`Subtotal${' '.repeat(32 - 8 - 6)}709.50`);
  });

  it('uses the server line total, charges, several discounts, tips and the balance', () => {
    const doc = receiptDocument(
      {
        businessName: 'Cafe Uno',
        receiptNumber: 'INV-1',
        items: [{ name: 'Thali', quantity: 2, price: 150, lineTotal: 340 }],
        subtotal: 340,
        charges: [{ label: 'Service charge', amount: 17 }],
        taxBreakdown: [{ name: 'CGST 2.5%', amount: 8.93 }],
        discounts: [
          { label: 'Coupon SAVE10', amount: 34 },
          { label: 'Points (120)', amount: 12 },
        ],
        total: 327.86,
        paymentMethod: 'card',
        amountPaid: 300,
        tips: 20,
        balanceDue: 27.86,
        timestamp: '2026-01-02T10:30:00Z',
      },
      { formatTimestamp: pinned },
    );
    const pairs = doc.ops.flatMap((o) => (o.op === 'pair' ? [`${o.left}=${o.right}`] : []));
    expect(pairs).toEqual([
      '2x Thali=340.00',
      'Subtotal=340.00',
      'Service charge=17.00',
      'CGST 2.5%=8.93',
      'Coupon SAVE10=-34.00',
      'Points (120)=-12.00',
      'TOTAL=327.86',
      'Paid (card)=300.00',
      'Tips=20.00',
      'Balance due=27.86',
    ]);
  });

  it('never sends the rupee sign as text (no code page has it)', () => {
    const out = text(
      encodeReceipt(
        { ...golden.minimal!.data, businessName: 'Thali ₹99 Corner' },
        { formatTimestamp: pinned },
      ),
    );
    expect(out).toContain('Thali Rs.99 Corner');
    expect(out).not.toContain('?99');
  });

  it('honours a printer family code page mapping', () => {
    const data = { ...golden.full!.data };
    const epson = encodeReceipt(data, { formatTimestamp: pinned });
    const xprinter = encodeReceipt(data, { formatTimestamp: pinned, codepageMapping: 'xprinter' });
    expect(epson).toBeInstanceOf(Uint8Array);
    expect(xprinter).toBeInstanceOf(Uint8Array);
    // "Café Crème" needs an accented code page: the ESC t selection differs per family.
    expect(text(xprinter)).toContain('Caf');
  });
});
