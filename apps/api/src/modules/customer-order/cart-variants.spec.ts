// CAT-9: guest (QR / online) carts can't pick a variant yet, so an item sold
// by variant is refused (`variant_required`), never sold at the item price;
// the guest menu shows it unavailable.
import { BadRequestException } from '@nestjs/common';
import { resolveCartItems } from './customer-cart-pricing';
import { qrMenuCategories } from './public-menu';

const MENU = {
  categories: [{ id: 'c', name: 'Wear', isActive: true }],
  items: [
    {
      id: 'tee',
      name: 'Tee',
      price: 999,
      categoryId: 'c',
      isAvailable: true,
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [{ id: 'v-m', values: { size: 'M' }, sortOrder: 0 }],
    },
    { id: 'cap', name: 'Cap', price: 299, categoryId: 'c', isAvailable: true },
  ],
  modifierGroups: [],
};

describe('guest carts and variants (CAT-9)', () => {
  it('refuses an item sold by variant with variant_required', () => {
    try {
      resolveCartItems(MENU, [
        { menuItemId: 'tee', name: 'Tee', quantity: 1, basePrice: 999 },
      ]);
      throw new Error('expected a refusal');
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      expect((e as BadRequestException).getResponse()).toMatchObject({
        code: 'ORDER_ITEM_INVALID',
        details: { reason: 'variant_required', lineIndex: 0 },
      });
    }
  });

  it('still sells a plain item', () => {
    const { orderItems } = resolveCartItems(MENU, [
      { menuItemId: 'cap', name: 'Cap', quantity: 2, basePrice: 299 },
    ]);
    expect(orderItems[0]).toMatchObject({ totalPrice: 598 });
  });

  it('the guest menu shows the variant item unavailable, without its codes', () => {
    const [cat] = qrMenuCategories(MENU as never);
    const tee = cat.items.find((i) => i.id === 'tee');
    expect(tee?.isAvailable).toBe(false);
    expect(JSON.stringify(tee)).not.toContain('v-m');
  });
});
