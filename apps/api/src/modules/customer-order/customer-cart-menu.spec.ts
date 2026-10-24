import { Prisma } from '@prisma/client';
import {
  assembleMenu,
  explodeMenu,
  isCatalogScoped,
} from 'src/modules/catalog';
import { lineTaxInfo } from '@ocopus/domain';
import { loadCustomerMenu, resolveCartItems } from './customer-cart-pricing';

/**
 * CAT-5 money path: guest/QR/online carts are priced from the catalog rows
 * (the cart's pricing menu, one statement), the same menu the staff path
 * prices from; `CATALOG_READS=json` prices from the compat copy as before.
 */

const BIZ = 'biz-1';
const MENU = {
  categories: [
    {
      id: 'c-1',
      name: 'Mains',
      sortOrder: 1,
      isActive: true,
      requiresKitchen: false,
    },
  ],
  items: [
    {
      id: 'i-1',
      categoryId: 'c-1',
      name: 'Tea',
      price: 20,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'i-c',
      categoryId: 'c-1',
      name: 'Tea combo',
      price: 50,
      isCombo: true,
      comboComponents: [{ menuItemId: 'i-1', quantity: 2 }],
      createdAt: '2026-01-01T00:01:00.000Z',
    },
  ],
  modifierGroups: [],
};

function rowsOf(menu: unknown) {
  const ex = explodeMenu(menu, {
    businessId: BIZ,
    catalogId: 'cat-1',
    head: { revision: 5, menuVersion: 1 },
    now: '2026-01-02T00:00:00.000Z',
  });
  const out: Record<string, unknown[]> = {};
  for (const [k, v] of Object.entries(ex.rows))
    if (Array.isArray(v)) out[k] = v;
  return out;
}

const HEAD = { revision: 5, menuVersion: '1', lastPublished: null };

function db(row: Record<string, unknown>) {
  const statements: Prisma.Sql[] = [];
  return {
    statements,
    $queryRaw: jest.fn((sql: Prisma.Sql) => {
      statements.push(sql);
      return Promise.resolve([row]);
    }),
    $executeRaw: jest.fn(),
  };
}

describe('loadCustomerMenu (CAT-5, guest cart pricing)', () => {
  const saved = process.env.CATALOG_READS;
  afterEach(() => {
    if (saved === undefined) delete process.env.CATALOG_READS;
    else process.env.CATALOG_READS = saved;
  });

  it('reads the cart’s items (with combo parts) from the rows in ONE scoped statement', async () => {
    const d = db({
      head: { ...HEAD, stale: false },
      json: null,
      rows: rowsOf(MENU),
      overrides: [],
    });
    const menu = await loadCustomerMenu(d as never, BIZ, ['i-c', 'i-c']);
    expect(d.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = d.statements[0];
    expect(isCatalogScoped(sql, BIZ)).toBe(true);
    expect(sql.sql).not.toMatch(/TRUE AS stale/);
    // Only the cart's ids are asked; the combo walk follows components.
    expect(sql.values).toContainEqual(['i-c']);
    expect(sql.sql).toMatch(/catalog_sel1 AS/);
    const { orderItems } = resolveCartItems(menu, [
      { menuItemId: 'i-c', name: 'x', quantity: 1, basePrice: 50 },
    ]);
    expect(orderItems[0]).toMatchObject({
      basePrice: 50,
      totalPrice: 50,
      name: 'Tea combo',
    });
  });

  it('prices exactly as over the compat copy (server prices, never the client’s)', () => {
    const assembled = assembleMenu(
      explodeMenu(MENU, {
        businessId: BIZ,
        catalogId: 'cat-1',
        head: { revision: 5, menuVersion: 1 },
        now: '2026-01-02T00:00:00.000Z',
      }).rows,
    );
    const lines = [
      { menuItemId: 'i-1', name: 'x', quantity: 3, basePrice: 20 },
    ];
    const strip = (r: ReturnType<typeof resolveCartItems>) =>
      r.orderItems.map((it) => ({ ...it, id: undefined }));
    expect(strip(resolveCartItems(assembled as never, lines))).toEqual(
      strip(resolveCartItems(MENU as never, lines)),
    );
    // A tampered client price is refused either way.
    expect(() =>
      resolveCartItems(assembled as never, [{ ...lines[0], basePrice: 1 }]),
    ).toThrow(/has changed/);
  });

  it('an item missing from the rows is refused (item_not_found), as on the full menu', async () => {
    const d = db({
      head: { ...HEAD, stale: false },
      json: null,
      rows: rowsOf({ ...MENU, items: [] }),
      overrides: [],
    });
    const menu = await loadCustomerMenu(d as never, BIZ, ['i-1']);
    expect(() =>
      resolveCartItems(menu, [
        { menuItemId: 'i-1', name: 'Tea', quantity: 1, basePrice: 20 },
      ]),
    ).toThrow(/no longer available/);
  });

  it('CATALOG_READS=json prices from the compat copy, same one statement', async () => {
    process.env.CATALOG_READS = 'json';
    const d = db({
      head: { ...HEAD, stale: true },
      json: MENU,
      rows: null,
      overrides: null,
    });
    const menu = await loadCustomerMenu(d as never, BIZ, ['i-1']);
    expect(d.$queryRaw).toHaveBeenCalledTimes(1);
    expect(d.statements[0].sql).toMatch(/TRUE AS stale/);
    expect(menu?.items).toBe(MENU.items);
  });

  it('no menu head: every line is refused', async () => {
    const d = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn(),
    };
    const menu = await loadCustomerMenu(d as never, BIZ, ['i-1']);
    expect(() =>
      resolveCartItems(menu, [
        { menuItemId: 'i-1', name: 'Tea', quantity: 1, basePrice: 20 },
      ]),
    ).toThrow();
  });
});

