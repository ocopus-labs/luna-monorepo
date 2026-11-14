import { describe, expect, it } from 'vitest';
import {
  defaultInventoryCategory,
  INVENTORY_CATEGORIES,
  inventoryCategoriesFor,
  VERTICALS,
} from '../src';

/** CQ-17b: stock and supplier categories follow the business's vertical. */
describe('inventoryCategoriesFor (CQ-17b)', () => {
  it('a clothing shop is offered garments, never seafood or dairy', () => {
    const retail = inventoryCategoriesFor('retail');
    expect(retail).toEqual(
      expect.arrayContaining([
        'garments',
        'fabric',
        'accessories',
        'packaging',
      ]),
    );
    for (const food of ['seafood', 'dairy', 'meat', 'vegetables', 'spices']) {
      expect(retail).not.toContain(food);
    }
  });

  it('a restaurant is offered kitchen categories, never garments', () => {
    const food = inventoryCategoriesFor('restaurant');
    expect(food).toEqual(
      expect.arrayContaining(['vegetables', 'dairy', 'meat', 'spices']),
    );
    expect(food).not.toContain('garments');
    expect(food).not.toContain('fabric');
  });

  it('a salon gets its back-bar and retail products', () => {
    expect(inventoryCategoriesFor('services')).toEqual(
      expect.arrayContaining(['retail', 'professional', 'consumables']),
    );
    expect(inventoryCategoriesFor('services')).not.toContain('seafood');
  });

  it('an unknown kind of business sees everything', () => {
    expect([...inventoryCategoriesFor('default')].sort()).toEqual(
      [...INVENTORY_CATEGORIES].sort(),
    );
  });

  it('keeps a value already saved, after the vertical list and before other', () => {
    const kept = inventoryCategoriesFor('retail', ['dairy']);
    expect(kept).toContain('dairy');
    expect(kept.at(-1)).toBe('other');
    expect(kept.indexOf('dairy')).toBeGreaterThan(kept.indexOf('equipment'));
  });

  it('ignores unknown kept values and never repeats one', () => {
    const kept = inventoryCategoriesFor('restaurant', ['nope', 'dairy']);
    expect(kept).not.toContain('nope');
    expect(new Set(kept).size).toBe(kept.length);
  });

  it('every vertical has "other" last and a valid default', () => {
    for (const v of VERTICALS) {
      const list = inventoryCategoriesFor(v);
      expect(list.at(-1), v).toBe('other');
      expect(INVENTORY_CATEGORIES as readonly string[]).toContain(
        defaultInventoryCategory(v),
      );
    }
    expect(defaultInventoryCategory('restaurant')).toBe('raw_materials');
    expect(defaultInventoryCategory('retail')).toBe('retail');
  });
});
