// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => {
  const g = globalThis as { ImageData?: unknown };
  g.ImageData ??= class {};
});
import type { SalesReturn } from '@ocopus/client-core';
import ReturnSlip from './ReturnSlip.svelte';
import { creditNoteSettlement } from './slip';

/**
 * CQ-16 (V-18 repro, code level): a cash + UPI bill returned as exchange
 * credit has one refund row per tender (both `exchange_credit`, one credit
 * note). The slip used to print a line per row ("As return credit 2,000.00",
 * "As return credit 519.10") and the raw credit UUID; now it prints one
 * "Return credit" line, the short credit number, the customer and each
 * line's HSN.
 */

const exchange = {
  id: '47fd93f3-1111-4222-8333-444455556666',
  businessId: 'b1',
  orderId: 'o1',
  orderNumber: 'ORD-9',
  invoiceNumber: 'INV2627/000009',
  customer: { name: 'Vikram Mehta', phoneLast4: '4410' },
  settlement: 'exchange_credit',
  currency: 'INR',
  taxableValue: '2399.14',
  taxValue: '119.96',
  totalValue: '2519.10',
  refundIds: ['rf-1', 'rf-2'],
  creditAmount: '2519.10',
  creditBalance: '2519.10',
  creditExpiresAt: null,
  reason: null,
  createdBy: 'u1',
  createdAt: '2026-11-14T10:00:00.000Z',
  lines: [
    {
      id: 'rl-1',
      orderLineId: 'l1',
      menuItemId: 'm1',
      name: 'Formal shirt',
      quantity: 1,
      lineQuantity: 1,
      taxRate: '5.00',
      taxableValue: '1237.14',
      taxValue: '61.86',
      totalValue: '1299.00',
      restock: true,
      hsn: '6205',
    },
  ],
  refunds: [
    {
      refundId: 'rf-1',
      paymentId: 'p1',
      amount: 2000,
      method: 'exchange_credit',
      creditNoteNumber: 'INV2627/C000001',
      creditNoteFinancialYear: '2026-27',
    },
    {
      refundId: 'rf-2',
      paymentId: 'p2',
      amount: 519.1,
      method: 'exchange_credit',
      creditNoteNumber: 'INV2627/C000001',
      creditNoteFinancialYear: '2026-27',
    },
  ],
} as unknown as SalesReturn;

let app: Record<string, unknown> | null = null;
afterEach(() => {
  if (app) unmount(app);
  app = null;
  document.body.innerHTML = '';
});

describe('credit note slip (CQ-16, V-18)', () => {
  it('one "Return credit" line, one credit note, the short credit number, customer and HSN', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    app = mount(ReturnSlip, {
      target,
      props: { salesReturn: exchange, businessName: 'Mehta Fashions', timezone: 'Asia/Kolkata' },
    });
    flushSync();
    const rows = [...target.querySelectorAll('[data-slip-settlement]')].map((r) =>
      r.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^Return credit .*2,519\.10$/);
    expect(target.textContent?.match(/Credit note INV2627\/C000001/g)).toHaveLength(1);
    expect(target.querySelector('[data-slip-credit-no]')?.textContent?.trim()).toBe(
      'Credit no. 47FD93F3',
    );
    expect(target.textContent).not.toContain(exchange.id);
    expect(target.querySelector('[data-slip-customer]')?.textContent?.trim()).toBe(
      'Customer: Vikram Mehta, Ph ******4410',
    );
    expect(target.querySelector('[data-slip-hsn]')?.textContent).toContain('HSN 6205');
  });

  it('money back keeps one line per method, summed', () => {
    expect(
      creditNoteSettlement(
        [
          {
            refundId: 'a',
            paymentId: 'p1',
            amount: 100.1,
            method: 'cash',
            creditNoteNumber: null,
            creditNoteFinancialYear: null,
          },
          {
            refundId: 'b',
            paymentId: 'p2',
            amount: 50.2,
            method: 'upi',
            creditNoteNumber: null,
            creditNoteFinancialYear: null,
          },
          {
            refundId: 'c',
            paymentId: 'p3',
            amount: 0.2,
            method: 'cash',
            creditNoteNumber: null,
            creditNoteFinancialYear: null,
          },
        ],
        'INR',
      ),
    ).toEqual([
      { method: 'cash', amount: 100.3 },
      { method: 'upi', amount: 50.2 },
    ]);
  });
});
