// The lib/common barrel transitively loads guards and the ESM-only better-auth
// dep; stub the pieces MenuService imports so the unit loads in isolation.
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('src/lib/common/upload/cloudinary.service', () => ({
  CloudinaryService: class CloudinaryService {},
}));
jest.mock('../inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
// uuid ships as ESM; stub it so ts-jest doesn't choke on the import.
let uuidCounter = 0;
jest.mock('uuid', () => ({ v4: () => `uuid-${++uuidCounter}` }));

import { MenuService } from './menu.service';
import type { MenuData } from './interfaces';
import type { SavePOSLayoutDto } from './dto';

/**
 * CAT-01 regression: every category / item / modifier write used to overwrite
 * the menu JSON blob with only { categories, items, modifierGroups }, wiping
 * the menu `groups` and the POS layout. saveMenuData now merges the partial
 * update over the freshly-read stored blob inside one transaction.
 */

const GROUPS = [
  {
    id: 'grp-1',
    name: 'Lunch specials',
    itemIds: ['item-1'],
    sortOrder: 0,
    isActive: true,
  },
];
const POS_LAYOUT = {
  tabs: [{ id: 'tab-1', type: 'group', referenceId: 'grp-1', label: 'Lunch' }],
};

const baseBlob = (): MenuData =>
  ({
    categories: [
      {
        id: 'cat-1',
        name: 'Mains',
        sortOrder: 1,
        isActive: true,
        requiresKitchen: true,
      },
    ],
    items: [
      {
        id: 'item-1',
        categoryId: 'cat-1',
        name: 'Burger',
        price: 10,
        isAvailable: true,
      },
    ],
    modifierGroups: [],
    groups: GROUPS,
    posLayout: POS_LAYOUT,
  }) as unknown as MenuData;

/**
 * Hand-built prisma mock with a single stored menu row. `findFirst` (the
 * caller's pre-read) can be made to return a stale snapshot, while the
 * transaction client always reads the "committed" row — mirroring the real
 * read-inside-transaction behaviour.
 */
const makeService = (opts: { staleSnapshot?: MenuData } = {}) => {
  const db: {
    row: {
      id: string;
      restaurantId: string;
      categories: MenuData;
      revision: number;
    };
  } = {
    row: {
      id: 'menu-1',
      restaurantId: 'r-1',
      categories: baseBlob(),
      revision: 5,
    },
  };

  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    // OFF-02a: change_log + menu_revisions rows in the same transaction.
    $executeRaw: jest.fn().mockResolvedValue(1),
    menuItem: {
      findUnique: jest.fn().mockImplementation(() => ({
        categories: structuredClone(db.row.categories),
      })),
      update: jest.fn().mockImplementation(
        ({
          data,
        }: {
          data: {
            categories: MenuData;
            revision?: { increment: number };
          };
        }) => {
          db.row = {
            ...db.row,
            categories: structuredClone(data.categories),
            revision: db.row.revision + (data.revision?.increment ?? 0),
          };
          return db.row;
        },
      ),
    },
  };

  const prisma = {
    menuItem: {
      findFirst: jest.fn().mockImplementation(() => ({
        ...db.row,
        menuVersion: 1,
        lastPublished: null,
        categories: structuredClone(opts.staleSnapshot ?? db.row.categories),
      })),
      update: jest.fn(),
    },
    inventoryItem: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest
      .fn()
      .mockImplementation((cb: (client: typeof tx) => unknown) => cb(tx)),
  };
  const auditLogService = { create: jest.fn().mockResolvedValue(undefined) };
  const eventEmitter = { emit: jest.fn() };

  const service = new MenuService(
    prisma as any,
    {} as any,
    {} as any,
    auditLogService as any,
    eventEmitter as any,
  );
  return { service, prisma, tx, db, eventEmitter };
};

