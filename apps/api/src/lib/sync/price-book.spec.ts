import { CATALOG_DELTA_MAX_ITEMS } from '@ocopus/domain';
import { priceBookOf, recordMenuRevision } from './price-book';

describe('priceBookOf (OFF-02a price book)', () => {
  const menu = {
    categories: [
      {
        id: 'c-1',
        name: 'Mains',
        image: 'x.jpg',
        isActive: true,
        requiresKitchen: true,
      },
    ],
    items: [
      {
        id: 'i-1',
        name: 'Paneer Tikka',
        price: 240,
        categoryId: 'c-1',
        isAvailable: true,
        description: 'smoky',
        image: 'https://cdn/x.jpg',
        foodCost: 61.5,
        ingredients: [{ inventoryItemId: 'inv-1', costPerUnit: 300 }],
        eligibleStaffIds: ['bu-1'],
        commissionValue: 10,
        taxCode: '996331',
        customTaxRate: 5,
        modifiers: {
          sizes: [
            {
              id: 's-1',
              name: 'Full',
              price: 80,
              isAvailable: false,
              sortOrder: 1,
            },
          ],
          preparation: ['less spicy'],
        },
        modifierGroupIds: ['g-1'],
      },
    ],
    modifierGroups: [
      {
        id: 'g-1',
        name: 'Dips',
        required: false,
        multiSelect: true,
        maxSelections: 2,
        options: [{ id: 'o-1', name: 'Mint', price: 20, sortOrder: 1 }],
        createdAt: '2026-01-01',
      },
    ],
    groups: [{ id: 'grp', itemIds: ['i-1'] }],
    posLayout: { tabs: [] },
  };

  it('keeps exactly what pricing reads', () => {
    expect(priceBookOf(menu)).toEqual({
      v: 1,
      items: [
        {
          id: 'i-1',
          name: 'Paneer Tikka',
          price: 240,
          categoryId: 'c-1',
          isAvailable: true,
          taxCode: '996331',
          customTaxRate: 5,
          modifiers: {
            sizes: [{ id: 's-1', name: 'Full', price: 80, isAvailable: false }],
          },
          modifierGroupIds: ['g-1'],
        },
      ],
      modifierGroups: [
        {
          id: 'g-1',
          name: 'Dips',
          required: false,
          multiSelect: true,
          maxSelections: 2,
          options: [{ id: 'o-1', name: 'Mint', price: 20 }],
        },
      ],
      categories: [{ id: 'c-1', isActive: true, requiresKitchen: true }],
    });
  });

  it('never stores costs, recipes, staff lists, images or descriptions', () => {
    const json = JSON.stringify(priceBookOf(menu));
    for (const leak of [
      'foodCost',
      '61.5',
      'inv-1',
      'bu-1',
      'cdn',
      'smoky',
      'commission',
      'x.jpg',
    ]) {
      expect(json).not.toContain(leak);
    }
  });

  it('reads numeric strings the way order pricing does (raw franchise templates)', () => {
    const book = priceBookOf({
      items: [
        {
          id: 'i-1',
          name: 'Dosa',
          price: '120',
          customTaxRate: '5',
          modifiers: { addOns: [{ id: 'a', name: 'Ghee', price: '15.5' }] },
        },
        { id: 'i-2', name: 'Bad', price: 'abc' },
      ],
      modifierGroups: [
        { id: 'g', name: 'G', options: [{ id: 'o', name: 'O', price: '10' }] },
      ],
    });
    expect(book.items[0]).toMatchObject({
      price: 120,
      customTaxRate: 5,
      modifiers: { addOns: [{ id: 'a', name: 'Ghee', price: 15.5 }] },
    });
    expect(book.modifierGroups[0].options[0].price).toBe(10);
    // Not a number to pricing either: never silently a real price.
    expect(book.items[1].price).toBe(0);
  });

  it('tolerates an empty or malformed blob', () => {
    expect(priceBookOf(null)).toEqual({
      v: 1,
      items: [],
      modifierGroups: [],
      categories: [],
    });
    expect(priceBookOf({ items: 'nope', modifierGroups: [null, 3] })).toEqual({
      v: 1,
      items: [],
      modifierGroups: [],
      categories: [],
    });
  });

  it('writes one idempotent row for the revision', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    await recordMenuRevision(tx as never, 'biz-1', 7, menu);
    const [strings, ...values] = tx.$executeRaw.mock.calls[0] as [
      string[],
      ...unknown[],
    ];
    expect(strings.join('?')).toMatch(
      /INSERT INTO "menu_revisions"[\s\S]*ON CONFLICT/,
    );
    expect(values.slice(0, 2)).toEqual(['biz-1', 7]);
    // OFF-04: stamped in UTC, never the session's local time (the column has
    // no time zone and Prisma reads it as UTC).
    expect(strings.join('?')).toContain(`(now() AT TIME ZONE 'UTC')`);
    // RX-17: no item list given = not recorded (NULL).
    expect(values[3]).toBeNull();
  });

  it('RX-17: records the changed item ids, sorted and unique; too many = not recorded', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };
    await recordMenuRevision(tx as never, 'biz-1', 8, menu, ['b', 'a', 'b']);
    const values = (tx.$executeRaw.mock.calls[0] as unknown[]).slice(1);
    expect(values[3]).toBe(JSON.stringify({ items: ['a', 'b'] }));
    // An empty list is a recorded "no item changed".
    await recordMenuRevision(tx as never, 'biz-1', 9, menu, []);
    expect((tx.$executeRaw.mock.calls[1] as unknown[]).slice(1)[3]).toBe(
      JSON.stringify({ items: [] }),
    );
    const many = Array.from({ length: CATALOG_DELTA_MAX_ITEMS + 1 }, (_, i) =>
      String(i),
    );
    await recordMenuRevision(tx as never, 'biz-1', 10, menu, many);
    expect((tx.$executeRaw.mock.calls[2] as unknown[]).slice(1)[3]).toBeNull();
  });
});
