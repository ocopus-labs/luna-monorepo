import type { MenuData, MenuItem } from 'src/modules/menu';
import {
  decideMatch,
  decideShare,
  withRecipes,
  type ShareOutlet,
  type ShareWorld,
} from './brand-share-plan';

const NOW = '2026-11-15T10:00:00.000Z';

function item(id: string, over: Partial<MenuItem> = {}): MenuItem {
  return {
    id,
    name: 'Cotton kurta',
    categoryId: 'c1',
    price: 999,
    isAvailable: true,
    sortOrder: 1,
    styleCode: 'MFFK01',
    taxCode: '6211',
    variants: [
      { id: `${id}-m`, values: { size: 'M' }, sku: 'MFFK01-M', sortOrder: 0 },
      { id: `${id}-l`, values: { size: 'L' }, sku: 'MFFK01-L', sortOrder: 1 },
    ],
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

const menu = (items: MenuItem[]): MenuData => ({
  categories: [
    {
      id: 'c1',
      name: 'Kurtas',
      sortOrder: 1,
      isActive: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ],
  items,
  modifierGroups: [],
});

function outlet(
  id: string,
  items: MenuItem[],
  over: Partial<ShareOutlet> = {},
): ShareOutlet {
  return {
    businessId: id,
    name: `Store ${id}`,
    skip: null,
    menu: menu(items),
    aliased: new Set(),
    overrides: new Map(),
    openOrders: new Map(),
    ...over,
  };
}

function world(
  outlets: ShareOutlet[],
  brandItems: MenuItem[] = [],
): ShareWorld {
  return {
    brandCatalogId: 'brand-cat',
    currency: 'INR',
    policy: { pricePolicy: 'free', priceBandPct: null, lockedFields: [] },
    brand: { categories: [], items: brandItems, modifierGroups: [] },
    outlets,
  };
}

let n = 0;
const make = { newId: () => `id-${++n}`, now: NOW };

describe('ML-5 decideShare', () => {
  it('copies the item, links the source exactly and the sibling by SKU, keeping its price', () => {
    const w = world([
      outlet('a', [item('x')]),
      outlet('b', [
        item('s', {
          price: 949,
          styleCode: 'OLD',
          variants: [
            { id: 's-m', values: { size: 'M' }, sku: 'mffk01-m', sortOrder: 0 },
          ],
        }),
      ]),
      outlet('c', [
        item('z', { styleCode: 'NOPE', variants: [], name: 'Cotton kurta' }),
      ]),
    ]);
    const d = decideShare(w, { businessId: 'a', itemIds: ['x'] }, make);
    expect(d.blockers).toEqual([]);
    expect(d.copies).toHaveLength(1);
    const y = d.copies[0].item;
    expect(
      d.links.map((l) => [l.businessId, l.local.id, l.target.id, l.by]),
    ).toEqual([
      ['a', 'x', y.id, 'source'],
      ['b', 's', y.id, 'code'],
    ]);
    // Name-only lookalike at c is never linked.
    const sibling = d.links[1];
    expect(sibling.keep).toMatchObject({ before: '949', after: '949' });
    expect(sibling.keep.overrides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetKind: 'item', price: '949' }),
      ]),
    );
    expect(sibling.variantsAdded).toBe(1);
    expect(d.links[0].optionMap['x-m']).toBe(y.variants?.[0].id);
  });

  it('never touches a console-only franchisee, and refuses when its item would clash', () => {
    const w = world([
      outlet('a', [item('x')]),
      outlet('f', [item('fx', { styleCode: '' })], { skip: 'console_access' }),
    ]);
    const d = decideShare(w, { businessId: 'a', itemIds: ['x'] }, make);
    expect(d.links.map((l) => l.businessId)).toEqual(['a']);
    expect(d.blockers.map((b) => [b.code, b.businessId])).toEqual([
      ['code_held_elsewhere', 'f'],
    ]);
  });

  it('ignores other-currency outlets (they never read the brand)', () => {
    const w = world([
      outlet('a', [item('x')]),
      outlet('u', [item('ux')], { skip: 'other_currency' }),
    ]);
    const d = decideShare(w, { businessId: 'a', itemIds: ['x'] }, make);
    expect(d.blockers).toEqual([]);
    expect(d.links.map((l) => l.businessId)).toEqual(['a']);
  });

  it('refuses a source HQ may not write, or one outside the brand currency', () => {
    expect(
      decideShare(
        world([outlet('a', [item('x')], { skip: 'console_access' })]),
        { businessId: 'a', itemIds: ['x'] },
        make,
      ).blockers[0].code,
    ).toBe('no_access');
    expect(
      decideShare(
        world([outlet('a', [item('x')], { skip: 'other_currency' })]),
        { businessId: 'a', itemIds: ['x'] },
        make,
      ).blockers[0].code,
    ).toBe('currency_mismatch');
    expect(
      decideShare(world([]), { businessId: 'zz', itemIds: ['x'] }, make)
        .blockers[0].code,
    ).toBe('no_access');
  });

  it('refuses an excluded sibling that shares a code, but leaves an excluded style-only match alone', () => {
    const w = world([
      outlet('a', [item('x')]),
      outlet('b', [item('s')]),
      outlet('c', [item('t', { variants: [] })]),
    ]);
    const d = decideShare(
      w,
      {
        businessId: 'a',
        itemIds: ['x'],
        exclude: [
          { businessId: 'b', itemId: 's' },
          { businessId: 'c', itemId: 't' },
        ],
      },
      make,
    );
    expect(d.blockers.map((b) => [b.code, b.businessId])).toEqual([
      ['code_held_elsewhere', 'b'],
    ]);
  });

  it('refuses two lookalikes at one outlet, a code the brand has, a style code the brand has, a shared item and a combo', () => {
    const amb = decideShare(
      world([
        outlet('a', [item('x')]),
        outlet('b', [
          item('s1', { variants: [] }),
          item('s2', { variants: [] }),
        ]),
      ]),
      { businessId: 'a', itemIds: ['x'] },
      make,
    );
    expect(amb.blockers.map((b) => b.code)).toEqual(['ambiguous_match']);

    const inBrand = decideShare(
      world([outlet('a', [item('x')])], [item('y', { styleCode: 'B' })]),
      { businessId: 'a', itemIds: ['x'] },
      make,
    );
    expect(inBrand.blockers.map((b) => b.code)).toEqual(['code_in_brand']);

    const style = decideShare(
      world([outlet('a', [item('x')])], [item('y', { variants: [] })]),
      { businessId: 'a', itemIds: ['x'] },
      make,
    );
    expect(style.blockers.map((b) => b.code)).toEqual(['style_code_in_brand']);

    const shared = decideShare(
      world([outlet('a', [], { aliased: new Set(['x']) })]),
      { businessId: 'a', itemIds: ['x'] },
      make,
    );
    expect(shared.blockers.map((b) => b.code)).toEqual(['already_shared']);

    const combo = decideShare(
      world([outlet('a', [item('x', { isCombo: true, comboComponents: [] })])]),
      { businessId: 'a', itemIds: ['x'] },
      make,
    );
    expect(combo.blockers.map((b) => b.code)).toEqual(['combo_item']);
    expect(combo.copies).toEqual([]);
  });

  it('two items with the same style code in one request: the second is refused', () => {
    const d = decideShare(
      world([
        outlet('a', [item('x'), item('x2', { variants: [], sku: 'OTHER' })]),
      ]),
      { businessId: 'a', itemIds: ['x', 'x2'] },
      make,
    );
    expect(d.copies).toHaveLength(1);
    expect(d.blockers.map((b) => [b.code, b.itemId])).toEqual([
      ['style_code_in_brand', 'x2'],
    ]);
  });
});