describe('MenuService.saveMenuData change feed + price book (OFF-02a)', () => {
  it('writes the feed row and the price book row of the new revision inside the transaction', async () => {
    const { service, tx, prisma } = makeService();

    await service.toggleItemAvailability('r-1', 'item-1', 'u-1');

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const calls = tx.$executeRaw.mock.calls as unknown[][];
    const sql = calls.map((c) => (c[0] as string[]).join('?'));
    const feed = calls[sql.findIndex((q) => q.includes('"change_log"'))];
    const book = calls[sql.findIndex((q) => q.includes('"menu_revisions"'))];
    // restaurant, entity, entity id, op, version = the bumped revision (5 → 6).
    expect(feed.slice(1)).toEqual(['r-1', 'menu', 'menu-1', 'upsert', 6n]);
    expect(book.slice(1, 3)).toEqual(['r-1', 6]);
    const pricing = JSON.parse(book[3] as string);
    expect(pricing.v).toBe(1);
    expect(pricing.items[0]).toMatchObject({
      id: 'item-1',
      isAvailable: false,
    });
  });
});

describe('MenuService.saveMenuData merge (CAT-01)', () => {
  it('toggling item availability preserves groups and posLayout', async () => {
    const { service, db, tx, prisma } = makeService();

    const item = await service.toggleItemAvailability('r-1', 'item-1', 'u-1');

    expect(item.isAvailable).toBe(false);
    expect(db.row.categories.items[0].isAvailable).toBe(false);
    expect(db.row.categories.groups).toEqual(GROUPS);
    expect(db.row.categories.posLayout).toEqual(POS_LAYOUT);
    // The merge reads under a row lock inside the transaction.
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE'),
      'menu-1',
    );
    // The blob is never written outside the transaction.
    expect(prisma.menuItem.update).not.toHaveBeenCalled();
  });

  it('creating a category preserves groups and posLayout', async () => {
    const { service, db } = makeService();

    await service.createCategory('r-1', { name: 'Drinks' }, 'u-1');

    expect(db.row.categories.categories).toHaveLength(2);
    expect(db.row.categories.groups).toEqual(GROUPS);
    expect(db.row.categories.posLayout).toEqual(POS_LAYOUT);
  });

  it('creating a modifier group preserves groups and posLayout', async () => {
    const { service, db } = makeService();

    await service.createModifierGroup(
      'r-1',
      {
        name: 'Size',
        options: [{ name: 'Large', price: 2 }],
      },
      'u-1',
    );

    expect(db.row.categories.modifierGroups).toHaveLength(1);
    expect(db.row.categories.groups).toEqual(GROUPS);
    expect(db.row.categories.posLayout).toEqual(POS_LAYOUT);
  });

  it('merges over the fresh stored blob, not the caller snapshot', async () => {
    // The caller's pre-read predates a concurrent createGroup / layout save:
    // it has no groups or posLayout. Those must survive the item write.
    const stale = { ...baseBlob(), groups: undefined, posLayout: undefined };
    const { service, db } = makeService({ staleSnapshot: stale });

    await service.toggleItemAvailability('r-1', 'item-1', 'u-1');

    expect(db.row.categories.items[0].isAvailable).toBe(false);
    expect(db.row.categories.groups).toEqual(GROUPS);
    expect(db.row.categories.posLayout).toEqual(POS_LAYOUT);
  });

  it('saving the POS layout only writes posLayout and keeps every other section', async () => {
    const { service, db } = makeService();
    const tabs = [{ id: 'tab-2', type: 'category', referenceId: 'cat-1' }];

    await service.savePOSLayout('r-1', { tabs } as SavePOSLayoutDto, 'u-1');

    expect(db.row.categories.posLayout).toEqual({ tabs });
    expect(db.row.categories.groups).toEqual(GROUPS);
    expect(db.row.categories.items).toEqual(baseBlob().items);
    expect(db.row.categories.categories).toEqual(baseBlob().categories);
  });

  it('deleting a group removes it from groups and the POS layout, keeping items', async () => {
    const { service, db } = makeService();

    await service.deleteGroup('r-1', 'grp-1', 'u-1');

    expect(db.row.categories.groups).toEqual([]);
    expect(db.row.categories.posLayout).toEqual({ tabs: [] });
    expect(db.row.categories.items).toEqual(baseBlob().items);
  });
});

