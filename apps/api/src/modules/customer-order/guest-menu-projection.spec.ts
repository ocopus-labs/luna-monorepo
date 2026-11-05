import { assembleMenu, explodeMenu, menuResponseOf } from 'src/modules/catalog';
import { guestCartOutcome, guestCorpusParity } from './guest-catalog-parity';
import { publicMenuCategories, qrMenuCategories } from './public-menu';

/**
 * CAT-5: the guest projection (online, browse, dish page, QR table) shows a
 * diner what they may see and nothing else, built the same from the catalog
 * rows and from the JSON compat copy.
 */

/**
 * A menu carrying every internal field a catalog item, group or option can.
 * Items carry creation times in array order, as every copy the CAT-3 writer
 * wrote does (the rows order items by creation; pos_test has no drift).
 */
const RICH = {
  categories: [
    {
      id: 'c-1',
      name: 'Mains',
      sortOrder: 1,
      isActive: true,
      requiresKitchen: true,
      translations: { hi: { name: 'मुख्य' } },
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    { id: 'c-off', name: 'Hidden', sortOrder: 2, isActive: false },
  ],
  items: [
    {
      id: 'i-1',
      categoryId: 'c-1',
      name: 'Paneer tikka',
      description: 'Smoky',
      translations: { hi: { name: 'पनीर टिक्का', description: 'धुएँदार' } },
      price: '249.50',
      image: 'https://res.cloudinary.com/x/image/upload/p.jpg',
      isVegetarian: true,
      foodCost: 92.25,
      preparationTime: 15,
      taxCode: '996331',
      taxCategory: 'food',
      customTaxRate: 5,
      barcode: '890100000001',
      barcodeFormat: 'EAN13',
      sku: 'PT-1',
      mrp: 300,
      styleCode: 'ST-9',
      requiresKitchen: true,
      modifierGroupIds: ['g-1'],
      modifiers: {
        sizes: [
          { id: 's-h', name: 'Half', price: 0, isDefault: true, sortOrder: 1 },
          { id: 's-f', name: 'Full', price: '80', sortOrder: 2 },
        ],
        addOns: [
          { id: 'a-1', name: 'Extra cheese', price: 30, isAvailable: false },
        ],
        preparation: ['Less oil'],
        removals: ['Onion', { id: 'r-1', name: 'Garlic', price: 0 }],
      },
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
    },
    {
      id: 'i-svc',
      categoryId: 'c-1',
      name: 'Head massage',
      price: 500,
      durationMinutes: 30,
      bufferBeforeMinutes: 5,
      commissionType: 'percentage',
      commissionValue: 10,
      eligibleStaffIds: ['bu-1'],
      requiresResource: true,
      eligibleResourceIds: ['r-1'],
      createdAt: '2026-01-02T00:01:00.000Z',
    },
    {
      id: 'i-combo',
      categoryId: 'c-1',
      name: 'Combo',
      price: 399,
      isCombo: true,
      comboComponents: [{ menuItemId: 'i-1', quantity: 1 }],
      isAvailable: false,
      createdAt: '2026-01-02T00:02:00.000Z',
    },
    {
      id: 'i-off',
      categoryId: 'c-off',
      name: 'Off menu',
      price: 10,
      createdAt: '2026-01-02T00:03:00.000Z',
    },
  ],
  modifierGroups: [
    {
      id: 'g-1',
      name: 'Dips',
      required: true,
      minSelections: 1,
      maxSelections: 2,
      multiSelect: true,
      translations: { mr: { name: 'डिप' } },
      options: [
        { id: 'go-1', name: 'Mint', price: 0, sortOrder: 1 },
        { id: 'go-2', name: 'Tamarind', price: 10, sortOrder: 2 },
      ],
      sortOrder: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  groups: [{ id: 'q-1', name: 'Specials', itemIds: ['i-1'] }],
  posLayout: {
    tabs: [{ id: 't-1', type: 'category', referenceId: 'c-1', sortOrder: 0 }],
  },
};

const FORBIDDEN = [
  'foodCost',
  'cost',
  'costPrice',
  'recipe',
  'recipes',
  'ingredients',
  'preparationTime',
  'taxCode',
  'taxCategory',
  'customTaxRate',
  'barcode',
  'barcodeFormat',
  'sku',
  'mrp',
  'styleCode',
  'commissionType',
  'commissionValue',
  'eligibleStaffIds',
  'eligibleResourceIds',
  'requiresResource',
  'durationMinutes',
  'bufferBeforeMinutes',
  'bufferAfterMinutes',
  'comboComponents',
  'requiresKitchen',
  'modifierGroupIds',
  'version',
  'createdAt',
  'updatedAt',
  'sortOrder',
  'catalogId',
];

/** Every key anywhere in `v`. */
function keysDeep(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) keysDeep(x, out);
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysDeep(x, out);
    }
  }
  return out;
}

const fromCopy = () => menuResponseOf(RICH, { revision: 4, menuVersion: 1 });
const fromRows = () => {
  const ex = explodeMenu(RICH, {
    businessId: 'b',
    catalogId: 'cat',
    head: { revision: 4, menuVersion: 1 },
    now: '2026-01-05T00:00:00.000Z',
  });
  // As the CAT-4 reader returns them: with row versions.
  const rows = structuredClone(ex.rows);
  for (const k of ['categories', 'items', 'optionGroups', 'options'] as const) {
    for (const r of rows[k] as Array<{ version?: number }>) r.version = 7;
  }
  return assembleMenu(rows);
};
const wire = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;

