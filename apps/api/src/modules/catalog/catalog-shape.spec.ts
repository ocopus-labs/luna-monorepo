/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- loose JSON fixtures */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import vm from 'vm';
import { priceBookOf } from 'src/lib/sync/price-book';
import { MENU_TEMPLATES } from 'src/modules/menu/config/menu-templates';
import {
  canonicalRows,
  corpusParity,
  planBusiness,
  type CorpusCase,
} from './catalog-backfill';
import { canonicalMenu, diffValues, menuDiff } from './catalog-normalise';
import { cartsFor, comparePricing, compareTax } from './catalog-pricing-parity';
import {
  ABSENT_TIMESTAMP,
  NO_CATEGORY_ID,
  assembleMenu,
  explodeMenu,
  inlineGroupId,
  menuResponseOf,
  type ExplodeContext,
  type ExplodeResult,
} from './catalog-shape';

/**
 * CAT-2 round trips (foundations plan §3.8): for every fixture,
 * explode → assemble must equal the input under the documented normaliser,
 * the price books must agree, and order pricing must agree over carts that
 * cover every item and option.
 */

type Json = Record<string, any>;
const API_ROOT = resolve(__dirname, '../../..');
const HEAD = {
  revision: 7,
  menuVersion: 1,
  lastPublished: '2026-10-01T10:00:00.000Z',
};
const ctx = (over: Partial<ExplodeContext> = {}): ExplodeContext => ({
  businessId: 'biz-1',
  catalogId: 'cat-1',
  head: HEAD,
  now: '2026-10-24T00:00:00.000Z',
  ...over,
});

const ZERO_GATES = {
  g1DuplicateIds: 0,
  g2DuplicateOptionIds: 0,
  g3DanglingCategoryIds: 0,
  g4DuplicateCodes: 0,
  g5ExtraHeadRows: 0,
  g6UnknownKeys: 0,
  g7Unrepresentable: 0,
};

/** Round trip + price book + pricing; returns the explode result. */
function roundTrip(blob: unknown, c: ExplodeContext = ctx()): ExplodeResult {
  const ex = explodeMenu(blob, c);
  const assembled = assembleMenu(ex.rows);
  expect(menuDiff(menuResponseOf(blob, c.head), assembled)).toEqual([]);
  expect(
    diffValues(
      canonicalMenu(priceBookOf(blob)),
      canonicalMenu(priceBookOf(assembled)),
    ),
  ).toEqual([]);
  const pricing = comparePricing(
    menuResponseOf(blob, c.head),
    assembled,
    cartsFor(blob),
  );
  expect(pricing.mismatches).toEqual([]);
  expect(
    compareTax(menuResponseOf(blob, c.head), assembled).mismatches,
  ).toEqual([]);
  expect(planBusiness(blob, c).blockedBy).toEqual([]);
  // Inline group ids never reach the wire.
  expect(JSON.stringify(assembled)).not.toContain('"inl:');
  // Exploding the assembled menu gives the same rows (stable fixpoint).
  const again = explodeMenu(assembled, c);
  expect(canonicalRows(again.rows)).toBe(canonicalRows(ex.rows));
  return ex;
}

// ── Fixtures ──────────────────────────────────────────────────────────────

let clock = Date.parse('2026-09-01T08:00:00.000Z');
const tick = () => new Date((clock += 37)).toISOString();

/** A template laid out the way `seedTemplate` → createCategory/createItem stores it. */
function templateBlob(key: string): Json {
  const t = MENU_TEMPLATES[key];
  const categories: Json[] = [];
  const items: Json[] = [];
  t.categories.forEach((cat, ci) => {
    const now = tick();
    const id = `c-${key}-${ci + 1}`;
    categories.push({
      id,
      name: cat.name,
      description: cat.description,
      sortOrder: ci + 1,
      isActive: true,
      requiresKitchen: true,
      createdAt: now,
      updatedAt: now,
    });
    cat.items.forEach((it, ii) => {
      const at = tick();
      const item: Json = {
        id: `m-${key}-${ci + 1}-${ii + 1}`,
        createdAt: at,
        updatedAt: at,
      };
      const dto: Json = {
        name: it.name,
        description: it.description,
        price: it.price,
        image: it.image,
        categoryId: id,
        isAvailable: true,
        isVegetarian: it.isVegetarian,
        isVegan: it.isVegan,
        isGlutenFree: it.isGlutenFree,
        preparationTime: it.preparationTime,
        durationMinutes: it.durationMinutes,
        sortOrder: ii,
      };
      for (const [k, v] of Object.entries(dto))
        if (v !== undefined) item[k] = v;
      items.push(item);
    });
  });
  return { categories, items, modifierGroups: [], groups: [] };
}

/** The seed menu, evaluated from prisma/seed.ts (as the FND-0a corpus does). */
function seedBlob(): Json {
  const src = readFileSync(resolve(API_ROOT, 'prisma/seed.ts'), 'utf8').replace(
    /\r\n/g,
    '\n',
  );
  const nowAt = src.indexOf('const now = new Date().toISOString();');
  const start = src.indexOf('const categories = [', nowAt);
  const end = src.indexOf('// End of the demo menu', start);
  if (nowAt < 0 || start < 0 || end < 0)
    throw new Error('seed menu block not found');
  let n = 0;
  const uuidv4 = () => `seed-${String(++n).padStart(4, '0')}`;
  const images = new Proxy(
    {},
    { get: () => new Proxy({}, { get: () => 'https://img/x.jpg' }) },
  );
  const run = vm.runInNewContext(
    `(function (uuidv4, images, now) {\n${src.slice(start, end)}\nreturn { categories, items };\n})`,
    {},
  ) as (u: () => string, i: unknown, now: string) => Json;
  // The seed writes `{ categories, items }` only.
  return run(uuidv4, images, '2026-01-01T00:00:00.000Z');
}

