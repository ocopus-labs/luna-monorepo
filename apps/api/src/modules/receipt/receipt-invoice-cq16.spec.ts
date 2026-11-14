import { priceOrder, type TaxContext } from '@ocopus/domain';
import { PdfService } from 'src/lib/common/services/pdf.service';
import {
  buildInvoicePdfData,
  type InvoiceOrder,
} from './receipt-delivery.service';
import { receiptEmailHtml } from './receipt-email';

// CQ-16 (CQ-6A finding): the emailed receipt and the PDF invoice now carry
// what the till's tax invoice does (CGST Rule 46): title, HSN/SAC and the
// GST rate per line (with the slab note), each head, the taxable value and
// heads per rate, every tender, the FSSAI number of a food business, the
// salesperson, the customer's name and masked phone, and MRP savings.

const INTRA: TaxContext = {
  mode: 'regime',
  regime: 'gst_india',
  regionCode: 'MH',
  placeOfSupply: 'MH',
};
const GSTIN = '27AAPFU0939F1ZV';

const pricing = priceOrder({
  lines: [
    { id: 'l1', name: 'Paneer <Tikka>', amount: 320, taxRate: 5 },
    { id: 'l2', name: 'Sweet Lassi', amount: 180, taxRate: 5 },
  ],
  tax: INTRA,
});

const order = (
  type: string,
  over: Record<string, unknown> = {},
): InvoiceOrder =>
  ({
    id: 'o1',
    businessId: 'b1',
    orderNumber: 'ORD-1',
    dailyNumber: 3,
    invoiceNumber: 'INV2627/000003',
    invoicedAt: new Date('2026-11-14T08:00:00Z'),
    orderType: 'dine_in',
    status: 'served',
    paymentStatus: 'paid',
    tableNumber: 'T2',
    staffName: null,
    currency: 'INR',
    createdAt: new Date('2026-11-14T07:40:00Z'),
    taxRegime: 'regular',
    channel: null,
    customerInfo: {
      name: 'Priya Sharma',
      phone: 'v1:k1:x',
      phoneLast4: '3210',
    },
    items: [
      {
        id: 'l1',
        menuItemId: 'm1',
        name: 'Paneer <Tikka>',
        quantity: 1,
        basePrice: 320,
        totalPrice: 320,
        taxCode: '996331',
        status: 'served',
      },
      {
        id: 'l2',
        menuItemId: 'm2',
        name: 'Sweet Lassi',
        quantity: 2,
        basePrice: 90,
        totalPrice: 180,
        status: 'served',
      },
    ],
    pricing,
    orderItems: [],
    payments: [
      {
        id: 'p1',
        paymentNumber: 'PAY-1',
        method: 'cash',
        status: 'completed',
        amount: 250,
        refunds: [],
        receipt: {},
        createdAt: new Date('2026-11-14T07:55:00Z'),
      },
      {
        id: 'p2',
        paymentNumber: 'PAY-2',
        method: 'upi',
        status: 'completed',
        amount: pricing.total - 250,
        refunds: [],
        receipt: {},
        createdAt: new Date('2026-11-14T08:00:00Z'),
      },
    ],
    business: {
      name: 'Spice Route',
      type,
      logo: null,
      address: { street: 'FC Road', city: 'Pune', state: 'Maharashtra' },
      contact: { phone: '020 1234 5678' },
      businessInfo: { fssaiNumber: '11521998000123' },
      settings: { tax: { regime: 'gst_india', registrationNumber: GSTIN } },
    },
    ...over,
  }) as unknown as InvoiceOrder;

describe('invoice email + PDF data (CQ-16)', () => {
  it('a food tax invoice: title, FSSAI, HSN + rate per line, heads per rate, both tenders', () => {
    const d = buildInvoicePdfData(order('restaurant'), ['Arun']);
    expect(d).toMatchObject({
      gstin: GSTIN,
      fssai: '11521998000123',
      documentTitle: 'TAX INVOICE',
      invoiceNumber: 'INV2627/000003',
      customerName: 'Priya Sharma',
      customerPhone: '******3210',
      salesperson: 'Arun',
      paymentMethod: 'Cash + UPI',
    });
    expect(d.items.map((i) => [i.hsnCode, i.taxRate])).toEqual([
      ['996331', 5],
      ['996331', 5],
    ]);
    expect(d.taxBreakdown?.map((t) => t.name)).toEqual(['CGST', 'SGST']);
    expect(d.gstSummary).toEqual([
      {
        rate: '5%',
        taxableValue: 500,
        components: [
          { name: 'CGST 2.5%', amount: 12.5 },
          { name: 'SGST 2.5%', amount: 12.5 },
        ],
      },
    ]);
    expect(d.tenders).toEqual([
      { label: 'Cash', amount: 250 },
      { label: 'UPI', amount: pricing.total - 250 },
    ]);
    expect(d.total).toBe(pricing.total);
  });

  it('a retail invoice never prints FSSAI', () => {
    const d = buildInvoicePdfData(order('retail'));
    expect(d.fssai).toBeUndefined();
    expect(d.documentTitle).toBe('TAX INVOICE');
  });

  it('the email body carries the same, escaped, and never a whole phone', () => {
    const html = receiptEmailHtml(buildInvoicePdfData(order('cafe'), ['Arun']));
    for (const text of [
      'TAX INVOICE',
      `GSTIN: ${GSTIN}`,
      'FSSAI Lic. No. 11521998000123',
      'HSN/SAC',
      '996331',
      '5%',
      'CGST 2.5%',
      'Taxable @ 5%',
      'Paid by <strong>Cash</strong>',
      'Paid by <strong>UPI</strong>',
      'Priya Sharma, Ph ******3210',
      'Salesperson:</strong> Arun',
      'Paneer &lt;Tikka&gt;',
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('<Tikka>');
    expect(html).not.toContain('v1:k1');
  });

  it('the PDF renders with the new columns', async () => {
    const buf = await new PdfService().generateInvoice(
      buildInvoicePdfData(order('restaurant'), ['Arun']),
    );
    expect(buf.subarray(0, 4).toString()).toBe('%PDF');
  });
});
