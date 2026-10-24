// TAX-2: tax-inclusive (MRP) prices in client-core: the till's pricing view,
// the line error, the provisional bill an offline till prints.
import { describe, expect, it } from 'vitest';
import { priceOrder, type LocalOrder } from '@ocopus/domain/browser';
import { lineErrorMessage, parsePricing, provisionalBillData } from '../src';

const INCL = { mode: 'regime' as const, regime: 'gst_india' as const, regionCode: '27', pricesIncludeTax: true as const };

describe('tax-inclusive prices (TAX-2)', () => {
  it('parsePricing reports the tax already inside the prices', () => {
    const p = priceOrder({ lines: [{ id: 'a', name: 'Tee', amount: 999, taxRate: 5 }], tax: INCL });
    const view = parsePricing(p, 'INR');
    expect(view.totalMinor).toBe(99900n);
    expect(view.taxMinor).toBe(4758n);
    expect(view.taxIncludedMinor).toBe(4758n);
    expect(parsePricing({ subtotal: 100, taxAmount: 5, total: 105, discountAmount: 0 }, 'INR').taxIncludedMinor).toBe(0n);
  });

  it('a line above its MRP has its own words', () => {
    const msg = lineErrorMessage({ reason: 'price_above_mrp', lineIndex: 0, menuItemId: 'm', optionId: null, groupId: null });
    expect(msg).toMatch(/MRP/);
  });

  it('the provisional bill prints the GST inside the prices under the total', () => {
    const pricing = priceOrder({ lines: [{ id: 'a', name: 'Tee', amount: 999, taxRate: 5 }], tax: INCL });
    const order = {
      id: '0192f3a1-7c00-7abc-8def-a10000000001',
      orderNumber: null,
      localRef: 'A-0001',
      orderType: 'takeaway',
      tableNumber: null,
      items: [{ id: 'l', menuItemId: 'm', name: 'Tee', quantity: 1, basePrice: 999, totalPrice: 999, status: 'ready', taxInclusive: true }],
      pricing,
      amountPaid: 0,
      balanceDue: 999,
    } as unknown as LocalOrder;
    const bill = provisionalBillData(order, { businessName: 'Threads', printedAt: '2026-10-24T09:00:00Z' });
    expect(bill.taxInclusive).toEqual({ taxableValue: 951.42, taxAdded: 0 });
    expect(bill.total).toBe(999);
  });
});
