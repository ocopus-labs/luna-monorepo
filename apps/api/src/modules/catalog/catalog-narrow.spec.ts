import { stableStringify } from './catalog-normalise';
import { emptyRowDiff, ROW_KEYS, type RowKey } from './catalog-rows.store';
import { brandItemsOnlyChange } from './catalog-brand.repository';
import {
  expectsCovered,
  narrowWritesEnabled,
  NARROW_MAX_ITEMS,
  priceDrift,
  touchesSmallCollections,
} from './catalog.repository';
import { sameContent } from './catalog-writer';
import type { MenuData, MenuResponse } from 'src/modules/menu';

/**
 * Catalog-write scale (after RX-17): the pure parts of item-narrowed
 * writes. The real-DB proof that a narrowed write equals the full one is
 * `test/catalog-narrow-writes.e2e-spec.ts`.
 */

type Row = Record<string, unknown>;

/** What `planRowWrite` used to compare: stableStringify without version. */
function oldContent(key: RowKey, row: Row): string {
  const rest = { ...row };
  delete rest.version;
  if (key === 'optionGroups' && rest.ownerItemId !== undefined) {
    delete rest.createdAt;
    delete rest.updatedAt;
  }
  return stableStringify(rest);
}

describe('sameContent (planRowWrite row comparison)', () => {
  const samples: Row[] = [
    { id: 'a', price: '10', name: 'x' },
    { id: 'a', price: '10', name: 'x', version: 3 },
    { id: 'a', price: '10.0', name: 'x' },
    { id: 'a', price: '10', name: 'x', image: undefined },
    { id: 'a', price: '10', name: 'x', translations: { hi: { name: 'y' } } },
    { id: 'a', price: '10', name: 'x', translations: { hi: { name: 'z' } } },
    { id: 'a', name: 'x', price: '10', removals: ['onion', 'salt'] },
    { id: 'a', name: 'x', price: '10', removals: ['salt', 'onion'] },
    { id: 'a', name: 'x', price: '10', nothing: null },
    { id: 'a', name: 'x', price: 10 },
    { id: 'a', name: 'x', price: Number.NaN },
    { id: 'a', name: 'x', price: null },
    {
      id: 'g',
      ownerItemId: 'i1',
      name: 'Sizes',
      createdAt: 'T1',
      updatedAt: 'T2',
    },
    {
      id: 'g',
      ownerItemId: 'i1',
      name: 'Sizes',
      createdAt: 'T9',
      updatedAt: 'T9',
    },
    { id: 'g', name: 'Sizes', createdAt: 'T1', updatedAt: 'T2' },
    { id: 'g', name: 'Sizes', createdAt: 'T9', updatedAt: 'T9' },
  ];

  it('decides exactly as the stableStringify comparison, for every pair and table', () => {
    let different = 0;
    for (const key of ['items', 'optionGroups', 'variants'] as RowKey[]) {
      for (const a of samples) {
        for (const b of samples) {
          const want = oldContent(key, a) === oldContent(key, b);
          if (!want) different += 1;
          expect([key, a, b, sameContent(key, a, b)]).toEqual([
            key,
            a,
            b,
            want,
          ]);
        }
      }
    }
    // Non-vacuous: most pairs differ, some only by what is ignored.
    expect(different).toBeGreaterThan(100);
    expect(sameContent('items', samples[0], samples[1])).toBe(true);
    expect(sameContent('optionGroups', samples[12], samples[13])).toBe(true);
    expect(sameContent('optionGroups', samples[14], samples[15])).toBe(false);
  });
});

describe('touchesSmallCollections', () => {
  const library = new Set(['g-lib']);
  it('is false for item rows, inline lists and their options', () => {
    const d = emptyRowDiff();
    d.items.update.push({ row: { id: 'i1' } as never, version: 1 });
    d.variants.insert.push({ id: 'v1' } as never);
    d.codes.insert.push({ code: 'X' } as never);
    d.optionGroups.update.push({
      row: { id: 'inl:i1:sizes', ownerItemId: 'i1' } as never,
      version: 1,
    });
    d.options.insert.push({ id: 'o1', groupId: 'inl:i1:sizes' } as never);
    expect(touchesSmallCollections(d, library)).toBe(false);
  });

  it.each([
    ['categories', { id: 'c1' }],
    ['groups', { id: 'q1' }],
    ['groupItems', { groupId: 'q1', itemId: 'i1' }],
    ['posTabs', { id: 't1' }],
    ['optionGroups', { id: 'g-lib' }],
    ['options', { id: 'o9', groupId: 'g-lib' }],
  ] as const)('is true for a %s row', (key, row) => {
    for (const kind of ['insert', 'delete', 'upsert'] as const) {
      const d = emptyRowDiff();
      (d[key][kind] as unknown[]).push(row);
      expect(touchesSmallCollections(d, library)).toBe(true);
    }
  });

  it('knows every RowSet table', () => {
    expect(ROW_KEYS).toEqual(
      expect.arrayContaining([
        'categories',
        'groups',
        'groupItems',
        'posTabs',
        'optionGroups',
        'options',
      ]),
    );
  });
});

