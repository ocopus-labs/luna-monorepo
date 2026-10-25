import { ConflictException } from '@nestjs/common';
import { priceSubmittedLines } from '@ocopus/domain';
import { priceBookOf } from 'src/lib/sync/price-book';
import { emptyRowDiff } from './catalog-rows.store';
import {
  assertNoNewIdCollisions,
  effectiveMenuData,
  menuDataOf,
} from './catalog.repository';
import {
  assembleMenu,
  catalogIdCollisions,
  effectiveRowSet,
  explodeMenu,
  mergeRowSets,
  type OverrideRow,
  type RowSet,
} from './catalog-shape';

/**
 * LOC-1 (foundations plan §3.2, §3.8): a business's effective catalog = its
 * own rows ∪ its franchise's brand rows, with its outlet overrides applied
 * (`COALESCE(override, row)`, hidden = absent); local-vs-brand id
 * collisions resolve deterministically (local wins); the price book is the
 * effective menu's; a single-outlet business is byte-identical to before.
 */

const HEAD = { revision: 4, menuVersion: 1 };
const NOW = '2026-10-24T00:00:00.000Z';
const T = '2026-10-01T10:00:00.000Z';

const rowsOf = (catalogId: string, menu: unknown): RowSet => {
  const ex = explodeMenu(menu, {
    businessId: 'biz-a',
    catalogId,
    head: HEAD,
    now: NOW,
  });
  expect(ex.blocked).toBe(false);
  return ex.rows;
};

const LOCAL = {
  categories: [
    {
      id: 'c-local',
      name: 'House',
      sortOrder: 0,
      isActive: true,
      createdAt: T,
      updatedAt: T,
    },
  ],
  items: [
    {
      id: 'l-tea',
      name: 'Masala tea',
      price: 30,
      categoryId: 'c-local',
      sortOrder: 0,
      createdAt: T,
      updatedAt: T,
    },
    {
      id: 'dup',
      name: 'Local dup',
      price: 11,
      categoryId: 'c-local',
      sortOrder: 1,
      createdAt: T,
      updatedAt: T,
    },
  ],
  modifierGroups: [
    {
      id: 'g-dup',
      name: 'Local extras',
      required: false,
      multiSelect: true,
      options: [{ id: 'lo-1', name: 'Honey', price: 5 }],
      sortOrder: 0,
      createdAt: T,
      updatedAt: T,
    },
  ],
  groups: [],
};

const BRAND = {
  categories: [
    {
      id: 'c-brand',
      name: 'Brand',
      sortOrder: 1,
      isActive: true,
      createdAt: T,
      updatedAt: T,
    },
  ],
  items: [
    {
      id: 'b-burger',
      name: 'Brand burger',
      price: 200,
      categoryId: 'c-brand',
      sortOrder: 0,
      createdAt: T,
      updatedAt: T,
      modifiers: { sizes: [{ id: 'b-large', name: 'Large', price: 50 }] },
    },
    {
      id: 'b-hidden',
      name: 'Brand secret',
      price: 90,
      categoryId: 'c-brand',
      sortOrder: 1,
      createdAt: T,
      updatedAt: T,
    },
    // Collides with a local item id: dropped (local wins).
    {
      id: 'dup',
      name: 'Brand dup',
      price: 999,
      categoryId: 'c-brand',
      sortOrder: 2,
      createdAt: T,
      updatedAt: T,
    },
    // Attaches a library group whose id a local group uses: dropped.
    {
      id: 'b-uses-gdup',
      name: 'Brand with dup group',
      price: 70,
      categoryId: 'c-brand',
      modifierGroupIds: ['g-dup'],
      sortOrder: 3,
      createdAt: T,
      updatedAt: T,
    },
  ],
  modifierGroups: [
    {
      id: 'g-dup',
      name: 'Brand extras',
      required: false,
      multiSelect: true,
      options: [{ id: 'bo-1', name: 'Gold leaf', price: 500 }],
      sortOrder: 0,
      createdAt: T,
      updatedAt: T,
    },
  ],
  groups: [],
};

const ov = (
  o: Partial<OverrideRow> & Pick<OverrideRow, 'targetKind' | 'targetId'>,
): OverrideRow => ({
  businessId: 'biz-a',
  catalogId: 'brand',
  hidden: false,
  ...o,
});

