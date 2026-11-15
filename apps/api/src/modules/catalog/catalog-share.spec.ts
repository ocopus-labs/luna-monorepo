import type { MenuData, MenuItem } from 'src/modules/menu';
import { planRecipeMoves } from './catalog-adopt';
import {
  brandCopyOf,
  itemCodes,
  matchesIn,
  optionRowsOf,
  priceKeep,
  variantMapOf,
} from './catalog-share';

const NOW = '2026-11-15T10:00:00.000Z';

export function kurta(over: Partial<MenuItem> = {}): MenuItem {
  return {
    id: 'x1',
    name: 'Cotton kurta',
    categoryId: 'c-local',
    price: 999,
    isAvailable: true,
    sortOrder: 1,
    taxCode: '6211',
    customTaxRate: 5,
    styleCode: 'MFFK01',
    translations: { hi: { name: 'सूती कुर्ता' } },
    variantAxes: [
      { key: 'size', label: 'Size' },
      { key: 'colour', label: 'Colour' },
    ],
    variants: [
      {
        id: 'v-m',
        values: { size: 'M', colour: 'White' },
        sku: 'MFFK01-M-WHT',
        barcode: '8900000000017',
        sortOrder: 0,
        version: 3,
      },
      {
        id: 'v-l',
        values: { size: 'L', colour: 'White' },
        sku: 'MFFK01-L-WHT',
        price: 1099,
        sortOrder: 1,
      },
    ],
    modifiers: {
      addOns: [{ id: 'o-gift', name: 'Gift wrap', price: 50, sortOrder: 0 }],
    },
    eligibleStaffIds: ['bu-1'],
    foodCost: 120,
    version: 7,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function ids() {
  let n = 0;
  return () => `new-${++n}`;
}

const source: Pick<MenuData, 'categories' | 'modifierGroups'> = {
  categories: [
    {
      id: 'c-local',
      name: 'Kurtas',
      sortOrder: 1,
      isActive: true,
      createdAt: NOW,
      updatedAt: NOW,
      translations: { hi: { name: 'कुर्ते' } },
    },
  ],
  modifierGroups: [],
};

describe('ML-5 brandCopyOf', () => {
  it('copies the item with new ids and keeps codes, HSN, GST, translations, variants and options', () => {
    const copy = brandCopyOf(kurta(), {
      source,
      brand: { categories: [], items: [], modifierGroups: [] },
      newId: ids(),
      now: NOW,
    });
    const item = copy.item;
    expect(item.id).not.toBe('x1');
    expect(item.styleCode).toBe('MFFK01');
    expect(item.taxCode).toBe('6211');
    expect(item.customTaxRate).toBe(5);
    expect(item.translations).toEqual({ hi: { name: 'सूती कुर्ता' } });
    expect(item.variants?.map((v) => v.sku)).toEqual([
      'MFFK01-M-WHT',
      'MFFK01-L-WHT',
    ]);
    expect(item.variants?.[0].barcode).toBe('8900000000017');
    expect(item.variants?.[1].price).toBe(1099);
    expect(item.variants?.map((v) => v.id)).not.toContain('v-m');
    expect(item.variants?.[0]).not.toHaveProperty('version');
    expect(item.modifiers?.addOns?.[0].id).not.toBe('o-gift');
    // Outlet-only data never goes up to a brand row.
    expect(item).not.toHaveProperty('eligibleStaffIds');
    expect(item).not.toHaveProperty('foodCost');
    expect(item).not.toHaveProperty('version');
    // Every local id maps to its copy (recipes move exactly).
    expect(copy.idMap['v-m']).toBe(item.variants?.[0].id);
    expect(copy.idMap['o-gift']).toBe(item.modifiers?.addOns?.[0].id);
    // The category is copied (with its translations) when the brand has none of that name.
    expect(copy.createdCategory).toMatchObject({
      name: 'Kurtas',
      translations: { hi: { name: 'कुर्ते' } },
    });
    expect(item.categoryId).toBe(copy.createdCategory?.id);
  });

  it('reuses a brand category of the same name (case-insensitive)', () => {
    const copy = brandCopyOf(kurta(), {
      source,
      brand: {
        categories: [
          {
            id: 'c-brand',
            name: ' kurtas ',
            sortOrder: 4,
            isActive: true,
            createdAt: NOW,
            updatedAt: NOW,
          },
        ],
        items: [],
        modifierGroups: [],
      },
      newId: ids(),
      now: NOW,
    });
    expect(copy.createdCategory).toBeNull();
    expect(copy.item.categoryId).toBe('c-brand');
  });

  it('reuses a covering brand library group, else copies it', () => {
    const group = (id: string, opts: string[]) => ({
      id,
      name: 'Fabric',
      required: false,
      multiSelect: false,
      options: opts.map((n, i) => ({
        id: `${id}-${i}`,
        name: n,
        price: 0,
        sortOrder: i,
      })),
      sortOrder: 1,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const withGroups = {
      ...source,
      modifierGroups: [group('g-local', ['Cotton', 'Silk'])],
    };
    const x = kurta({ modifierGroupIds: ['g-local'] });
    const reused = brandCopyOf(x, {
      source: withGroups,
      brand: {
        categories: [],
        items: [],
        modifierGroups: [group('g-brand', ['silk', 'Cotton', 'Linen'])],
      },
      newId: ids(),
      now: NOW,
    });
    expect(reused.item.modifierGroupIds).toEqual(['g-brand']);
    expect(reused.createdGroups).toEqual([]);
    const copied = brandCopyOf(x, {
      source: withGroups,
      brand: {
        categories: [],
        items: [],
        modifierGroups: [group('g-brand', ['Cotton'])],
      },
      newId: ids(),
      now: NOW,
    });
    expect(copied.createdGroups).toHaveLength(1);
    expect(copied.item.modifierGroupIds).toEqual([copied.createdGroups[0].id]);
  });
});

describe('ML-5 matchesIn', () => {
  const target = kurta({ id: 'y1' });
  it('matches by a shared code (case-insensitive) or by style code, never by name alone', () => {
    const menu = {
      items: [
        kurta({
          id: 'a',
          styleCode: 'OTHER',
          variants: [
            {
              id: 'q',
              values: { size: 'M' },
              sku: 'mffk01-m-wht',
              sortOrder: 0,
            },
          ],
        }),
        kurta({ id: 'b', styleCode: ' mffk 01', variants: [], sku: undefined }),
        kurta({ id: 'c', styleCode: 'ZZZ', variants: [], sku: 'NOPE' }),
      ],
    };
    const found = matchesIn(menu, target);
    expect(found.map((m) => [m.item.id, m.by])).toEqual([
      ['a', 'code'],
      ['b', 'style'],
    ]);
    expect(found[0].codes).toEqual(['mffk01-m-wht']);
  });

  it('lists every code of an item and its variants', () => {
    expect([...itemCodes(kurta({ sku: 'K' }))].sort()).toEqual(
      ['8900000000017', 'k', 'mffk01-l-wht', 'mffk01-m-wht'].sort(),
    );
  });
});

describe('ML-5 variantMapOf / priceKeep', () => {
  const target = kurta({
    id: 'y1',
    variants: [
      {
        id: 'y-m',
        values: { size: 'M', colour: 'White' },
        sku: 'MFFK01-M-WHT',
        sortOrder: 0,
      },
      {
        id: 'y-l',
        values: { size: 'L', colour: 'White' },
        sku: 'OTHER-L',
        sortOrder: 1,
      },
      { id: 'y-xl', values: { size: 'XL', colour: 'White' }, sortOrder: 2 },
    ],
  });

  it('maps by SKU, then barcode, then values; reports new and dropped sizes', () => {
    const local = kurta({
      variants: [
        {
          id: 'l-m',
          values: { size: 'M', colour: 'White' },
          sku: 'mffk01-m-wht',
          sortOrder: 0,
        },
        { id: 'l-l', values: { size: 'l', colour: 'white' }, sortOrder: 1 },
        { id: 'l-s', values: { size: 'S', colour: 'White' }, sortOrder: 2 },
      ],
    });
    const vm = variantMapOf(local, target);
    expect(vm.map).toEqual({ 'l-m': 'y-m', 'l-l': 'y-l' });
    expect(vm.unmatched).toEqual(['l-s']);
    expect(vm.added).toEqual(['y-xl']);
  });

  it('keeps a different outlet price with an override when allowed, else reports the change', () => {
    const local = kurta({
      price: 949,
      variants: [
        {
          id: 'l-m',
          values: { size: 'M', colour: 'White' },
          sku: 'MFFK01-M-WHT',
          sortOrder: 0,
        },
      ],
    });
    const ok = priceKeep(local, target, { 'l-m': 'y-m' }, () => true);
    expect(ok.overrides).toEqual([
      { targetKind: 'item', targetId: 'y1', price: '949' },
      { targetKind: 'variant', targetId: 'y-m', price: '949' },
    ]);
    expect(ok).toMatchObject({
      before: '949',
      after: '949',
      refused: false,
      taxChanges: false,
    });
    const locked = priceKeep(local, target, { 'l-m': 'y-m' }, () => false);
    expect(locked.overrides).toEqual([]);
    expect(locked).toMatchObject({ after: '999', refused: true });
  });

  it('keeps a hidden item hidden and flags a GST difference', () => {
    const local = kurta({ isAvailable: false, taxCode: '6204', variants: [] });
    const out = priceKeep(local, target, {}, () => true);
    expect(out.overrides).toEqual([
      { targetKind: 'item', targetId: 'y1', isAvailable: false },
    ]);
    expect(out.taxChanges).toBe(true);
  });

  it('moves a variant stock recipe onto the mapped brand variant (by values, via optionRowsOf)', () => {
    const local = kurta({
      variants: [
        { id: 'l-m', values: { colour: 'white', size: 'm' }, sortOrder: 0 },
      ],
    });
    const plan = planRecipeMoves({
      recipes: [
        {
          id: 'r1',
          ownerType: 'catalog_option',
          menuItemId: 'x1',
          optionId: 'l-m',
        },
        {
          id: 'r2',
          ownerType: 'catalog_item',
          menuItemId: 'x1',
          optionId: null,
        },
      ],
      localItemId: 'x1',
      brandItemId: 'y1',
      xOptions: optionRowsOf(local),
      yOptions: optionRowsOf(target),
    });
    expect(plan.moves.map((m) => [m.recipeId, m.toOptionId])).toEqual([
      ['r1', 'y-m'],
      ['r2', null],
    ]);
    expect(plan.unmapped).toEqual([]);
  });
});
