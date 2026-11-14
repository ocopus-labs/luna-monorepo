import { describe, expect, it } from 'vitest';
import { receiptDocument } from '@ocopus/print';
import {
  launchEssentials,
  parseReceipt,
  parseSettingsBusiness,
  provisionalBillData,
  receiptDataFromPosReceipt,
  receiptForSplit,
} from '../src';

// CQ-16: FSSAI, the customer, MRP and "You saved" from the server receipt
// to the printed bill; the FSSAI launch essential; the settings field.

type Raw = Parameters<typeof parseReceipt>[0];

const raw = (
  over: { business?: object; order?: object; pricing?: object; lines?: object[] } = {},
) =>
  ({
    receipt: {
      business: { name: 'Spice Route', gstin: '27AAPFU0939F1ZV', ...over.business },
      order: {
        id: 'o1',
        orderNumber: 'ORD-1',
        dailyNumber: 1,
        invoiceNumber: 'INV2627/000001',
        invoicedAt: '2026-11-14T07:35:00.000Z',
        documentKind: 'tax_invoice',
        orderType: 'dine_in',
        status: 'served',
        paymentStatus: 'paid',
        tableNumber: 'T5',
        staffName: null,
        currency: 'INR',
        createdAt: '2026-11-14T07:00:00.000Z',
        ...over.order,
      },
      lines: over.lines ?? [
        {
          name: 'Butter Chicken',
          quantity: 1,
          unitPrice: 530,
          totalPrice: 530,
          modifiers: [],
          removals: [],
          hsn: '996331',
          taxRate: 5,
        },
      ],
      discounts: [],
      pricing: {
        subtotal: 530,
        discountAmount: 0,
        pointsDiscount: 0,
        pointsRedeemed: 0,
        couponCode: null,
        serviceCharge: 0,
        deliveryFee: 0,
        taxAmount: 26.5,
        taxLines: [
          { name: 'CGST', amount: 13.25 },
          { name: 'SGST', amount: 13.25 },
        ],
        total: 556.5,
        ...over.pricing,
      },
      payments: [
        {
          id: 'p1',
          paymentNumber: 'P1',
          method: 'cash',
          status: 'completed',
          amount: 278.25,
          refundedAmount: 0,
          createdAt: '',
          split: {
            mode: 'equal',
            part: 1,
            parts: 2,
            subtotal: 265,
            discount: 0,
            serviceCharge: 0,
            deliveryFee: 0,
            taxLines: [],
            taxAmount: 13.25,
            total: 278.25,
            final: false,
          },
        },
        {
          id: 'p2',
          paymentNumber: 'P2',
          method: 'upi',
          status: 'completed',
          amount: 278.25,
          refundedAmount: 0,
          createdAt: '',
        },
      ],
      totals: { paid: 556.5, refunded: 0, netPaid: 556.5, tips: 0, balanceDue: 0 },
    },
  }) as unknown as Raw;

const lines = (d: Parameters<typeof receiptDocument>[0]) =>
  receiptDocument(d, { formatTimestamp: () => 'x' }).ops.flatMap((o) =>
    o.op === 'pair' ? [`${o.left}=${o.right}`] : o.op === 'line' ? [o.text] : [],
  );

