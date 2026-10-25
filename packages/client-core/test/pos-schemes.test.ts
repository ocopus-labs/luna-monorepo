import { describe, expect, it } from 'vitest';
import {
  addToCart,
  cartApprovalDiscount,
  defaultChoices,
  emptyCart,
  parsePosMenu,
  parsePricing,
  parseQuote,
  setContext,
  setLineDiscount,
  type PosCart,
} from '../src/index';

// RX-21: schemes on the till: the quote's per-line scheme and the bill's
// total, and the STAFF-cap figure judged on the bill after schemes.

const menu = parsePosMenu(
  {
    menuVersion: 1,
    revision: 3,
    categories: [{ id: 'c', name: 'Wear', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' }],
    items: [
      { id: 'kurta', name: 'Kurta', price: 1500, categoryId: 'c', isAvailable: true, sortOrder: 0, createdAt: '', updatedAt: '' },
      { id: 'tee', name: 'Tee', price: 999, categoryId: 'c', isAvailable: true, sortOrder: 1, createdAt: '', updatedAt: '' },
    ],
    modifierGroups: [],
    groups: [],
  },
  'INR',
);

let n = 0;
function cartWith(...ids: string[]): PosCart {
  let cart = emptyCart('counter');
  for (const id of ids) {
    const item = menu.byId.get(id)!;
    const r = addToCart(cart, item, defaultChoices(item), menu.version, () => `l${++n}`);
    if (!r.ok) throw new Error(r.reason);
    cart = r.cart;
  }
  return cart;
}

describe('schemes on the till', () => {
  it('reads the scheme on each quote line and the bill total', () => {
    const quote = parseQuote({
      currency: 'INR',
      taxRegime: 'regular',
      taxNote: null,
      pricing: { subtotal: 1500, promotionAmount: 999, discountAmount: 0, taxRate: 5, taxAmount: 75, total: 1575 },
      lines: [
        {
          lineIndex: 0,
          menuItemId: 'kurta',
          name: 'Kurta',
          quantity: 1,
          basePrice: 1500,
          modifierUnitPrice: 0,
          totalPrice: 1500,
          taxRate: 5,
          promotionId: 'p-b1g1',
          promotionName: 'Buy 1 get 1',
          promotionAmount: 599.64,
        },
        { lineIndex: 1, menuItemId: 'tee', name: 'Tee', quantity: 1, basePrice: 999, modifierUnitPrice: 0, totalPrice: 999, taxRate: 5 },
      ],
    } as never);
    expect(quote.pricing.promotionMinor).toBe(99900n);
    expect(quote.lines[0]!.promotion).toEqual({ id: 'p-b1g1', name: 'Buy 1 get 1' });
    expect(quote.lines[0]!.promotionMinor).toBe(59964n);
    expect(quote.lines[1]!.promotion).toBeNull();
    expect(quote.lines[1]!.promotionMinor).toBe(0n);
    expect(parsePricing({ subtotal: 1, total: 1 }, 'INR').promotionMinor).toBe(0n);
  });

  it('judges a line discount + bill discount on the bill after schemes, as the server does', () => {
    let cart = cartWith('kurta', 'tee');
    cart = setLineDiscount(cart, cart.lines[0]!.lineId, { type: 'fixed', value: '100' });
    cart = setContext(cart, { discount: { type: 'percentage', value: '10' } });
    // Without the quote's schemes: on the gross 2,499.
    expect(cartApprovalDiscount(cart, menu)!.subtotal).toBe(2499);
    // With them (B1G1 shared 599.64 / 399.36): on 1,500.
    const judged = cartApprovalDiscount(cart, menu, [59964n, 39936n])!;
    expect(judged.subtotal).toBe(1500);
    // ₹100 off the kurta's 900.36, then 10% of 1,400 = 140: ₹240.
    expect(judged.discount).toEqual({ type: 'fixed', value: '240.00' });
  });
});