describe('expectsCovered', () => {
  const menu = {
    items: [{ id: 'i1', variants: [{ id: 'v1' }] }],
  } as unknown as MenuResponse;
  it('holds for scoped items, their variants, categories and library groups', () => {
    expect(
      expectsCovered(
        menu,
        ['i1'],
        [
          { kind: 'item', id: 'i1', version: 2 },
          { kind: 'variant', id: 'v1', version: 1 },
          { kind: 'category', id: 'c1', version: 1 },
          { kind: 'modifierGroup', id: 'g1', version: 1 },
          { kind: 'group', id: 'q1' },
        ],
      ),
    ).toBe(true);
  });
  it('fails for anything the narrowed read may not hold', () => {
    expect(
      expectsCovered(menu, ['i1'], [{ kind: 'item', id: 'i2', version: 1 }]),
    ).toBe(false);
    expect(
      expectsCovered(menu, ['i1'], [{ kind: 'variant', id: 'v9', version: 1 }]),
    ).toBe(false);
    expect(
      expectsCovered(menu, ['i1'], [{ kind: 'group', id: 'q1', version: 1 }]),
    ).toBe(false);
  });
});

describe('narrowed write switches', () => {
  const env = process.env.CATALOG_NARROW_WRITES;
  afterEach(() => {
    if (env === undefined) delete process.env.CATALOG_NARROW_WRITES;
    else process.env.CATALOG_NARROW_WRITES = env;
  });
  it('is on by default and off with CATALOG_NARROW_WRITES=off', () => {
    delete process.env.CATALOG_NARROW_WRITES;
    expect(narrowWritesEnabled()).toBe(true);
    process.env.CATALOG_NARROW_WRITES = 'OFF';
    expect(narrowWritesEnabled()).toBe(false);
  });
  it('bounds the scope', () => {
    expect(NARROW_MAX_ITEMS).toBeGreaterThan(10);
  });
});

describe('priceDrift (the money backstop)', () => {
  const draft = (price: unknown, order = false): MenuData =>
    ({
      categories: [],
      modifierGroups: [],
      groups: [],
      items: [
        { id: 'a', name: 'A', price, categoryId: 'c' },
        { id: 'b', name: 'B', price: 5, categoryId: 'c' },
      ].sort(() => (order ? -1 : 0)),
    }) as never;
  it('is empty for the same pricing (numeric strings, item order)', () => {
    expect(priceDrift(draft(10), draft('10', true))).toEqual([]);
  });
  it('names the path that differs', () => {
    expect(priceDrift(draft(10), draft(11))).toEqual([
      { path: 'items[a].price', left: 10, right: 11 },
    ]);
  });
});

describe('brandItemsOnlyChange (brand fan-out)', () => {
  const m = (over: Partial<MenuResponse> = {}): MenuResponse =>
    ({
      categories: [{ id: 'c1', name: 'C' }],
      modifierGroups: [],
      groups: [],
      items: [
        { id: 'i1', name: 'One', price: 1 },
        { id: 'i2', name: 'Two', price: 2 },
      ],
      ...over,
    }) as never;
  it('names the items whose wire changed', () => {
    const after = m();
    after.items[1] = { ...after.items[1], price: 3 };
    expect(brandItemsOnlyChange(m(), after)).toEqual(['i2']);
    expect(
      brandItemsOnlyChange(m(), m({ items: m().items.slice(0, 1) })),
    ).toEqual(['i2']);
  });
  it('is undefined when a category or group moved (members bump in full)', () => {
    expect(
      brandItemsOnlyChange(
        m(),
        m({ categories: [{ id: 'c1', name: 'D' }] as never }),
      ),
    ).toBeUndefined();
    expect(
      brandItemsOnlyChange(
        m(),
        m({ groups: [{ id: 'q', name: 'Q' }] as never }),
      ),
    ).toBeUndefined();
  });
});