describe('LOC-1 effective catalog (assembleMenu over own ∪ brand)', () => {
  const local = rowsOf('local', LOCAL);
  const brand = rowsOf('brand', BRAND);
  const both = mergeRowSets(local, brand);

  it('a single catalog passes through untouched (byte-identical reads)', () => {
    expect(effectiveRowSet(local, 'local')).toBe(local);
    expect(
      JSON.stringify(assembleMenu(local, [], { localCatalogId: 'local' })),
    ).toBe(JSON.stringify(assembleMenu(local)));
  });

  it('serves own ∪ brand, local winning every id collision', () => {
    const menu = assembleMenu(both, [], { localCatalogId: 'local' });
    expect(menu.items.map((i) => i.id).sort()).toEqual([
      'b-burger',
      'b-hidden',
      'dup',
      'l-tea',
    ]);
    expect(menu.items.find((i) => i.id === 'dup')).toMatchObject({
      name: 'Local dup',
      price: 11,
    });
    expect(menu.modifierGroups.map((g) => g.name)).toEqual(['Local extras']);
    expect(menu.categories.map((c) => c.id).sort()).toEqual([
      'c-brand',
      'c-local',
    ]);
    // Every wire id is unique.
    expect(new Set(menu.items.map((i) => i.id)).size).toBe(menu.items.length);
    // Deterministic: the same rows in another order give the same menu.
    const reversed = mergeRowSets(brand, local);
    expect(assembleMenu(reversed, [], { localCatalogId: 'local' })).toEqual(
      menu,
    );
  });

  it('reports the colliding wire ids per kind', () => {
    expect(catalogIdCollisions(local, brand)).toEqual({
      items: ['dup'],
      categories: [],
      modifierGroups: ['g-dup'],
      groups: [],
    });
  });

  it('applies overrides as COALESCE(override, row): price, availability, sort; hidden = absent', () => {
    const overrides = [
      ov({
        targetKind: 'item',
        targetId: 'b-burger',
        price: '180',
        sortOrder: 9,
      }),
      ov({ targetKind: 'option', targetId: 'b-large', price: '60' }),
      ov({ targetKind: 'item', targetId: 'b-hidden', hidden: true }),
      // An override naming the local item with the brand catalog changes
      // nothing local (overrides are keyed by catalog + id).
      ov({ targetKind: 'item', targetId: 'dup', price: '1' }),
    ];
    const menu = assembleMenu(both, overrides, { localCatalogId: 'local' });
    const burger = menu.items.find((i) => i.id === 'b-burger');
    expect(burger).toMatchObject({ price: 180, sortOrder: 9 });
    expect(burger.modifiers?.sizes?.[0]).toMatchObject({
      id: 'b-large',
      price: 60,
    });
    expect(menu.items.some((i) => i.id === 'b-hidden')).toBe(false);
    expect(menu.items.find((i) => i.id === 'dup')?.price).toBe(11);

    // Pricing (the function the API, reducer and hub share) charges the override.
    const priced = priceSubmittedLines(menu, [
      {
        menuItemId: 'b-burger',
        name: 'Brand burger',
        quantity: 2,
        modifiers: { size: { id: 'b-large', name: 'Large', price: 60 } },
      },
    ]);
    expect(priced[0]).toMatchObject({ basePrice: 180, totalPrice: 480 });
    // A hidden item is refused like a missing one.
    expect(() =>
      priceSubmittedLines(menu as never, [
        { menuItemId: 'b-hidden', name: 'Brand secret', quantity: 1 },
      ]),
    ).toThrow();
    const off = assembleMenu(
      both,
      [ov({ targetKind: 'item', targetId: 'b-burger', isAvailable: false })],
      {
        localCatalogId: 'local',
      },
    );
    expect(off.items.find((i) => i.id === 'b-burger')?.isAvailable).toBe(false);
  });

  it('the price book is the effective menu (or the compat copy itself with nothing beyond the own rows)', () => {
    const compat = menuDataOf(assembleMenu(local));
    expect(
      effectiveMenuData(
        local,
        { brand: rowsOf('none', { categories: [], items: [] }), overrides: [] },
        'local',
        compat,
      ),
    ).toBe(compat);
    const data = effectiveMenuData(
      local,
      {
        brand,
        overrides: [
          ov({ targetKind: 'item', targetId: 'b-burger', price: '180' }),
        ],
      },
      'local',
      compat,
    );
    const book = priceBookOf(data);
    expect(book.items.find((i) => i.id === 'b-burger')?.price).toBe(180);
    expect(book.items.find((i) => i.id === 'dup')?.price).toBe(11);
    expect(book.items.some((i) => i.id === 'b-uses-gdup')).toBe(false);
  });
});

