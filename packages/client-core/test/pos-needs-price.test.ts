import { describe, expect, it } from 'vitest';
import { findByCode, parsePosMenu, posTabs, searchPosItems } from '../src/index';

// RX-71: an item added from the starter library without a price (₹0 and
// hidden) isn't on the till at all; a sold-out item still is.

const item = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  price: 120,
  categoryId: 'c',
  isAvailable: true,
  sortOrder: 0,
  createdAt: '',
  updatedAt: '',
  ...extra,
});

const menu = parsePosMenu(
  {
    menuVersion: 1,
    revision: 1,
    categories: [
      { id: 'c', name: 'Staples', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' },
    ],
    items: [
      item('atta', 'Wheat atta 5 kg', { price: 0, isAvailable: false, barcode: '8900000000017' }),
      item('ghee', 'Ghee 1 L', { isAvailable: false }),
      item('sugar', 'Sugar 1 kg'),
    ],
    modifierGroups: [],
    groups: [],
  },
  'INR',
);

describe('the till and "needs a price"', () => {
  it('leaves the item out of the menu, its tab, search and code lookup', () => {
    expect(menu.byId.has('atta')).toBe(false);
    expect(menu.items.map((i) => i.id)).toEqual(['ghee', 'sugar']);
    expect(posTabs(menu, []).flatMap((t) => t.itemIds)).not.toContain('atta');
    expect(searchPosItems(menu, 'atta')).toEqual([]);
    expect(findByCode(menu, '8900000000017')).toBeNull();
  });

  it('keeps a priced item that is only sold out', () => {
    expect(menu.byId.get('ghee')?.isAvailable).toBe(false);
  });
});