describe('MenuService: stable modifier option ids (BE-04)', () => {
  it('updating a modifier group keeps existing option ids and mints only new ones', async () => {
    const { service, db } = makeService();
    const group = await service.createModifierGroup(
      'r-1',
      {
        name: 'Extras',
        options: [
          { name: 'Cheese', price: 10 },
          { name: 'Bacon', price: 20 },
        ],
      },
      'u-1',
    );
    const [cheese, bacon] = group.options;

    // A client that re-sends options without ids (or with fresh ids), with a
    // price change, a reorder and one new option.
    const updated = await service.updateModifierGroup(
      'r-1',
      group.id,
      {
        options: [
          { id: 'client-fresh-id', name: 'bacon', price: 25 },
          { name: 'Cheese', price: 10 },
          { name: 'Jalapeno', price: 5 },
        ],
      },
      'u-1',
    );

    expect(updated.options.map((o) => [o.name, o.id, o.price])).toEqual([
      ['bacon', bacon.id, 25],
      ['Cheese', cheese.id, 10],
      ['Jalapeno', expect.any(String), 5],
    ]);
    expect([cheese.id, bacon.id]).not.toContain(updated.options[2].id);
    expect(db.row.categories.modifierGroups[0].options).toEqual(
      updated.options,
    );
  });

  it('updating an item keeps its size and add-on ids when the client regenerates them', async () => {
    const { service } = makeService();
    const created = await service.updateItem(
      'r-1',
      'item-1',
      {
        modifiers: {
          sizes: [{ id: 'sz-lg', name: 'Large', price: 20, sortOrder: 1 }],
          addOns: [{ name: 'Cheese', price: 10, sortOrder: 1 }],
        },
      },
      'u-1',
    );
    const cheeseId = created.modifiers!.addOns![0].id;
    expect(created.modifiers!.sizes![0].id).toBe('sz-lg');
    expect(cheeseId).toEqual(expect.any(String));

    // The old POS sent crypto.randomUUID() for every option on every save.
    const edited = await service.updateItem(
      'r-1',
      'item-1',
      {
        modifiers: {
          sizes: [{ id: 'random-1', name: 'Large', price: 25, sortOrder: 1 }],
          addOns: [{ id: 'random-2', name: 'Cheese', price: 10, sortOrder: 1 }],
        },
      },
      'u-1',
    );
    expect(edited.modifiers!.sizes![0]).toMatchObject({
      id: 'sz-lg',
      price: 25,
    });
    expect(edited.modifiers!.addOns![0].id).toBe(cheeseId);
  });
});

describe('MenuService: catalog revision + catalog:changed (BE-READ-02)', () => {
  const changed = (emit: jest.Mock) =>
    emit.mock.calls.filter((c: unknown[]) => c[0] === 'catalog.changed');

  it('bumps the revision inside the write transaction', async () => {
    const { service, tx, db } = makeService();
    await service.toggleItemAvailability('r-1', 'item-1', 'u-1');
    expect(tx.menuItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ revision: { increment: 1 } }),
      }),
    );
    expect(db.row.revision).toBe(6);
  });

  it('signals after commit with the new revision and the scopes written', async () => {
    const { service, eventEmitter } = makeService();
    await service.updateItem('r-1', 'item-1', { price: 12 } as never, 'u-1');
    await service.createCategory('r-1', { name: 'Drinks' }, 'u-1');
    await service.createModifierGroup(
      'r-1',
      { name: 'Size', options: [{ name: 'Large', price: 2 }] },
      'u-1',
    );
    await service.deleteGroup('r-1', 'grp-1', 'u-1');
    const events = changed(eventEmitter.emit).map((c: unknown[]) => c[1]);
    expect(events).toEqual([
      expect.objectContaining({
        businessId: 'r-1',
        revision: 6,
        scopes: ['items'],
      }),
      expect.objectContaining({ revision: 7, scopes: ['categories'] }),
      expect.objectContaining({ revision: 8, scopes: ['modifiers'] }),
      expect.objectContaining({ revision: 9, scopes: ['layout'] }),
    ]);
  });

  it('a write that fails inside the transaction signals nothing', async () => {
    const { service, tx, eventEmitter } = makeService();
    tx.menuItem.findUnique.mockImplementationOnce(() => null);
    await expect(
      service.toggleItemAvailability('r-1', 'item-1', 'u-1'),
    ).rejects.toThrow('Menu not found');
    expect(changed(eventEmitter.emit)).toHaveLength(0);
  });

  it('getMenu reports the revision', async () => {
    const { service } = makeService();
    await expect(service.getMenu('r-1')).resolves.toMatchObject({
      revision: 5,
    });
  });

  it('favorites are not catalog writes: no revision, no signal', async () => {
    const { service, eventEmitter, tx } = makeService();
    const prisma = (service as unknown as { prisma: Record<string, unknown> })
      .prisma;
    prisma.staffFavorite = {
      upsert: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    };
    await service.removeFavorite('r-1', 'u-1', 'item-1').catch(() => undefined);
    expect(tx.menuItem.update).not.toHaveBeenCalled();
    expect(changed(eventEmitter.emit)).toHaveLength(0);
  });
});