describe('LOC-1 barcode / SKU collisions (local wins)', () => {
  const local = rowsOf('local', {
    categories: LOCAL.categories,
    items: [{ ...LOCAL.items[0], barcode: '890100000001' }],
  });
  const brand = rowsOf('brand', {
    categories: BRAND.categories,
    items: [
      { ...BRAND.items[0], barcode: '890100000001' },
      { ...BRAND.items[1], sku: 'SKU-1' },
    ],
  });

  it('drops a brand item carrying a live local code; keeps the rest', () => {
    const menu = assembleMenu(mergeRowSets(local, brand), [], {
      localCatalogId: 'local',
    });
    expect(menu.items.map((i) => i.id).sort()).toEqual(['b-hidden', 'l-tea']);
  });

  it('an archived local item frees its code for the brand item', () => {
    const archived = structuredClone(local);
    archived.items[0].archivedAt = '2026-10-02T00:00:00.000Z';
    const menu = assembleMenu(mergeRowSets(archived, brand), [], {
      localCatalogId: 'local',
    });
    expect(menu.items.map((i) => i.id)).toContain('b-burger');
  });

  it('refuses a brand code newly put on an own item, not one it already had', () => {
    const before = rowsOf('local', LOCAL);
    const diff = emptyRowDiff();
    diff.items.update.push({
      row: { ...before.items[0], barcode: '890100000001' },
      version: 1,
    });
    expect(() => assertNoNewIdCollisions(diff, brand, before)).toThrow(
      ConflictException,
    );
    expect(() => assertNoNewIdCollisions(diff, brand, local)).not.toThrow();
  });
});

describe('LOC-1 write-time id-collision guard', () => {
  const brand = rowsOf('brand', BRAND);

  it('refuses a new own row taking a brand wire id (409 CATALOG_ID_COLLISION)', () => {
    const diff = emptyRowDiff();
    diff.items.insert.push({
      ...rowsOf('local', LOCAL).items[0],
      id: 'b-burger',
    });
    try {
      assertNoNewIdCollisions(diff, brand);
      throw new Error('expected a conflict');
    } catch (e) {
      expect(e).toBeInstanceOf(ConflictException);
      expect((e as ConflictException).getResponse()).toMatchObject({
        code: 'CATALOG_ID_COLLISION',
        details: { items: ['b-burger'] },
      });
    }
  });

  it('lets updates of existing rows and fresh ids through, and is a no-op without a brand catalog', () => {
    const diff = emptyRowDiff();
    diff.items.insert.push({
      ...rowsOf('local', LOCAL).items[0],
      id: 'fresh-uuid',
    });
    diff.items.update.push({
      row: { ...rowsOf('local', LOCAL).items[0], id: 'dup' },
      version: 1,
    });
    expect(() => assertNoNewIdCollisions(diff, brand)).not.toThrow();
    const clash = emptyRowDiff();
    clash.items.insert.push({
      ...rowsOf('local', LOCAL).items[0],
      id: 'b-burger',
    });
    expect(() =>
      assertNoNewIdCollisions(
        clash,
        rowsOf('none', { categories: [], items: [] }),
      ),
    ).not.toThrow();
  });
});

describe('effectiveRowSet on a narrowed read (RX-17)', () => {
  it('drops a brand combo whose component a local id names, even without the brand component row', () => {
    const cat = {
      id: 'c',
      name: 'C',
      sortOrder: 0,
      isActive: true,
      createdAt: T,
      updatedAt: T,
    };
    const local = rowsOf('cat-local', {
      categories: [cat],
      items: [
        { id: 'x', name: 'Own part', price: 10, categoryId: 'c', createdAt: T },
      ],
    });
    const brand = rowsOf('cat-brand', {
      categories: [cat],
      items: [
        {
          id: 'x',
          name: 'Brand part',
          price: 5,
          categoryId: 'c',
          createdAt: T,
        },
        {
          id: 'combo',
          name: 'Brand combo',
          price: 50,
          categoryId: 'c',
          isCombo: true,
          comboComponents: [{ menuItemId: 'x', quantity: 1 }],
          createdAt: T,
        },
      ],
    });
    const full = effectiveRowSet(mergeRowSets(local, brand), 'cat-local');
    // The delta's selection: the combo and the own twin, not the brand part.
    const narrowed = mergeRowSets(local, {
      ...brand,
      items: brand.items.filter((i) => i.id === 'combo'),
    });
    const eff = effectiveRowSet(narrowed, 'cat-local');
    const ids = (r: RowSet) =>
      r.items.map((i) => `${i.catalogId}:${i.id}`).sort();
    expect(ids(full)).toEqual(['cat-local:x']);
    expect(ids(eff)).toEqual(['cat-local:x']);
  });
});