describe('guest menu projection (CAT-5)', () => {
  for (const [name, menu] of [
    ['compat copy', fromCopy],
    ['catalog rows', fromRows],
  ] as const) {
    it(`never exposes cost, recipes, codes, staff or internal fields (${name})`, () => {
      const outputs = [
        publicMenuCategories(menu()),
        publicMenuCategories(menu(), { onlyItemId: 'i-1' }),
        qrMenuCategories(menu()),
      ];
      for (const out of outputs) {
        const keys = keysDeep(wire(out));
        for (const k of FORBIDDEN) expect(keys).not.toContain(k);
      }
    });
  }

  it('rows and compat copy project to the same online, dish and QR menus', () => {
    expect(wire(publicMenuCategories(fromRows()))).toEqual(
      wire(publicMenuCategories(fromCopy())),
    );
    expect(wire(qrMenuCategories(fromRows()))).toEqual(
      wire(qrMenuCategories(fromCopy())),
    );
    for (const id of ['i-1', 'i-svc', 'i-combo', 'i-off']) {
      expect(
        wire(publicMenuCategories(fromRows(), { onlyItemId: id })),
      ).toEqual(wire(publicMenuCategories(fromCopy(), { onlyItemId: id })));
    }
  });

  it('shows what a diner needs: names, prices as numbers, lists, groups, availability', () => {
    const [cat] = publicMenuCategories(fromRows());
    expect(cat).toMatchObject({
      id: 'c-1',
      name: 'Mains',
      translations: { hi: { name: 'मुख्य' } },
    });
    // Inactive categories are gone; sold-out dishes stay, last.
    expect(cat.items.map((i) => i.id)).toEqual(['i-1', 'i-svc', 'i-combo']);
    const dish = cat.items[0];
    expect(dish).toMatchObject({
      name: 'Paneer tikka',
      price: 249.5,
      isVeg: true,
      isAvailable: true,
      tags: [],
      avgRating: null,
      reviewCount: 0,
    });
    expect(dish.modifiers).toEqual({
      sizes: [
        {
          id: 's-h',
          name: 'Half',
          price: 0,
          isDefault: true,
          isAvailable: true,
        },
        {
          id: 's-f',
          name: 'Full',
          price: 80,
          isDefault: false,
          isAvailable: true,
        },
      ],
      addOns: [
        {
          id: 'a-1',
          name: 'Extra cheese',
          price: 30,
          isDefault: false,
          isAvailable: false,
        },
      ],
      preparation: ['Less oil'],
      // A legacy removal stored as an option object counts by its name.
      removals: ['Onion', 'Garlic'],
    });
    expect(dish.modifierGroups).toEqual([
      {
        id: 'g-1',
        name: 'Dips',
        translations: { mr: { name: 'डिप' } },
        required: true,
        multiSelect: true,
        minSelections: 1,
        maxSelections: 2,
        options: [
          {
            id: 'go-1',
            name: 'Mint',
            price: 0,
            isDefault: false,
            isAvailable: true,
          },
          {
            id: 'go-2',
            name: 'Tamarind',
            price: 10,
            isDefault: false,
            isAvailable: true,
          },
        ],
      },
    ]);
    expect(qrMenuCategories(fromRows())[0].items[0]).toMatchObject({
      id: 'i-1',
      categoryId: 'c-1',
    });
  });

  it('guest carts price the same over the rows as over the compat copy', () => {
    const carts = [
      [{ menuItemId: 'i-1', quantity: 2, basePrice: 249.5 }],
      [
        {
          menuItemId: 'i-1',
          quantity: 1,
          basePrice: 249.5,
          modifiers: {
            size: { id: 's-f', name: 'Full', price: 80 },
            addOns: [{ id: 'go-2', name: 'Tamarind', price: 10 }],
          },
        },
      ],
      [{ menuItemId: 'i-combo', quantity: 1, basePrice: 399 }],
      [{ menuItemId: 'i-gone', quantity: 1, basePrice: 1 }],
      [{ menuItemId: 'i-1', quantity: 1, basePrice: 1 }],
    ];
    for (const lines of carts) {
      expect(guestCartOutcome(fromRows() as never, lines)).toBe(
        guestCartOutcome(fromCopy() as never, lines),
      );
    }
  });

  it('the FND-0a corpus prices the same through the guest resolver', () => {
    const corpus = jest.requireActual<{
      pricingParity: Parameters<typeof guestCorpusParity>[0];
    }>(
      '../../../../../packages/domain/test/fixtures/hub-runtime-parity.json',
    ).pricingParity;
    const r = guestCorpusParity(corpus);
    expect(r.details).toEqual([]);
    expect(r.mismatches).toBe(0);
    expect(r.checks).toBeGreaterThan(corpus.cases.length);
  });

  it('leaves out an item that needs a price (RX-71), but keeps a sold-out one', () => {
    const base = fromCopy();
    const [first] = base.items as unknown as Record<string, unknown>[];
    const waiting = {
      ...first,
      id: 'i-waiting',
      name: 'Atta 5 kg',
      price: 0,
      isAvailable: false,
    };
    const soldOut = {
      ...first,
      id: 'i-sold-out',
      name: 'Ghee 1 L',
      price: 650,
      isAvailable: false,
    };
    const m = {
      ...base,
      items: [...base.items, waiting, soldOut],
    } as typeof base;
    const ids = (cats: { items: { id: string }[] }[]) =>
      cats.flatMap((c) => c.items.map((i) => i.id));
    for (const out of [
      ids(publicMenuCategories(m)),
      ids(qrMenuCategories(m)),
    ]) {
      expect(out).not.toContain('i-waiting');
      expect(out).toContain('i-sold-out');
    }
  });
});
