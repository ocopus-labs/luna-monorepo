import { describe, expect, it } from 'vitest';
import { findByCode, lineSku, parsePosMenu, posCodeMap, searchPosItems } from '../src/index';

// RX-19 (retail-plan §2.2): the scan map, built once per menu, and the shop
// till's SKU / style-code search.

const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id === 'jacket' ? 'Denim jacket' : id === 'tee' ? 'Crew tee' : 'Cap',
  price: 999,
  categoryId: 'c',
  isAvailable: true,
  sortOrder: 0,
  createdAt: '',
  updatedAt: '',
  ...extra,
});

const RAW = {
  menuVersion: 1,
  revision: 3,
  categories: [{ id: 'c', name: 'Wear', sortOrder: 0, isActive: true, createdAt: '', updatedAt: '' }],
  items: [
    item('jacket', {
      barcode: '8900000000017',
      styleCode: 'DJ-24',
      variantAxes: [{ key: 'size', label: 'Size' }],
      variants: [
        { id: 'j-m', values: { size: 'M' }, sku: 'DJ-24-M', barcode: '2900000000011', sortOrder: 0 },
        { id: 'j-l', values: { size: 'L' }, sku: 'DJ-24-L', barcode: '2900000000028', sortOrder: 1 },
      ],
    }),
    item('tee', { sku: 'TEE-1', styleCode: 'DJ-2' }),
    // A bad import: the cap's barcode clashes with a jacket variant's.
    item('cap', { barcode: '2900000000011' }),
  ],
  modifierGroups: [],
  groups: [],
};
const menu = parsePosMenu(RAW, 'INR');

describe('posCodeMap (RX-19)', () => {
  it('maps every barcode and SKU, variants to their variant, items to the item', () => {
    const map = posCodeMap(menu);
    expect(map.get('2900000000028')).toMatchObject({ item: { id: 'jacket' }, variantId: 'j-l' });
    expect(map.get('DJ-24-M')).toMatchObject({ item: { id: 'jacket' }, variantId: 'j-m' });
    expect(map.get('8900000000017')).toMatchObject({ item: { id: 'jacket' }, variantId: null });
    expect(map.get('TEE-1')).toMatchObject({ item: { id: 'tee' }, variantId: null });
  });

  it('a variant code wins a clash with an item code (deterministic)', () => {
    expect(findByCode(menu, '2900000000011')).toMatchObject({ item: { id: 'jacket' }, variantId: 'j-m' });
  });

  it('is built once per menu object, again for a new revision', () => {
    expect(posCodeMap(menu)).toBe(posCodeMap(menu));
    const next = parsePosMenu({ ...RAW, revision: 4 }, 'INR');
    expect(posCodeMap(next)).not.toBe(posCodeMap(menu));
  });

  it('trims the scanned code; unknown or empty is null', () => {
    expect(findByCode(menu, '  DJ-24-L\n')).toMatchObject({ variantId: 'j-l' });
    expect(findByCode(menu, 'nope')).toBeNull();
    expect(findByCode(menu, '   ')).toBeNull();
  });
});

describe('searchPosItems with codes (RX-19)', () => {
  it('without codes, a SKU or style code finds nothing (the food till is unchanged)', () => {
    expect(searchPosItems(menu, 'DJ-24-M')).toEqual([]);
    expect(searchPosItems(menu, 'dj-24')).toEqual([]);
    expect(searchPosItems(menu, 'denim').map((i) => i.id)).toEqual(['jacket']);
  });

  it('an exact variant SKU finds its item first', () => {
    expect(searchPosItems(menu, 'DJ-24-M', { codes: true }).map((i) => i.id)).toEqual(['jacket']);
  });

  it('a style code matches from its start, case-insensitively', () => {
    // In menu order (same category and sort order: by name).
    expect(searchPosItems(menu, 'dj-2', { codes: true }).map((i) => i.id)).toEqual(['tee', 'jacket']);
    expect(searchPosItems(menu, 'DJ-24', { codes: true }).map((i) => i.id)).toEqual(['jacket']);
  });

  it('names still match, after code hits, without duplicates', () => {
    expect(searchPosItems(menu, 'TEE-1', { codes: true }).map((i) => i.id)).toEqual(['tee']);
    expect(searchPosItems(menu, 'crew', { codes: true }).map((i) => i.id)).toEqual(['tee']);
  });
});

describe('lineSku (RX-19)', () => {
  it("is the line's variant SKU, else the item's, else null", () => {
    expect(lineSku(menu.byId.get('jacket'), { variantId: 'j-l' })).toBe('DJ-24-L');
    expect(lineSku(menu.byId.get('tee'), {})).toBe('TEE-1');
    expect(lineSku(menu.byId.get('cap'), {})).toBeNull();
    expect(lineSku(undefined, {})).toBeNull();
  });
});