/** The load-test seed (test/load/seed.mjs): POST category, then POST item per row. */
function loadSeedBlob(): Json {
  const src = readFileSync(resolve(API_ROOT, 'test/load/seed.mjs'), 'utf8');
  const m = /const CATEGORIES = (\{[\s\S]*?\n\});/.exec(src);
  if (!m) throw new Error('CATEGORIES not found in test/load/seed.mjs');
  const cats = vm.runInNewContext(`(${m[1]})`) as Record<
    string,
    [string, number][]
  >;
  const categories: Json[] = [];
  const items: Json[] = [];
  Object.entries(cats).forEach(([name, rows], ci) => {
    const at = tick();
    const id = `load-c-${ci}`;
    categories.push({
      id,
      name,
      sortOrder: ci + 1,
      isActive: true,
      requiresKitchen: true,
      createdAt: at,
      updatedAt: at,
    });
    rows.forEach(([itemName, price], ii) => {
      const t = tick();
      items.push({
        id: `load-m-${ci}-${ii}`,
        name: itemName,
        price,
        categoryId: id,
        isAvailable: true,
        sortOrder: ii + 1,
        createdAt: t,
        updatedAt: t,
      });
    });
  });
  return { categories, items, modifierGroups: [], groups: [] };
}

/** The shape `tmp-inv/demo-seed.cjs` writes straight into the blob. */
function demoSeedBlob(): Json {
  const now = '2026-10-23T15:27:00.000Z';
  return {
    categories: [
      {
        id: 'demo-c-pizza',
        name: 'Pizza',
        isActive: true,
        createdAt: now,
        updatedAt: now,
        sortOrder: 1,
        description: 'Wood-fired',
        requiresKitchen: true,
      },
      {
        id: 'demo-c-bev',
        name: 'Beverages',
        isActive: true,
        createdAt: now,
        updatedAt: now,
        sortOrder: 2,
        description: 'Cold and hot',
        requiresKitchen: true,
      },
    ],
    items: [
      {
        id: 'demo-m-1',
        name: 'Margherita',
        image: 'https://img/m.jpg',
        price: 299,
        createdAt: now,
        updatedAt: now,
        sortOrder: 1,
        categoryId: 'demo-c-pizza',
        description: 'Classic',
        isAvailable: true,
        isVegetarian: true,
        preparationTime: 15,
      },
      {
        id: 'demo-m-2',
        name: 'Cold Coffee',
        image: 'https://img/c.jpg',
        price: 129,
        createdAt: now,
        updatedAt: '2026-10-23T15:28:00.000Z',
        sortOrder: 2,
        categoryId: 'demo-c-bev',
        description: 'Iced',
        isAvailable: true,
        isVegetarian: true,
        preparationTime: 3,
      },
    ],
    modifierGroups: [],
    groups: [],
  };
}

const corpus = (
  JSON.parse(
    readFileSync(
      resolve(
        API_ROOT,
        '../../packages/domain/test/fixtures/hub-runtime-parity.json',
      ),
      'utf8',
    ),
  ) as {
    pricingParity: { menus: Record<string, unknown>; cases: CorpusCase[] };
  }
).pricingParity;