describe('guest carts over the rows (CAT-5): every money rule holds as over the compat copy', () => {
  const RICH = {
    categories: [{ id: 'c-1', name: 'Mains', sortOrder: 1, isActive: true }],
    items: [
      {
        id: 'i-t',
        categoryId: 'c-1',
        name: 'Taxed',
        price: 100,
        taxCode: '996331',
        customTaxRate: 12,
        modifierGroupIds: ['g-1'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'i-off',
        categoryId: 'c-1',
        name: 'Off',
        price: 10,
        isAvailable: false,
        createdAt: '2026-01-01T00:01:00.000Z',
      },
      {
        id: 'i-combo',
        categoryId: 'c-1',
        name: 'Combo with an off part',
        price: 90,
        isCombo: true,
        comboComponents: [{ menuItemId: 'i-off', quantity: 1 }],
        createdAt: '2026-01-01T00:02:00.000Z',
      },
    ],
    modifierGroups: [
      {
        id: 'g-1',
        name: 'Dips',
        multiSelect: true,
        options: [{ id: 'o-1', name: 'Mint', price: 15, sortOrder: 1 }],
      },
    ],
  };
  const rows = () =>
    assembleMenu(
      explodeMenu(RICH, {
        businessId: BIZ,
        catalogId: 'cat-1',
        head: { revision: 1, menuVersion: 1 },
        now: '2026-01-02T00:00:00.000Z',
      }).rows,
    ) as never;
  const reason = (
    menu: never,
    lines: Parameters<typeof resolveCartItems>[1],
  ) => {
    try {
      resolveCartItems(menu, lines);
      return 'ok';
    } catch (e) {
      return (
        e as { getResponse: () => { details: { reason: string } } }
      ).getResponse().details.reason;
    }
  };

  it('tax rate and code per line are the same (regime and flat)', () => {
    const lines = [
      { menuItemId: 'i-t', name: 't', quantity: 1, basePrice: 100 },
    ];
    const tax = (menu: never) => {
      const { orderItems, menuItemMap } = resolveCartItems(menu, lines);
      return [
        { mode: 'regime', regime: 'gst_india', regionCode: '27' },
        { mode: 'flat' },
      ].map((context) =>
        lineTaxInfo(
          context as never,
          menuItemMap.get(orderItems[0].menuItemId),
          {
            regimeDefaultRate: 5,
            flatRate: 5,
          },
        ),
      );
    };
    expect(tax(rows())).toEqual(tax(RICH as never));
    expect(tax(rows())[0]).toMatchObject({ taxCode: '996331' });
  });

  it('a combo with an unavailable part is refused', () => {
    const lines = [
      { menuItemId: 'i-combo', name: 'c', quantity: 1, basePrice: 90 },
    ];
    expect(reason(rows(), lines)).toBe('combo_component_unavailable');
    expect(reason(RICH as never, lines)).toBe('combo_component_unavailable');
  });

  it('an attached group option prices at the menu price; a tampered one is refused', () => {
    const line = (price: number) => [
      {
        menuItemId: 'i-t',
        name: 't',
        quantity: 2,
        basePrice: 100,
        modifiers: { addOns: [{ id: 'o-1', name: 'Mint', price }] },
      },
    ];
    expect(resolveCartItems(rows(), line(15)).orderItems[0].totalPrice).toBe(
      230,
    );
    expect(reason(rows(), line(1))).toBe('option_price_changed');
    expect(reason(RICH as never, line(1))).toBe('option_price_changed');
  });

  it('an unavailable item is refused', () => {
    const lines = [
      { menuItemId: 'i-off', name: 'o', quantity: 1, basePrice: 10 },
    ];
    expect(reason(rows(), lines)).toBe('item_unavailable');
  });
});
