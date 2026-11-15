// QR / online place: the cart resolver snapshots "ready to serve" onto each
// line while the order waits for approval. The line stays `pending` until
// staff accept (order-ready-to-serve.spec covers the accept).
import {
  resolveCartItems,
  type CustomerMenuJson,
} from './customer-cart-pricing';

const menu: CustomerMenuJson = {
  categories: [
    { id: 'c-mains', name: 'Mains', requiresKitchen: true },
    { id: 'c-packaged', name: 'Packaged', requiresKitchen: false },
    // A category saved before the setting existed: needs prep.
    { id: 'c-old', name: 'Old' },
  ],
  items: [
    { id: 'tikka', name: 'Tikka', price: 299, categoryId: 'c-mains' },
    { id: 'cola', name: 'Cola', price: 40, categoryId: 'c-packaged' },
    {
      id: 'lassi',
      name: 'Lassi',
      price: 80,
      categoryId: 'c-packaged',
      requiresKitchen: true,
    },
    {
      id: 'water',
      name: 'Water',
      price: 20,
      categoryId: 'c-mains',
      requiresKitchen: false,
    },
    { id: 'old', name: 'Old dish', price: 10, categoryId: 'c-old' },
  ],
};

const line = (menuItemId: string) => {
  const mi = (menu.items ?? []).find((i) => i.id === menuItemId);
  if (!mi) throw new Error(menuItemId);
  return { menuItemId, name: mi.name, quantity: 1, basePrice: mi.price };
};

describe('resolveCartItems — ready to serve', () => {
  it('stamps the resolved flag (item override, else category) and keeps every line pending', () => {
    const { orderItems } = resolveCartItems(menu, [
      line('tikka'),
      line('cola'),
      line('lassi'),
      line('water'),
      line('old'),
    ]);
    expect(
      orderItems.map((i) => [i.menuItemId, i.status, i.readyToServe ?? false]),
    ).toEqual([
      ['tikka', 'pending', false],
      ['cola', 'pending', true],
      ['lassi', 'pending', false],
      ['water', 'pending', true],
      ['old', 'pending', false],
    ]);
  });

  it('prices ready-to-serve lines from the menu like any other', () => {
    const { orderItems } = resolveCartItems(menu, [
      { ...line('cola'), quantity: 3 },
    ]);
    expect(orderItems[0]).toMatchObject({ basePrice: 40, totalPrice: 120 });
  });
});

describe('resolveCartItems — veg mark (CQ-20)', () => {
  it('a guest line carries the dish mark for the KDS and KOT; unmarked stays absent', () => {
    const marked: CustomerMenuJson = {
      ...menu,
      items: (menu.items ?? []).map((i) =>
        i.id === 'tikka'
          ? { ...i, isVegetarian: false }
          : i.id === 'lassi'
            ? { ...i, isVegetarian: true }
            : i,
      ),
    };
    const { orderItems } = resolveCartItems(marked, [
      line('tikka'),
      line('lassi'),
      line('cola'),
    ]);
    expect(orderItems.map((i) => i.isVegetarian)).toEqual([
      false,
      true,
      undefined,
    ]);
    expect(orderItems[2]).not.toHaveProperty('isVegetarian');
  });
});