/** Everything at once: inline + library groups, combos, translations, service fields, groups, layout. */
function richBlob(): Json {
  const t = '2026-09-10T10:00:00.000Z';
  const hi = { hi: { name: 'पनीर' }, mr: { name: 'पनीर', description: 'छान' } };
  return {
    categories: [
      {
        id: 'c-1',
        name: 'Mains',
        description: 'Hot',
        translations: hi,
        image: 'https://img/c1.jpg',
        sortOrder: 1,
        isActive: true,
        requiresKitchen: true,
        createdAt: t,
        updatedAt: t,
      },
      {
        id: 'c-2',
        name: 'Drinks',
        sortOrder: 2,
        isActive: false,
        requiresKitchen: false,
        createdAt: '2026-09-10T10:00:01.000Z',
        updatedAt: t,
      },
    ],
    items: [
      {
        id: 'i-pizza',
        name: 'Pizza',
        description: 'Cheesy',
        translations: hi,
        price: 300,
        image: 'https://img/p.jpg',
        categoryId: 'c-1',
        isAvailable: true,
        isVegetarian: true,
        isVegan: false,
        isGlutenFree: false,
        requiresKitchen: true,
        preparationTime: 12,
        sortOrder: 1,
        modifiers: {
          sizes: [
            {
              id: 'o-s',
              name: 'Small',
              price: 0,
              isDefault: true,
              sortOrder: 1,
              translations: { hi: { name: 'छोटा' } },
            },
            {
              id: 'o-l',
              name: 'Large',
              price: 120.5,
              sortOrder: 2,
              isAvailable: false,
            },
          ],
          spiceLevels: [],
          addOns: [{ id: 'o-cheese', name: 'Cheese', price: 40, sortOrder: 1 }],
          preparation: ['well done'],
          removals: [],
        },
        modifierGroupIds: ['g-crust', 'g-dips'],
        taxCode: '996331',
        taxCategory: 'food',
        customTaxRate: 5,
        barcode: '8901234',
        barcodeFormat: 'EAN13',
        foodCost: 41.5,
        createdAt: '2026-09-10T10:00:02.000Z',
        updatedAt: '2026-09-11T10:00:00.000Z',
      },
      {
        id: 'i-cola',
        name: 'Cola',
        price: 60,
        categoryId: 'c-2',
        isAvailable: false,
        requiresKitchen: false,
        sortOrder: 1,
        createdAt: '2026-09-10T10:00:03.000Z',
        updatedAt: t,
      },
      {
        id: 'i-fries',
        name: 'Fries',
        price: 90,
        categoryId: 'c-1',
        isAvailable: true,
        requiresKitchen: null,
        sortOrder: 2,
        createdAt: '2026-09-10T10:00:04.000Z',
        updatedAt: t,
      },
      {
        id: 'i-meal',
        name: 'Meal',
        price: 299,
        categoryId: 'c-1',
        isAvailable: true,
        sortOrder: 3,
        isCombo: true,
        comboComponents: [
          { menuItemId: 'i-pizza', name: 'Pizza', quantity: 1 },
          { menuItemId: 'i-fries', name: 'Fries', quantity: 2.5 },
        ],
        createdAt: '2026-09-10T10:00:05.000Z',
        updatedAt: t,
      },
      {
        id: 'i-cut',
        name: 'Haircut',
        price: 500,
        categoryId: 'c-1',
        isAvailable: true,
        sortOrder: 4,
        durationMinutes: 45,
        bufferBeforeMinutes: 5,
        bufferAfterMinutes: 10,
        requiresResource: true,
        eligibleStaffIds: ['bu-2', 'bu-1'],
        eligibleResourceIds: ['res-1'],
        commissionType: 'percentage',
        commissionValue: 8,
        createdAt: '2026-09-10T10:00:06.000Z',
        updatedAt: t,
      },
    ],
    modifierGroups: [
      {
        id: 'g-crust',
        name: 'Crust',
        translations: { hi: { name: 'क्रस्ट' } },
        required: true,
        multiSelect: false,
        sortOrder: 1,
        options: [
          { id: 'o-thin', name: 'Thin', price: 0, sortOrder: 1 },
          {
            id: 'o-thick',
            name: 'Thick',
            price: 30,
            sortOrder: 2,
            isAvailable: false,
          },
        ],
        createdAt: t,
        updatedAt: t,
      },
      {
        id: 'g-dips',
        name: 'Dips',
        required: false,
        multiSelect: true,
        minSelections: 0,
        maxSelections: 2,
        sortOrder: 2,
        options: [{ id: 'o-mayo', name: 'Mayo', price: 15, sortOrder: 1 }],
        createdAt: '2026-09-10T10:00:01.000Z',
        updatedAt: t,
      },
    ],
    groups: [
      {
        id: 'q-1',
        name: 'Specials',
        description: 'Today',
        icon: 'star',
        color: '#f00',
        itemIds: ['i-meal', 'i-pizza'],
        sortOrder: 1,
        isActive: true,
        createdAt: t,
        updatedAt: t,
      },
    ],
    posLayout: {
      tabs: [
        { id: 't-1', type: 'group', referenceId: 'q-1', sortOrder: 1 },
        { id: 't-2', type: 'category', referenceId: 'c-1', sortOrder: 2 },
      ],
    },
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────

describe('catalog shape: explode → assemble round trips (CAT-2)', () => {
  it.each(Object.keys(MENU_TEMPLATES))('template %s', (key) => {
    const ex = roundTrip(templateBlob(key));
    expect(ex.gates).toEqual(ZERO_GATES);
    expect(ex.rows.items.length).toBeGreaterThan(0);
    expect(ex.leftovers).toEqual([]);
  });

  it('the seed menu (prisma/seed.ts; no modifierGroups key, shared timestamps)', () => {
    const blob = seedBlob();
    const ex = roundTrip(blob);
    expect(ex.gates).toEqual(ZERO_GATES);
    expect(ex.rows.items.length).toBe((blob.items as unknown[]).length);
    expect(ex.rows.options.length).toBeGreaterThan(0);
  });

  it('the load-test seed menu (test/load/seed.mjs)', () => {
    const ex = roundTrip(loadSeedBlob());
    expect(ex.rows.items).toHaveLength(12);
    expect(ex.gates).toEqual(ZERO_GATES);
  });

  it('the demo seed shape (tmp-inv/demo-seed.cjs)', () => {
    expect(roundTrip(demoSeedBlob()).gates).toEqual(ZERO_GATES);
  });

  it.each(Object.keys(corpus.menus))(
    'FND-0a corpus menu %s (minimal items, no timestamps)',
    (name) => {
      roundTrip(corpus.menus[name]);
    },
  );

  it('prices every FND-0a corpus case identically over the assembled menus', () => {
    const r = corpusParity(corpus);
    expect(r.cases).toBe(corpus.cases.length);
    expect(r.checks).toBeGreaterThan(corpus.cases.length);
    expect(r.details).toEqual([]);
    expect(r.mismatches).toBe(0);
  });

  it('inline + library groups, combos, translations, service fields, groups and layout', () => {
    const ex = roundTrip(richBlob());
    expect(ex.gates).toEqual(ZERO_GATES);
    const { rows } = ex;
    // inline lists → groups with deterministic ids (empty list kept)
    expect(
      rows.optionGroups
        .filter((g) => g.ownerItemId)
        .map((g) => g.id)
        .sort(),
    ).toEqual([
      inlineGroupId('i-pizza', 'addOns'),
      inlineGroupId('i-pizza', 'sizes'),
      inlineGroupId('i-pizza', 'spiceLevels'),
    ]);
    expect(rows.options.find((o) => o.id === 'o-l')).toMatchObject({
      price: '120.5',
      isAvailable: false,
    });
    expect(rows.food.find((f) => f.itemId === 'i-pizza')).toMatchObject({
      preparation: ['well done'],
      removals: [],
      foodCost: '41.5',
    });
    expect(rows.service).toEqual([
      expect.objectContaining({
        itemId: 'i-cut',
        durationMinutes: 45,
        commissionValue: '8',
      }),
    ]);
    expect(rows.serviceStaff.map((s) => s.businessUserId).sort()).toEqual([
      'bu-1',
      'bu-2',
    ]);
    expect(
      rows.comboComponents.map((c) => [c.componentItemId, c.quantity]),
    ).toEqual([
      ['i-pizza', '1'],
      ['i-fries', '2.5'],
    ]);
    expect(rows.itemOptionGroups.map((a) => [a.groupId, a.position])).toEqual([
      ['g-crust', 0],
      ['g-dips', 1],
    ]);
    expect(rows.codes).toEqual([
      {
        scopeKey: 'b:biz-1',
        kind: 'barcode',
        code: '8901234',
        catalogId: 'cat-1',
        targetKind: 'item',
        targetId: 'i-pizza',
      },
    ]);
    expect(rows.posTabs).toHaveLength(2);
    // the wire keeps the modifiers shape
    const pizza = assembleMenu(rows).items.find((i) => i.id === 'i-pizza');
    expect(pizza.modifiers).toEqual({
      sizes: [
        {
          id: 'o-s',
          name: 'Small',
          price: 0,
          isDefault: true,
          sortOrder: 1,
          translations: { hi: { name: 'छोटा' } },
        },
        {
          id: 'o-l',
          name: 'Large',
          price: 120.5,
          sortOrder: 2,
          isAvailable: false,
        },
      ],
      spiceLevels: [],
      addOns: [{ id: 'o-cheese', name: 'Cheese', price: 40, sortOrder: 1 }],
      preparation: ['well done'],
      removals: [],
    });
  });

  it('keeps every id: items, categories, groups, options, tabs', () => {
    const blob = richBlob();
    const out = assembleMenu(explodeMenu(blob, ctx()).rows);
    const ids = (v: Json[]) => v.map((e) => e.id).sort();
    expect(ids(out.items)).toEqual(ids(blob.items));
    expect(ids(out.categories)).toEqual(ids(blob.categories));
    expect(ids(out.modifierGroups)).toEqual(ids(blob.modifierGroups));
    expect(ids(out.groups ?? [])).toEqual(ids(blob.groups));
    expect(ids(out.posLayout.tabs)).toEqual(ids(blob.posLayout.tabs));
  });

  it('items come back in creation order (the JSON append order); categories by sortOrder', () => {
    const blob = richBlob();
    const out = assembleMenu(explodeMenu(blob, ctx()).rows);
    expect(out.items.map((i) => i.id)).toEqual(
      blob.items.map((i: Json) => i.id),
    );
    expect(out.categories.map((c) => c.id)).toEqual(['c-1', 'c-2']);
  });
});

describe('catalog shape: edge cases and gates', () => {
  const t = '2026-09-10T10:00:00.000Z';
  const cat = (id = 'c-1', extra: Json = {}) => ({
    id,
    name: 'Cat',
    sortOrder: 1,
    isActive: true,
    requiresKitchen: true,
    createdAt: t,
    updatedAt: t,
    ...extra,
  });
  const item = (id: string, extra: Json = {}) => ({
    id,
    name: id,
    price: 100,
    categoryId: 'c-1',
    isAvailable: true,
    sortOrder: 1,
    createdAt: t,
    updatedAt: t,
    ...extra,
  });

  it('requiresKitchen absent ≡ null; false and true are kept', () => {
    const blob = {
      categories: [cat()],
      items: [
        item('a'),
        item('b', {
          requiresKitchen: null,
          createdAt: '2026-09-10T10:00:01.000Z',
        }),
        item('c', {
          requiresKitchen: false,
          createdAt: '2026-09-10T10:00:02.000Z',
        }),
      ],
      modifierGroups: [],
    };
    const ex = roundTrip(blob);
    expect(ex.rows.items.map((i) => i.requiresKitchen)).toEqual([
      undefined,
      undefined,
      false,
    ]);
    const out = assembleMenu(ex.rows).items;
    expect('requiresKitchen' in out[0]).toBe(false);
    expect(out[2].requiresKitchen).toBe(false);
  });

  it('numeric strings are stored as numbers (as priceBookOf reads them)', () => {
    const blob = {
      categories: [cat()],
      items: [
        item('a', {
          price: '120',
          modifiers: {
            sizes: [{ id: 'o1', name: 'L', price: '15.50', sortOrder: '1' }],
          },
        }),
      ],
    };
    const ex = roundTrip(blob);
    expect(ex.rows.items[0].price).toBe('120');
    expect(ex.rows.options[0]).toMatchObject({ price: '15.5', sortOrder: 1 });
    expect(assembleMenu(ex.rows).items[0].price).toBe(120);
  });

  it('timestamps compare as instants (an offset is stored as UTC)', () => {
    const blob = {
      categories: [cat()],
      items: [item('a', { createdAt: '2026-09-10T15:30:00.000+05:30' })],
    };
    const ex = roundTrip(blob);
    expect(ex.rows.items[0].createdAt).toBe('2026-09-10T10:00:00.000Z');
  });

  it('unknown keys and the superseded ingredients go to leftovers (G6) and off the wire', () => {
    const blob = {
      categories: [cat('c-1', { legacyColour: 'red' })],
      items: [
        item('a', {
          ingredients: [{ inventoryItemId: 'inv-1' }],
          foo: { bar: 1 },
        }),
      ],
      somethingElse: true,
    };
    const ex = roundTrip(blob);
    expect(ex.gates.g6UnknownKeys).toBe(4);
    expect(ex.leftovers.map((l) => [l.reason, l.path]).sort()).toEqual([
      ['G6-superseded', 'items/a/ingredients'],
      ['G6-unknown-key', '/somethingElse'],
      ['G6-unknown-key', 'categories/c-1/legacyColour'],
      ['G6-unknown-key', 'items/a/foo'],
    ]);
    expect('ingredients' in assembleMenu(ex.rows).items[0]).toBe(false);
  });

  it('G1: a duplicate item id keeps the first copy; the rest is a leftover', () => {
    const blob = {
      categories: [cat()],
      items: [item('a', { price: 100 }), item('a', { price: 999 }), item('b')],
    };
    const ex = explodeMenu(blob, ctx());
    expect(ex.gates.g1DuplicateIds).toBe(1);
    expect(ex.rows.items.map((i) => [i.id, i.price])).toEqual([
      ['a', '100'],
      ['b', '100'],
    ]);
    expect(ex.leftovers[0]).toMatchObject({
      reason: 'G1-duplicate-id',
      path: 'items[1]',
    });
  });

  it('G2: a duplicate option id (inline vs library) blocks the business', () => {
    const blob = {
      categories: [cat()],
      items: [
        item('a', {
          modifiers: {
            sizes: [{ id: 'dup', name: 'S', price: 0, sortOrder: 1 }],
          },
        }),
      ],
      modifierGroups: [
        {
          id: 'g',
          name: 'G',
          required: false,
          multiSelect: false,
          sortOrder: 1,
          options: [{ id: 'dup', name: 'X', price: 1, sortOrder: 1 }],
          createdAt: t,
          updatedAt: t,
        },
      ],
    };
    const ex = explodeMenu(blob, ctx());
    expect(ex.gates.g2DuplicateOptionIds).toBe(1);
    expect(ex.blocked).toBe(true);
  });

  it('G3: a dangling categoryId gets a hidden placeholder; the wire is unchanged', () => {
    const blob = {
      categories: [cat()],
      items: [item('a', { categoryId: 'gone' })],
    };
    const ex = roundTrip(blob);
    expect(ex.gates.g3DanglingCategoryIds).toBe(1);
    expect(ex.rows.categories.map((c) => [c.id, c.name, c.isActive])).toEqual([
      ['c-1', 'Cat', true],
      ['gone', '', false],
    ]);
    const out = assembleMenu(ex.rows);
    expect(out.categories.map((c) => c.id)).toEqual(['c-1']);
    expect(out.items[0].categoryId).toBe('gone');
  });

  it('an item without categoryId is stored under the hidden NO_CATEGORY placeholder', () => {
    const blob = {
      categories: [],
      items: [{ id: 'w', name: 'Water', price: 15 }],
    };
    const ex = roundTrip(blob);
    expect(ex.rows.items[0].categoryId).toBe(NO_CATEGORY_ID);
    expect(ex.notes.itemsWithoutCategoryId).toBe(1);
    expect(ex.gates.g3DanglingCategoryIds).toBe(0);
    expect(assembleMenu(ex.rows).categories).toEqual([]);
  });

  it('G4: a duplicate barcode stays on the first item only', () => {
    const blob = {
      categories: [cat()],
      items: [
        item('a', { barcode: '111' }),
        item('b', { barcode: '111', createdAt: '2026-09-10T10:00:01.000Z' }),
      ],
    };
    const ex = explodeMenu(blob, ctx());
    expect(ex.gates.g4DuplicateCodes).toBe(1);
    expect(ex.rows.codes.map((c) => c.targetId)).toEqual(['a']);
    expect(ex.rows.items.find((i) => i.id === 'b').barcode).toBeUndefined();
  });

  it('G7: values that do not fit their column are leftovers', () => {
    const blob = {
      categories: [cat()],
      items: [
        item('a', {
          price: 1.23456,
          preparationTime: 7.5,
          isVegetarian: 'yes',
          customTaxRate: 12.3456,
          updatedAt: '2026-09-10T10:00:00.123456Z',
        }),
      ],
    };
    const ex = explodeMenu(blob, ctx());
    expect(ex.gates.g7Unrepresentable).toBe(5);
    expect(ex.leftovers.map((l) => l.path).sort()).toEqual([
      'items/a/customTaxRate',
      'items/a/isVegetarian',
      'items/a/preparationTime',
      'items/a/price',
      'items/a/updatedAt',
    ]);
    // the only differences are exactly those fields
    const diffs = menuDiff(menuResponseOf(blob, HEAD), assembleMenu(ex.rows))
      .map((d) => d.path)
      .sort();
    expect(diffs).toEqual([
      'items[a].customTaxRate',
      'items[a].isVegetarian',
      'items[a].preparationTime',
      'items[a].price',
      'items[a].updatedAt',
    ]);
  });

  it('a combo with a deleted component stays unsellable (archived placeholder item)', () => {
    const blob = {
      categories: [cat()],
      items: [
        item('combo', {
          isCombo: true,
          comboComponents: [
            { menuItemId: 'deleted', name: 'Gone', quantity: 1 },
          ],
        }),
      ],
    };
    const ex = roundTrip(blob); // includes order-pricing parity
    expect(ex.notes.placeholderItems).toBe(1);
    expect(ex.rows.items.find((i) => i.id === 'deleted')).toMatchObject({
      archivedAt: '2026-10-24T00:00:00.000Z',
      name: 'Gone',
    });
    expect(assembleMenu(ex.rows).items.map((i) => i.id)).toEqual(['combo']);
  });

  it('a quick group keeps an id of a deleted item', () => {
    const blob = {
      categories: [cat()],
      items: [item('a')],
      groups: [
        {
          id: 'q',
          name: 'Q',
          itemIds: ['a', 'gone'],
          sortOrder: 1,
          isActive: true,
          createdAt: t,
          updatedAt: t,
        },
      ],
    };
    const ex = roundTrip(blob);
    expect(assembleMenu(ex.rows).groups[0].itemIds).toEqual(['a', 'gone']);
  });

  it('a modifierGroupIds entry naming no group is dropped as a dangling reference', () => {
    const blob = {
      categories: [cat()],
      items: [item('a', { modifierGroupIds: ['nope'] })],
    };
    const ex = explodeMenu(blob, ctx());
    expect(ex.notes.danglingModifierGroupIds).toBe(1);
    expect(ex.leftovers[0]).toMatchObject({
      reason: 'dangling-reference',
      value: 'nope',
    });
  });

  it('eligible staff naming no member of the business are dropped when the members are known', () => {
    const blob = {
      categories: [cat()],
      items: [item('a', { eligibleStaffIds: ['bu-1', 'bu-x'] })],
    };
    const ex = explodeMenu(blob, ctx({ knownStaffIds: new Set(['bu-1']) }));
    expect(ex.rows.serviceStaff.map((s) => s.businessUserId)).toEqual(['bu-1']);
    expect(ex.notes.danglingStaffOrResourceIds).toBe(1);
  });

  it('empty lists and empty modifiers read as absent; empty inline lists are kept', () => {
    const blob = {
      categories: [cat()],
      items: [
        item('a', {
          modifierGroupIds: [],
          comboComponents: [],
          eligibleStaffIds: [],
          modifiers: { sizes: [] },
        }),
      ],
    };
    const ex = roundTrip(blob);
    expect(assembleMenu(ex.rows).items[0].modifiers).toEqual({ sizes: [] });
  });

  it('an absent timestamp is not invented on the wire', () => {
    const ex = roundTrip({
      categories: [{ id: 'c', name: 'C' }],
      items: [{ id: 'i', name: 'I', price: 1, categoryId: 'c' }],
    });
    expect(ex.rows.items[0].createdAt).toBe(ABSENT_TIMESTAMP);
    const out = assembleMenu(ex.rows);
    expect('createdAt' in out.items[0]).toBe(false);
    expect('createdAt' in out.categories[0]).toBe(false);
  });

  it('an empty or missing blob assembles to the empty menu', () => {
    for (const blob of [undefined, null, {}]) {
      const ex = explodeMenu(blob, ctx());
      expect(ex.gates).toEqual(ZERO_GATES);
      const out = assembleMenu(ex.rows);
      expect(out).toMatchObject({
        categories: [],
        items: [],
        modifierGroups: [],
        groups: [],
        totalItems: 0,
        revision: 7,
      });
      expect(out.posLayout).toBeUndefined();
    }
  });

  it('applies outlet overrides: price, availability, hidden, sort order', () => {
    const blob = {
      categories: [cat()],
      items: [
        item('a', {
          modifiers: {
            sizes: [
              { id: 'o1', name: 'L', price: 10, sortOrder: 1 },
              { id: 'o2', name: 'XL', price: 20, sortOrder: 2 },
            ],
          },
        }),
        item('b', { createdAt: '2026-09-10T10:00:01.000Z' }),
      ],
    };
    const { rows } = explodeMenu(blob, ctx());
    const base = { businessId: 'biz-1', catalogId: 'cat-1', hidden: false };
    const out = assembleMenu(rows, [
      {
        ...base,
        targetKind: 'item',
        targetId: 'a',
        price: '150',
        isAvailable: false,
        sortOrder: 9,
      },
      { ...base, targetKind: 'item', targetId: 'b', hidden: true },
      { ...base, targetKind: 'option', targetId: 'o1', price: '12' },
      { ...base, targetKind: 'option', targetId: 'o2', hidden: true },
    ]);
    expect(out.items).toHaveLength(1);
    expect(out.items[0]).toMatchObject({
      id: 'a',
      price: 150,
      isAvailable: false,
      sortOrder: 9,
    });
    expect(out.items[0].modifiers.sizes).toEqual([
      { id: 'o1', name: 'L', price: 12, sortOrder: 1 },
    ]);
  });

  it('the normaliser still sees real differences', () => {
    const blob = { categories: [cat()], items: [item('a')] };
    const out = assembleMenu(explodeMenu(blob, ctx()).rows);
    out.items[0].price = 101;
    expect(
      menuDiff(menuResponseOf(blob, HEAD), out).map((d) => d.path),
    ).toEqual(['items[a].price']);
  });
});

describe('catalog backfill plan: refuses rows that would sell or charge differently', () => {
  const t = '2026-09-10T10:00:00.000Z';
  const cat = (extra: Json = {}) => ({
    id: 'c-1',
    name: 'Cat',
    sortOrder: 1,
    isActive: true,
    requiresKitchen: true,
    createdAt: t,
    updatedAt: t,
    ...extra,
  });
  const item = (id: string, extra: Json = {}) => ({
    id,
    name: id,
    price: 100,
    categoryId: 'c-1',
    isAvailable: true,
    sortOrder: 1,
    createdAt: t,
    updatedAt: t,
    ...extra,
  });
  const group = (id: string, extra: Json = {}) => ({
    id,
    name: id,
    required: false,
    multiSelect: false,
    sortOrder: 1,
    options: [{ id: `${id}-o`, name: 'O', price: 10, sortOrder: 1 }],
    createdAt: t,
    updatedAt: t,
    ...extra,
  });
  const blockedBy = (blob: unknown) => planBusiness(blob, ctx()).blockedBy;

  it('a clean menu is not blocked', () => {
    expect(blockedBy(richBlob())).toEqual([]);
  });

  it('G1 duplicate items with different prices (the order path charges the last copy)', () => {
    const p = planBusiness(
      {
        categories: [cat()],
        items: [item('a', { price: 100 }), item('a', { price: 999 })],
      },
      ctx(),
    );
    expect(p.blockedBy).toEqual(['parity']);
    expect(p.parity.pricing.mismatches.length).toBeGreaterThan(0);
  });

  it('G1 duplicate library groups with different rules', () => {
    expect(
      blockedBy({
        categories: [cat()],
        items: [item('a', { modifierGroupIds: ['g'] })],
        modifierGroups: [
          group('g'),
          {
            ...group('g', { required: true }),
            options: [{ id: 'g-o2', name: 'P', price: 50, sortOrder: 1 }],
          },
        ],
      }),
    ).toEqual(['parity']);
  });

  it('G7 prices beyond numeric(14,4) are never stored as free', () => {
    expect(
      blockedBy({
        categories: [cat()],
        items: [item('a', { price: 1.23456 })],
      }),
    ).toEqual(['parity']);
    expect(
      blockedBy({
        categories: [cat()],
        items: [
          item('a', {
            modifiers: {
              addOns: [
                {
                  id: 'o',
                  name: 'O',
                  price: 0.30000000000000004,
                  sortOrder: 1,
                },
              ],
            },
          }),
        ],
      }),
    ).toEqual(['parity']);
  });

  it('isCombo as a string with an unavailable component', () => {
    expect(
      blockedBy({
        categories: [cat()],
        items: [
          item('x', { isAvailable: false }),
          item('combo', {
            isCombo: 'true',
            comboComponents: [{ menuItemId: 'x', name: 'X', quantity: 1 }],
          }),
        ],
      }),
    ).toEqual(['parity']);
  });

  it('a combo with a null entry or a numeric menuItemId', () => {
    expect(
      blockedBy({
        categories: [cat()],
        items: [item('c', { isCombo: true, comboComponents: [null] })],
      }),
    ).toEqual(['parity']);
    expect(
      blockedBy({
        categories: [cat()],
        items: [
          item('c', {
            isCombo: true,
            comboComponents: [{ menuItemId: 7, quantity: 1 }],
          }),
        ],
      }),
    ).toEqual(['parity']);
  });

  it('library group rules of the wrong type', () => {
    const withGroup = (g: Json) => ({
      categories: [cat()],
      items: [item('a', { modifierGroupIds: ['g'] })],
      modifierGroups: [g],
    });
    expect(blockedBy(withGroup(group('g', { required: 'true' })))).toEqual([
      'parity',
    ]);
    expect(blockedBy(withGroup(group('g', { multiSelect: 'false' })))).toEqual([
      'parity',
    ]);
    expect(blockedBy(withGroup(group('g', { minSelections: 1.5 })))).toEqual([
      'parity',
    ]);
  });

  it('a nameless combo component naming a deleted item round-trips (same error text)', () => {
    roundTrip({
      categories: [cat()],
      items: [
        item('c', {
          isCombo: true,
          comboComponents: [{ menuItemId: 'gone', quantity: 1 }],
        }),
      ],
    });
  });

  it('a real category that looks like a placeholder is blocked; one with a kitchen flag round-trips', () => {
    expect(
      blockedBy({
        categories: [{ id: 'c-1', name: '', isActive: false }],
        items: [item('a')],
      }),
    ).toEqual(expect.arrayContaining(['placeholder-lookalike']));
    roundTrip({
      categories: [
        { id: 'c-1', name: '', isActive: false, requiresKitchen: false },
      ],
      items: [item('a')],
    });
  });

  it('customTaxRate that tax reads differently ("" or a numeric string)', () => {
    expect(
      blockedBy({
        categories: [cat()],
        items: [item('a', { customTaxRate: '' })],
      }),
    ).toEqual(['parity']);
    expect(
      blockedBy({
        categories: [cat()],
        items: [item('a', { customTaxRate: '18' })],
      }),
    ).toEqual(['parity']);
  });

  it('an item without a price is a wire difference, not a silent 0', () => {
    const blob = {
      categories: [cat()],
      items: [
        { id: 'a', name: 'A', categoryId: 'c-1', createdAt: t, updatedAt: t },
      ],
    };
    const p = planBusiness(blob, ctx());
    expect(p.parity.menuDiffs.map((d) => d.path)).toContain('items[a].price');
    expect(p.blockedBy).toEqual(['parity']);
  });

  it('G2 blocks', () => {
    expect(
      blockedBy({
        categories: [cat()],
        items: [
          item('a', {
            modifiers: {
              sizes: [{ id: 'dup', name: 'S', price: 0, sortOrder: 1 }],
            },
          }),
        ],
        modifierGroups: [
          {
            ...group('g'),
            options: [{ id: 'dup', name: 'X', price: 0, sortOrder: 1 }],
          },
        ],
      }),
    ).toEqual(expect.arrayContaining(['G2']));
  });
});

describe('legacy object removals (dev DB, one business)', () => {
  // An older editor stored each removal as an option object; every reader
  // (DTOs, web editor, client-core, the domain reducer) takes string[].
  const legacy = () => ({
    categories: [{ id: 'c1', name: 'Mains', sortOrder: 1, isActive: true }],
    items: [
      {
        id: 'i1',
        name: 'Vada Pav',
        price: 30,
        categoryId: 'c1',
        sortOrder: 1,
        modifiers: {
          removals: [
            {
              id: 'r1',
              name: 'No Onion',
              price: 0,
              isDefault: true,
              sortOrder: 0,
            },
            { id: 'r2', name: 'No Chutney', price: 0, sortOrder: 1 },
          ],
        },
      },
      {
        id: 'i2',
        name: 'Misal',
        price: 80,
        categoryId: 'c1',
        sortOrder: 2,
        modifiers: {
          sizes: [{ id: 'o1', name: 'Large', price: 20, sortOrder: 1 }],
          removals: [
            'No Farsan',
            { id: 'r3', name: 'No Lemon', price: 0, sortOrder: 1 },
          ],
        },
      },
    ],
    modifierGroups: [],
  });

  it('become their names, in order: no leftover, no gate', () => {
    const ex = explodeMenu(legacy(), ctx());
    expect(ex.leftovers).toEqual([]);
    expect(ex.gates).toEqual(ZERO_GATES);
    expect(ex.rows.food.map((f) => [f.itemId, f.removals])).toEqual([
      ['i1', ['No Onion', 'No Chutney']],
      ['i2', ['No Farsan', 'No Lemon']],
    ]);
    const menu = assembleMenu(ex.rows) as any;
    expect(menu.items[0].modifiers).toEqual({
      removals: ['No Onion', 'No Chutney'],
    });
    expect(menu.items[1].modifiers.removals).toEqual(['No Farsan', 'No Lemon']);
  });

  it('parity passes: the JSON side reads object removals as their names', () => {
    const plan = planBusiness(legacy(), ctx());
    expect(plan.blockedBy).toEqual([]);
    expect(plan.parity.menuDiffs).toEqual([]);
    expect(plan.parity.pricing.mismatches).toEqual([]);
    expect(plan.parity.priceBookDiffs).toEqual([]);
    expect(canonicalMenu(menuResponseOf(legacy(), HEAD))).toEqual(
      canonicalMenu(assembleMenu(plan.ex.rows)),
    );
  });

  it('an entry without a string name is still G7', () => {
    const bad = legacy();
    (bad.items[0].modifiers.removals as unknown[]).push({ id: 'x', price: 0 });
    const ex = explodeMenu(bad, ctx());
    expect(ex.gates.g7Unrepresentable).toBe(1);
    expect(
      ex.rows.food.find((f) => f.itemId === 'i1')?.removals,
    ).toBeUndefined();
  });
});

describe('row versions on the wire (CAT-3)', () => {
  it('explode ignores a version key; assemble emits the row version', () => {
    const blob = {
      categories: [
        { id: 'c1', name: 'Mains', sortOrder: 1, isActive: true, version: 4 },
      ],
      items: [
        {
          id: 'i1',
          name: 'Tea',
          price: 20,
          categoryId: 'c1',
          sortOrder: 1,
          version: 9,
        },
      ],
      modifierGroups: [],
    };
    const ex = explodeMenu(blob, ctx());
    expect(ex.leftovers).toEqual([]);
    expect(assembleMenu(ex.rows).items[0]).not.toHaveProperty('version');
    ex.rows.items[0].version = 9;
    expect(assembleMenu(ex.rows).items[0].version).toBe(9);
    // The parity normaliser drops it (a token, not menu content).
    expect(menuDiff(menuResponseOf(blob, HEAD), assembleMenu(ex.rows))).toEqual(
      [],
    );
  });
});
