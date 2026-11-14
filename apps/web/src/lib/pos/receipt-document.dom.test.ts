// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
// client-core's root pulls the ESC/POS encoder, which wants a canvas global.
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
vi.mock('$lib/media/image', () => ({ cloudImage: (src: string) => ({ src }) }));
import { parseReceipt, receiptForSplit } from '@ocopus/client-core';
import ReceiptDocument from './ReceiptDocument.svelte';

/**
 * CQ-16: the bill on screen and in the browser print: FSSAI (food), the
 * customer (last four digits), the salesperson, MRP and "You saved"; R-6: a
 * fully paid split bill is the whole tax invoice with both payments, while a
 * share's slip stays untitled (QA P2-1, by design).
 */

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

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

function render(receipt: ReturnType<typeof parseReceipt>) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  app = mount(ReceiptDocument, { target, props: { receipt, timezone: 'Asia/Kolkata' } });
  flushSync();
  return target;
}

const q = (t: HTMLElement, sel: string) => t.querySelector(sel)?.textContent?.trim() ?? null;

describe('ReceiptDocument (CQ-16)', () => {
  it('R-6: a fully paid split bill is the tax invoice, with HSN, FSSAI, customer and both payments', () => {
    const t = render(
      parseReceipt(
        raw({
          business: { fssai: '11521998000123' },
          order: { customer: { name: 'Priya Sharma', phoneLast4: '3210' } },
        }),
      ),
    );
    expect(q(t, '[data-receipt-title]')).toBe('Tax invoice');
    expect(t.textContent).toContain('Invoice INV2627/000001');
    expect(q(t, '[data-receipt-hsn]')).toContain('HSN 996331');
    expect(q(t, '[data-receipt-fssai]')).toBe('FSSAI Lic. No. 11521998000123');
    expect(q(t, '[data-receipt-customer]')).toBe('Customer: Priya Sharma, Ph ******3210');
    expect(t.textContent).toContain('Paid by Cash');
    expect(t.textContent).toContain('Paid by UPI');
  });

  it("a split share's slip stays untitled (QA P2-1) but keeps the FSSAI line", () => {
    const r = parseReceipt(raw({ business: { fssai: '11521998000123' } }));
    const t = render(receiptForSplit(r, 'p1')!);
    expect(t.querySelector('[data-receipt-title]')).toBeNull();
    expect(t.querySelector('[data-receipt-split]')).not.toBeNull();
    expect(q(t, '[data-receipt-fssai]')).toBe('FSSAI Lic. No. 11521998000123');
  });

  it('retail: salesperson, MRP over the price, and what was saved; no FSSAI', () => {
    const t = render(
      parseReceipt(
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
      ),
    );
    expect(q(t, '[data-receipt-salesperson]')).toBe('Salesperson: Arun');
    expect(q(t, '[data-receipt-mrp]')).toContain('1,499');
    expect(q(t, '[data-receipt-saved]')).toContain('400');
    expect(t.querySelector('[data-receipt-fssai]')).toBeNull();
  });
});