describe('ML-5 decideMatch', () => {
  it('links outlets to existing brand items, only within the outlets asked for', () => {
    const brandY = item('y');
    const w = world(
      [
        outlet('a', [item('a1')]),
        outlet('b', [item('b1')]),
        outlet('c', [item('c1')], { skip: 'inactive' }),
      ],
      [brandY],
    );
    const all = decideMatch(w, {});
    expect(all.links.map((l) => [l.businessId, l.local.id])).toEqual([
      ['a', 'a1'],
      ['b', 'b1'],
    ]);
    expect(all.blockers).toEqual([]);
    const onlyB = decideMatch(w, { businessIds: ['b', 'not-in-scope'] });
    expect(onlyB.links.map((l) => l.businessId)).toEqual(['b']);
  });
});

describe('ML-5 withRecipes', () => {
  it('moves a variant stock link to the mapped brand variant and refuses one with no counterpart', () => {
    const w = world([
      outlet('a', [item('x')]),
      outlet('b', [
        item('s', {
          variants: [
            { id: 's-m', values: { size: 'M' }, sku: 'MFFK01-M', sortOrder: 0 },
            {
              id: 's-xl',
              values: { size: 'XL' },
              sku: 'MFFK01-XL',
              sortOrder: 1,
            },
          ],
        }),
      ]),
    ]);
    const d = decideShare(w, { businessId: 'a', itemIds: ['x'] }, make);
    const recipes = {
      a: [
        {
          id: 'ra',
          ownerType: 'catalog_option',
          menuItemId: 'x',
          optionId: 'x-m',
        },
      ],
      b: [
        {
          id: 'rb1',
          ownerType: 'catalog_option',
          menuItemId: 's',
          optionId: 's-m',
        },
        {
          id: 'rb2',
          ownerType: 'catalog_option',
          menuItemId: 's',
          optionId: 's-xl',
        },
      ],
    } as Record<
      string,
      Array<{
        id: string;
        ownerType: string;
        menuItemId: string;
        optionId: string;
      }>
    >;
    const out = withRecipes(
      d.links,
      (b) => recipes[b] ?? [],
      (b) => b,
    );
    const y = d.copies[0].item;
    expect(out.links[0].recipes.map((r) => r.toOptionId)).toEqual([
      y.variants?.[0].id,
    ]);
    expect(out.links[1].recipes.map((r) => r.toOptionId)).toEqual([
      y.variants?.[0].id,
    ]);
    // L2: a size with stock and no brand counterpart is named.
    expect(out.blockers.map((b) => [b.code, b.businessId])).toEqual([
      ['variant_unmatched', 'b'],
    ]);
    expect(out.blockers[0].details).toMatchObject({ labels: ['XL'] });
  });

  it('H3: copies a library add-on recipe onto the brand add-on, once per outlet; refuses an unmatched one', () => {
    const extras = (id: string, opts: Array<[string, string]>) => ({
      id,
      name: 'Extras',
      required: false,
      multiSelect: true,
      options: opts.map(([oid, name], i) => ({
        id: oid,
        name,
        price: 30,
        sortOrder: i,
      })),
      sortOrder: 1,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const src = outlet(
      'a',
      [item('x', { modifierGroupIds: ['g'], variants: [] })],
      {
        menu: {
          ...menu([item('x', { modifierGroupIds: ['g'], variants: [] })]),
          modifierGroups: [extras('g', [['g-shot', 'Extra shot']])],
        },
      },
    );
    const d = decideShare(
      world([src]),
      { businessId: 'a', itemIds: ['x'] },
      make,
    );
    const brandShot = d.copies[0].idMap['g-shot'];
    const out = withRecipes(
      d.links,
      () => [
        {
          id: 'rl',
          ownerType: 'catalog_option',
          menuItemId: null,
          optionId: 'g-shot',
        },
      ],
      (b) => b,
    );
    expect(out.blockers).toEqual([]);
    expect(out.links[0].libraryRecipes).toEqual([
      { recipeId: 'rl', toOptionId: brandShot },
    ]);

    // The brand group lacks the add-on: its stock recipe would be lost.
    const brandG = extras('bg', [['bg-other', 'Oat milk']]);
    const sib = outlet(
      'b',
      [item('s', { modifierGroupIds: ['lg'], variants: [], sku: 'MFFK01' })],
      {
        menu: {
          ...menu([
            item('s', {
              modifierGroupIds: ['lg'],
              variants: [],
              sku: 'MFFK01',
            }),
          ]),
          modifierGroups: [extras('lg', [['lg-shot', 'Extra shot']])],
        },
      },
    );
    const w = world(
      [sib],
      [item('y', { modifierGroupIds: ['bg'], variants: [], sku: 'MFFK01' })],
    );
    const m = decideMatch(
      { ...w, brand: { ...w.brand, modifierGroups: [brandG] } },
      {},
    );
    const r = withRecipes(
      m.links,
      () => [
        {
          id: 'rs',
          ownerType: 'catalog_option',
          menuItemId: null,
          optionId: 'lg-shot',
        },
      ],
      (b) => b,
    );
    expect(r.blockers.map((b) => b.code)).toEqual(['option_recipe_unmapped']);
  });

  it('H2: counts open orders with a line of the linked item', () => {
    const d = decideShare(
      world([outlet('a', [item('x')], { openOrders: new Map([['x', 2]]) })]),
      { businessId: 'a', itemIds: ['x'] },
      make,
    );
    expect(d.links[0].openOrders).toBe(2);
  });
});