describe('MenuService: the multilingual menu (i18n PR 4)', () => {
  it('stores an item name and description in hi/mr, normalised, without touching the price', async () => {
    const { service, db } = makeService();
    const item = await service.updateItem(
      'r-1',
      'item-1',
      {
        translations: {
          hi: { name: ' बर्गर‮ ', description: 'रसीला' },
          mr: { name: '' } as never,
        },
      },
      'u-1',
    );
    expect(item.translations).toEqual({
      hi: { name: 'बर्गर', description: 'रसीला' },
    });
    expect(item.price).toBe(10);
    expect(db.row.categories.items[0].translations).toEqual(item.translations);
    // A diff without translations keeps them; null removes them.
    const kept = await service.updateItem('r-1', 'item-1', { price: 12 }, 'u-1');
    expect(kept.translations).toEqual(item.translations);
    const cleared = await service.updateItem(
      'r-1',
      'item-1',
      { translations: null },
      'u-1',
    );
    expect(cleared).not.toHaveProperty('translations');
    expect(db.row.revision).toBeGreaterThan(5);
  });

  it('keeps option names in other languages on item options and library groups', async () => {
    const { service } = makeService();
    const item = await service.updateItem(
      'r-1',
      'item-1',
      {
        modifiers: {
          sizes: [
            {
              name: 'Large',
              price: 20,
              sortOrder: 1,
              translations: { mr: { name: 'मोठा' }, hi: { name: '  ' } },
            },
          ],
        },
      },
      'u-1',
    );
    expect(item.modifiers!.sizes![0]).toMatchObject({
      name: 'Large',
      price: 20,
      translations: { mr: { name: 'मोठा' } },
    });

    const group = await service.createModifierGroup(
      'r-1',
      {
        name: 'Extras',
        translations: { hi: { name: 'एक्स्ट्रा' } },
        options: [
          { name: 'Cheese', price: 10, translations: { hi: { name: 'चीज़' } } },
          { name: 'Onion', price: 0 },
        ],
      },
      'u-1',
    );
    expect(group.translations).toEqual({ hi: { name: 'एक्स्ट्रा' } });
    expect(group.options[0]).toMatchObject({
      price: 10,
      translations: { hi: { name: 'चीज़' } },
    });
    expect(group.options[1]).not.toHaveProperty('translations');
  });

  it('stores category translations and clears them with null', async () => {
    const { service } = makeService();
    const cat = await service.updateCategory(
      'r-1',
      'cat-1',
      { translations: { mr: { name: 'मुख्य', description: 'जेवण' } } },
      'u-1',
    );
    expect(cat.translations).toEqual({
      mr: { name: 'मुख्य', description: 'जेवण' },
    });
    const cleared = await service.updateCategory(
      'r-1',
      'cat-1',
      { translations: null },
      'u-1',
    );
    expect(cleared).not.toHaveProperty('translations');
  });
});
