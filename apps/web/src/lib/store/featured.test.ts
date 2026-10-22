import { describe, expect, it } from 'vitest';
import type { MenuItem, StoreMenu } from '@ocopus/client-core';
import { pickFeatured } from './featured';

const dish = (id: string, over: Partial<MenuItem> = {}): MenuItem => ({
  id,
  categoryId: 'c',
  name: id,
  description: '',
  price: 100,
  image: null,
  veg: true,
  tags: [],
  isAvailable: true,
  avgRating: null,
  reviewCount: 0,
  likedPercent: null,
  groups: [],
  removals: [],
  ...over,
});
const menu = (items: MenuItem[]): StoreMenu => ({ categories: [{ id: 'c', name: 'C', description: '', items }] });

describe('pickFeatured (CX2 home row)', () => {
  it("keeps the owner's picks in their order, on sale only", () => {
    const m = menu([dish('a'), dish('b', { isAvailable: false }), dish('c')]);
    expect(pickFeatured(m, { featured: { title: null, itemIds: ['c', 'b', 'a'] }, recommended: true })).toEqual({
      items: [m.categories[0]!.items[2], m.categories[0]!.items[0]],
      owners: true,
    });
  });

  it('suggests tagged, then rated, then pictured dishes; none for fewer than two', () => {
    const m = menu([dish('plain'), dish('pic', { image: 'x' }), dish('rated', { avgRating: 4.5 }), dish('best', { tags: ['Bestseller'] })]);
    expect(pickFeatured(m, { featured: null, recommended: true }).items.map((i) => i.id)).toEqual(['best', 'rated', 'pic']);
    expect(pickFeatured(menu([dish('pic', { image: 'x' })]), { featured: null, recommended: true }).items).toEqual([]);
  });

  it('shows nothing when the owner turned the row off, or without a menu', () => {
    const m = menu([dish('a', { tags: ['popular'] }), dish('b', { tags: ['chef'] })]);
    expect(pickFeatured(m, { featured: null, recommended: false }).items).toEqual([]);
    expect(pickFeatured(null, { featured: null, recommended: true }).items).toEqual([]);
  });
});
