import { describe, expect, it } from 'vitest';
import { applyCatalogDelta, compareMenuItems, isApplicableDelta, type CatalogDeltaChanges } from '../src/catalog-delta';

// RX-17 (CAT-10a): folding a catalog delta into a held menu.

const it_ = (id: string, createdAt: string, sortOrder = 0, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  price: 1,
  createdAt,
  sortOrder,
  ...extra,
});

const held = {
  revision: 3,
  menuVersion: 1,
  lastPublished: '2026-10-01T00:00:00.000Z',
  categories: [{ id: 'c1' }],
  modifierGroups: [{ id: 'g1' }],
  groups: [{ id: 'q1' }],
  posLayout: { tabs: [{ id: 't1' }] },
  totalCategories: 1,
  totalItems: 3,
  totalModifierGroups: 1,
  items: [it_('a', '2026-01-01'), it_('b', '2026-01-02'), it_('c', '2026-01-03')],
};

const delta = (over: Partial<CatalogDeltaChanges> = {}): CatalogDeltaChanges => ({
  full: false,
  since: 3,
  revision: 5,
  menuVersion: 1.1,
  items: [it_('b', '2026-01-02', 0, { price: 9 }), it_('d', '2026-01-04')],
  removedItemIds: ['a'],
  categories: [{ id: 'c1' }, { id: 'c2' }],
  modifierGroups: [],
  groups: [],
  ...over,
});

describe('applyCatalogDelta', () => {
  it('replaces, adds and removes items; takes the collections and head numbers; recounts', () => {
    const out = applyCatalogDelta(held, delta());
    expect(out.items.map((i) => [i.id, i.price])).toEqual([
      ['b', 9],
      ['c', 1],
      ['d', 1],
    ]);
    expect(out).toMatchObject({
      revision: 5,
      menuVersion: 1.1,
      totalItems: 3,
      totalCategories: 2,
      totalModifierGroups: 0,
      categories: [{ id: 'c1' }, { id: 'c2' }],
      modifierGroups: [],
      groups: [],
    });
    // No lastPublished / posLayout in the delta = none on the menu now.
    expect(out).not.toHaveProperty('lastPublished');
    expect(out).not.toHaveProperty('posLayout');
    // The held menu is not modified.
    expect(held.items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(held.revision).toBe(3);
  });

  it('an empty delta at the same revision keeps the items and refreshes the head', () => {
    const out = applyCatalogDelta(
      held,
      delta({ since: 3, revision: 3, items: [], removedItemIds: [], lastPublished: '2026-10-02T00:00:00.000Z', posLayout: { tabs: [] } }),
    );
    expect(out.items).toEqual(held.items);
    expect(out.lastPublished).toBe('2026-10-02T00:00:00.000Z');
    expect(out.posLayout).toEqual({ tabs: [] });
  });

  it('refuses a delta that does not start at the held revision, or a full one', () => {
    expect(() => applyCatalogDelta(held, delta({ since: 2 }))).toThrow();
    expect(() => applyCatalogDelta({ ...held, revision: undefined }, delta())).toThrow();
    expect(isApplicableDelta({ full: true, since: 3, revision: 5 }, 3)).toBe(false);
    expect(isApplicableDelta(delta({ revision: 2 }), 3)).toBe(false);
    expect(isApplicableDelta(delta(), 3)).toBe(true);
  });
});

describe('compareMenuItems', () => {
  it('creation time, then sort order, then id', () => {
    const list = [
      it_('z', '2026-01-02'),
      it_('b', '2026-01-01', 2),
      it_('a', '2026-01-01', 2),
      it_('c', '2026-01-01', 1),
    ];
    expect([...list].sort(compareMenuItems).map((i) => i.id)).toEqual(['c', 'a', 'b', 'z']);
  });
});
