import { priceBookOf } from 'src/lib/sync/price-book';
import {
  aliasedLine,
  priceLinesForSync,
  type SyncMenu,
} from './order-sync-pricing';

/**
 * ML-5 review H2: an offline (or hub) sale captured before its item was
 * shared with all locations cites the old local item X. At sync, X is gone
 * from today's menu: the sale must still be priced (never refused: it is
 * paid) and its lines must carry what deducts stock.
 */

const sizes = (id: string, large: string) => ({
  id,
  name: 'Size',
  options: [{ id: large, name: 'Large', price: 30 }],
});

/** Before the share: the outlet's own X (size Large). */
const before: SyncMenu = {
  revision: 4,
  categories: [{ id: 'c-1' }],
  modifierGroups: [sizes('g-x', 'x-large')],
  items: [
    {
      id: 'x',
      name: 'Kurta',
      price: 200,
      categoryId: 'c-1',
      modifierGroupIds: ['g-x'],
    },
  ],
};

/** After: X archived, the brand item Y (its Large is `y-large`). */
const after: SyncMenu = {
  revision: 6,
  categories: [{ id: 'c-1' }],
  modifierGroups: [sizes('g-y', 'y-large')],
  items: [
    {
      id: 'y',
      name: 'Kurta',
      price: 200,
      categoryId: 'c-1',
      modifierGroupIds: ['g-y'],
    },
  ],
};

const aliases = new Map([
  ['x', { itemId: 'y', optionMap: { 'x-large': 'y-large', 'g-x': 'g-y' } }],
]);

const line = {
  menuItemId: 'x',
  name: 'Kurta',
  quantity: 1,
  modifiers: { size: { id: 'x-large', name: 'Large', price: 30 } },
};

describe('ML-5 offline sync of a sale citing a shared item', () => {
  it('unverified revision: priced as the brand item (alias), not refused', () => {
    const r = priceLinesForSync({
      current: after,
      book: { revision: 4, verified: false, pricing: priceBookOf(before) },
      citedRevision: 4,
      lines: [line],
      capturedUnitPrices: [230],
      aliases,
    });
    expect(r.lines[0].menuItem.id).toBe('y');
    expect(r.lines[0].modifiers?.size?.id).toBe('y-large');
    expect(r.lines[0].totalPrice).toBe(230);
  });

  it('verified revision: charged from R as captured, booked as the brand item', () => {
    const r = priceLinesForSync({
      current: after,
      book: { revision: 4, verified: true, pricing: priceBookOf(before) },
      citedRevision: 4,
      lines: [line],
      capturedUnitPrices: [230],
      aliases,
    });
    expect(r.lines[0].totalPrice).toBe(230);
    // Booked as the brand item at R's price: its stock recipes apply (N4).
    expect(r.lines[0].menuItem.id).toBe('y');
    expect(r.lines[0].modifiers?.size?.id).toBe('y-large');
  });

  it('without the alias the same unverified sale is refused (the bug)', () => {
    expect(() =>
      priceLinesForSync({
        current: after,
        book: { revision: 4, verified: false, pricing: priceBookOf(before) },
        citedRevision: 4,
        lines: [line],
        capturedUnitPrices: [230],
      }),
    ).toThrow();
  });

  it('maps the variant and every option id through the option map', () => {
    expect(
      aliasedLine(
        {
          menuItemId: 'x',
          quantity: 1,
          variantId: 'x-m',
          modifiers: {
            spiceLevel: { id: 'x-hot', name: 'Hot' },
            addOns: [{ id: 'x-gift', name: 'Gift' }],
          },
        },
        {
          itemId: 'y',
          optionMap: { 'x-m': 'y-m', 'x-hot': 'y-hot', 'x-gift': 'y-gift' },
        },
      ),
    ).toMatchObject({
      menuItemId: 'y',
      variantId: 'y-m',
      modifiers: {
        spiceLevel: { id: 'y-hot' },
        addOns: [{ id: 'y-gift' }],
      },
    });
  });
});
