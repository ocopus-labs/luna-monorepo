import { describe, expect, it } from 'vitest';
import { receiptCustomerLine, receiptDocument, type ReceiptData } from '../src';

/** CQ-16: FSSAI, the customer, the salesperson, MRP and "You saved". */
const rows = (data: ReceiptData) =>
  receiptDocument(data, { formatTimestamp: () => '14/11/2026 13:05' }).ops.flatMap((o) =>
    o.op === 'pair' ? [`${o.left}=${o.right}`] : o.op === 'line' ? [o.text] : [],
  );

const food: ReceiptData = {
  businessName: 'Spice Route',
  businessAddress: 'FC Road, Pune, Maharashtra, 411004',
  gstin: '27ABCDE1234F1Z5',
  fssai: '11521998000123',
  documentTitle: 'TAX INVOICE',
  receiptNumber: 'INV2627/000001',
  invoiceDates: { invoiceDate: '14/11/2026' },
  callNumber: 1,
  tableName: 'T5',
  customer: { name: 'Priya Sharma', phoneLast4: '3210' },
  items: [
    { name: 'Butter Chicken', quantity: 1, price: 530, lineTotal: 530, hsn: '996331', taxRate: 5 },
    { name: 'Butter Naan', quantity: 4, price: 60, lineTotal: 240, hsn: '996331', taxRate: 5 },
  ],
  subtotal: 770,
  taxBreakdown: [
    { name: 'CGST', amount: 19.25 },
    { name: 'SGST', amount: 19.25 },
  ],
  total: 808.5,
  paymentMethod: 'Cash + UPI',
  amountPaid: 808.5,
  tenders: [
    { label: 'Cash', amount: 404.25 },
    { label: 'UPI', amount: 404.25 },
  ],
  gstSummary: [
    {
      rate: 5,
      taxableValue: 770,
      components: [
        { name: 'CGST', rate: 2.5, amount: 19.25 },
        { name: 'SGST', rate: 2.5, amount: 19.25 },
      ],
    },
  ],
  timestamp: '2026-11-14T07:35:00Z',
};

const retail: ReceiptData = {
  businessName: 'Mehta Fashions',
  gstin: '27ABCDE1234F1Z5',
  documentTitle: 'TAX INVOICE',
  receiptNumber: 'INV2627/000002',
  salesperson: 'Arun',
  customer: { name: 'Vikram Mehta' },
  items: [
    {
      name: 'Formal shirt',
      quantity: 2,
      price: 1299,
      lineTotal: 2598,
      mrp: 1499,
      hsn: '6205',
      taxRate: 5,
    },
    { name: 'Socks', quantity: 1, price: 199, lineTotal: 199, mrp: 199, hsn: '6115', taxRate: 5 },
  ],
  subtotal: 2797,
  taxInclusive: { taxableValue: 2663.81, taxAdded: 0 },
  taxBreakdown: [
    { name: 'CGST', amount: 66.6 },
    { name: 'SGST', amount: 66.59 },
  ],
  total: 2797,
  paymentMethod: 'Card',
  amountPaid: 2797,
  youSaved: 400,
  timestamp: '2026-11-14T07:35:00Z',
};

describe('food bill (CQ-16)', () => {
  it('prints the FSSAI number under the GSTIN and the customer, phone masked', () => {
    const r = rows(food);
    expect(r.indexOf('FSSAI Lic. No. 11521998000123')).toBe(
      r.indexOf('GSTIN: 27ABCDE1234F1Z5') + 1,
    );
    expect(r).toContain('Customer: Priya Sharma, Ph ******3210');
    expect(r).toMatchSnapshot();
  });
});

describe('retail bill (CQ-16)', () => {
  it('prints the salesperson, the MRP above the price and what was saved', () => {
    const r = rows(retail);
    expect(r).toContain('Salesperson: Arun');
    expect(r).toContain('Customer: Vikram Mehta');
    expect(r[r.indexOf('2x Formal shirt=2598.00') + 1]).toBe('   MRP 1499.00');
    // Sold at MRP: no MRP line.
    expect(r[r.indexOf('1x Socks=199.00') + 1]).not.toMatch(/MRP/);
    expect(r).toContain('You saved=400.00');
    expect(r.some((l) => l.startsWith('FSSAI'))).toBe(false);
    expect(r).toMatchSnapshot();
  });
});

describe('non-food bill (CQ-16)', () => {
  it('prints no FSSAI, customer or saving lines when none are given', () => {
    const r = rows({ ...retail, customer: undefined, youSaved: undefined, salesperson: undefined });
    expect(r.some((l) => /FSSAI|Customer|You saved|Salesperson/.test(l))).toBe(false);
    expect(r).toMatchSnapshot();
  });

  it('words a customer without a phone', () => {
    expect(receiptCustomerLine({ name: 'Asha' })).toBe('Customer: Asha');
  });
});