describe('parseReceipt + the printed bill (CQ-16)', () => {
  it('a food bill: FSSAI and the customer (last four only)', () => {
    const r = parseReceipt(
      raw({
        business: { fssai: '11521998000123' },
        order: { customer: { name: 'Priya Sharma', phoneLast4: '3210' } },
      }),
    );
    expect(r.business.fssai).toBe('11521998000123');
    expect(r.customer).toEqual({ name: 'Priya Sharma', phoneLast4: '3210' });
    const d = receiptDataFromPosReceipt(r);
    expect(d).toMatchObject({
      fssai: '11521998000123',
      customer: { name: 'Priya Sharma', phoneLast4: '3210' },
      documentTitle: 'TAX INVOICE',
    });
    const out = lines(d);
    expect(out).toContain('FSSAI Lic. No. 11521998000123');
    expect(out).toContain('Customer: Priya Sharma, Ph ******3210');
    // R-6: the whole bill lists both payments.
    expect(out).toContain('Paid by Cash=278.25');
    expect(out).toContain('Paid by UPI=278.25');
  });

  it('a split share keeps the FSSAI line but is not the tax invoice', () => {
    const r = parseReceipt(raw({ business: { fssai: '11521998000123' } }));
    const share = receiptForSplit(r, 'p1')!;
    const d = receiptDataFromPosReceipt(share);
    expect(d.fssai).toBe('11521998000123');
    expect(d.documentTitle).toBeUndefined();
  });

  it('a retail bill: MRP per line, "You saved", salesperson; no FSSAI', () => {
    const r = parseReceipt(
      raw({
        order: { salespeople: ['Arun'] },
        lines: [
          {
            name: 'Formal shirt',
            quantity: 2,
            unitPrice: 1299,
            totalPrice: 2598,
            modifiers: [],
            removals: [],
            mrp: 1499,
          },
        ],
        pricing: { subtotal: 2598, total: 2598, taxAmount: 0, taxLines: [], youSaved: 400 },
      }),
    );
    expect(r.lines[0].mrpMinor).toBe(149900n);
    expect(r.youSavedMinor).toBe(40000n);
    const out = lines(receiptDataFromPosReceipt(r));
    expect(out).toContain('Salesperson: Arun');
    expect(out).toContain('   MRP 1499.00');
    expect(out).toContain('You saved=400.00');
    expect(out.some((l) => l.startsWith('FSSAI'))).toBe(false);
  });

  it('an older server (no new fields): nothing new prints', () => {
    const r = parseReceipt(raw());
    expect(r.business.fssai).toBeNull();
    expect(r.customer).toBeNull();
    expect(r.youSavedMinor).toBe(0n);
    const out = lines(receiptDataFromPosReceipt(r));
    expect(out.some((l) => /FSSAI|Customer|You saved|MRP/.test(l))).toBe(false);
  });

  it('the offline provisional bill prints the FSSAI number when given', () => {
    const d = provisionalBillData(
      {
        id: 'local-1',
        localRef: 'A1-0001',
        items: [],
        pricing: { subtotal: 0, total: 0, taxAmount: 0 },
        amountPaid: 0,
        balanceDue: 0,
      } as never,
      { businessName: 'Spice Route', fssai: '11521998000123', printedAt: '2026-11-14T07:00:00Z' },
    );
    expect(d.fssai).toBe('11521998000123');
  });
});

describe('FSSAI launch essential (CQ-16)', () => {
  it('a food business without a number needs attention; with one it is ready', () => {
    const [missing] = launchEssentials({ fssaiNumber: '' });
    expect(missing).toMatchObject({ id: 'fssai', ready: false });
    const [saved] = launchEssentials({ fssaiNumber: '11521998000123' });
    expect(saved).toMatchObject({ id: 'fssai', ready: true });
  });

  it('left out when not given (non-food or not visible)', () => {
    expect(launchEssentials({}).some((e) => e.id === 'fssai')).toBe(false);
  });
});

describe('settings: the FSSAI number (CQ-16)', () => {
  it('reads businessInfo.fssaiNumber, valid only', () => {
    const base = { id: 'b1', name: 'Spice Route' };
    expect(
      parseSettingsBusiness({ ...base, businessInfo: { fssaiNumber: '11521998000123' } })
        .fssaiNumber,
    ).toBe('11521998000123');
    expect(parseSettingsBusiness({ ...base, businessInfo: { fssaiNumber: 'x' } }).fssaiNumber).toBe(
      '',
    );
    expect(parseSettingsBusiness(base).fssaiNumber).toBe('');
  });
});
