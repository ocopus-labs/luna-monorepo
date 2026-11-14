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
// MenuService takes RecipeService from the inventory barrel, which would load
// the inventory controller (and the real lib/common decorators).
jest.mock('src/modules/inventory', () => ({
  RecipeService: class RecipeService {},
}));
// uuid ships as ESM; stub it so ts-jest doesn't choke on the import.
let uuidCounter = 0;
jest.mock('uuid', () => ({ v4: () => `uuid-${++uuidCounter}` }));

import { MenuService } from './menu.service';
import type { MenuData } from './interfaces';
import type { SavePOSLayoutDto } from './dto';
import { FakeCatalogRepository } from '../../../test/helpers/fake-catalog-repository';
import { FakeCatalogReader } from '../../../test/helpers/fake-catalog-reader';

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
  tabs: [{ id: 'tab-1', type: 'group', referenceId: 'grp-1', sortOrder: 0 }],
};

/** Row versions (CAT-3) are wire tokens, not content: compare without them. */
const noVersions = <T>(v: T): T =>
  JSON.parse(
    JSON.stringify(v, (k, x: unknown) => (k === 'version' ? undefined : x)),
  ) as T;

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
        sortOrder: 0,
      },
    ],
    modifierGroups: [],
    groups: GROUPS,
    posLayout: POS_LAYOUT,
  }) as unknown as MenuData;

/**
 * Prisma mock with a single stored menu row (what `getMenu` reads) and the
 * in-memory catalog repository (CAT-3) every write goes through: it runs the
 * real explode → row diff → assemble pipeline and stores the compat copy and
 * the bumped revision back on the row. `staleSnapshot` makes `getMenu`
 * return an older copy than the one the writer reads.
 */
const makeService = (opts: { staleSnapshot?: MenuData } = {}) => {
  const db: {
    row: {
      id: string;
      businessId: string;
      categories: MenuData;
      revision: number;
    };
  } = {
    row: {
      id: 'menu-1',
      businessId: 'r-1',
      categories: baseBlob(),
      revision: 5,
    },
  };
  const catalog = new FakeCatalogRepository(
    () => ({ blob: db.row.categories, revision: db.row.revision }),
    (next, revision) => {
      db.row = { ...db.row, categories: next, revision };
    },
  );

  const prisma = {
    catalogHead: {
      findFirst: jest.fn().mockImplementation(() => ({
        ...db.row,
        menuVersion: 1,
        lastPublished: null,
        categories: structuredClone(opts.staleSnapshot ?? db.row.categories),
      })),
      update: jest.fn(),
    },
    business: {
      findUnique: jest.fn().mockResolvedValue({ type: 'restaurant' }),
    },
    inventoryItem: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const auditLogService = { create: jest.fn().mockResolvedValue(undefined) };
  const eventEmitter = { emit: jest.fn() };

  const service = new MenuService(
    prisma as any,
    {} as any,
    {} as any,
    auditLogService as any,
    eventEmitter as any,
    catalog as any,
    new FakeCatalogReader(
      () => prisma.catalogHead.findFirst() as Promise<{ categories: unknown }>,
    ) as never,
  );
  return { service, prisma, db, eventEmitter, catalog };
};

describe('MenuService.saveMenuData merge (CAT-01)', () => {
  it('toggling item availability preserves groups and posLayout', async () => {
    const { service, db, prisma } = makeService();

    const item = await service.toggleItemAvailability('r-1', 'item-1', 'u-1');

    expect(item.isAvailable).toBe(false);
    expect(db.row.categories.items[0].isAvailable).toBe(false);
    expect(noVersions(db.row.categories.groups)).toEqual(GROUPS);
    expect(db.row.categories.posLayout).toEqual(POS_LAYOUT);
    // The menu row is only written through the catalog repository.
    expect(prisma.catalogHead.update).not.toHaveBeenCalled();
  });

  it('creating a category preserves groups and posLayout', async () => {
    const { service, db } = makeService();

    await service.createCategory('r-1', { name: 'Drinks' }, 'u-1');

    expect(db.row.categories.categories).toHaveLength(2);
    expect(noVersions(db.row.categories.groups)).toEqual(GROUPS);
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
    expect(noVersions(db.row.categories.groups)).toEqual(GROUPS);
    expect(db.row.categories.posLayout).toEqual(POS_LAYOUT);
  });

  it('merges over the fresh stored blob, not the caller snapshot', async () => {
    // The caller's pre-read predates a concurrent createGroup / layout save:
    // it has no groups or posLayout. Those must survive the item write.
    const stale = { ...baseBlob(), groups: undefined, posLayout: undefined };
    const { service, db } = makeService({ staleSnapshot: stale });

    await service.toggleItemAvailability('r-1', 'item-1', 'u-1');

    expect(db.row.categories.items[0].isAvailable).toBe(false);
    expect(noVersions(db.row.categories.groups)).toEqual(GROUPS);
    expect(db.row.categories.posLayout).toEqual(POS_LAYOUT);
  });

  it('saving the POS layout only writes posLayout and keeps every other section', async () => {
    const { service, db } = makeService();
    const tabs = [
      { id: 'tab-2', type: 'category', referenceId: 'cat-1', sortOrder: 0 },
    ];

    await service.savePOSLayout('r-1', { tabs } as SavePOSLayoutDto, 'u-1');

    expect(db.row.categories.posLayout).toEqual({ tabs });
    expect(noVersions(db.row.categories.groups)).toEqual(GROUPS);
    expect(noVersions(db.row.categories.items)).toEqual(baseBlob().items);
    expect(noVersions(db.row.categories.categories)).toEqual(
      baseBlob().categories,
    );
  });

  it('deleting a group removes it from groups and the POS layout, keeping items', async () => {
    const { service, db } = makeService();

    await service.deleteGroup('r-1', 'grp-1', 'u-1');

    expect(db.row.categories.groups).toEqual([]);
    expect(db.row.categories.posLayout?.tabs ?? []).toEqual([]);
    expect(noVersions(db.row.categories.items)).toEqual(baseBlob().items);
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
    // CAT-3: the group row moved one version per write.
    expect([group.version, updated.version]).toEqual([1, 2]);
  });

  it('updating an item keeps its size and add-on ids when the client regenerates them', async () => {
    const { service } = makeService();
    const created = await service.updateItem(
      'r-1',
      'item-1',
      {
        modifiers: {
          sizes: [
            { id: 'sz-rg', name: 'Regular', price: 0, sortOrder: 0 },
            { id: 'sz-lg', name: 'Large', price: 20, sortOrder: 1 },
          ],
          addOns: [{ name: 'Cheese', price: 10, sortOrder: 1 }],
        },
      },
      'u-1',
    );
    const cheeseId = created.modifiers!.addOns![0].id;
    expect(created.modifiers!.sizes![1].id).toBe('sz-lg');
    expect(cheeseId).toEqual(expect.any(String));

    // The old POS sent crypto.randomUUID() for every option on every save.
    const edited = await service.updateItem(
      'r-1',
      'item-1',
      {
        modifiers: {
          sizes: [
            { id: 'random-0', name: 'Regular', price: 0, sortOrder: 0 },
            { id: 'random-1', name: 'Large', price: 25, sortOrder: 1 },
          ],
          addOns: [{ id: 'random-2', name: 'Cheese', price: 10, sortOrder: 1 }],
        },
      },
      'u-1',
    );
    expect(edited.modifiers!.sizes![1]).toMatchObject({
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
    const { service, db, catalog } = makeService();
    await service.toggleItemAvailability('r-1', 'item-1', 'u-1');
    expect(catalog.writes).toEqual([{ businessId: 'r-1', revision: 6 }]);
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
    const { service, eventEmitter } = makeService();
    await expect(
      service.toggleItemAvailability('r-1', 'item-404', 'u-1'),
    ).rejects.toThrow('not found');
    expect(changed(eventEmitter.emit)).toHaveLength(0);
  });

  it('getMenu reports the revision', async () => {
    const { service } = makeService();
    await expect(service.getMenu('r-1')).resolves.toMatchObject({
      revision: 5,
    });
  });

  it('favorites are not catalog writes: no revision, no signal', async () => {
    const { service, eventEmitter, catalog } = makeService();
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
    expect(catalog.writes).toHaveLength(0);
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
    const kept = await service.updateItem(
      'r-1',
      'item-1',
      { price: 12 },
      'u-1',
    );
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
              price: 0,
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
      price: 0,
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

describe('MenuService: "needs a price" (RX-71)', () => {
  it('pricing an item that waited for a price shows it on the till', async () => {
    const { service } = makeService();
    await service.updateItem(
      'r-1',
      'item-1',
      { price: 0, isAvailable: false },
      'u-1',
    );
    const priced = await service.updateItem(
      'r-1',
      'item-1',
      { price: 149 },
      'u-1',
    );
    expect(priced).toMatchObject({ price: 149, isAvailable: true });
  });

  it('a price that also says "hidden", or a price of zero, keeps it hidden', async () => {
    const { service } = makeService();
    await service.updateItem(
      'r-1',
      'item-1',
      { price: 0, isAvailable: false },
      'u-1',
    );
    const stillHidden = await service.updateItem(
      'r-1',
      'item-1',
      { price: 149, isAvailable: false },
      'u-1',
    );
    expect(stillHidden.isAvailable).toBe(false);
    await service.updateItem('r-1', 'item-1', { price: 0 }, 'u-1');
    const zero = await service.updateItem('r-1', 'item-1', { price: 0 }, 'u-1');
    expect(zero.isAvailable).toBe(false);
  });

  it('an item hidden on purpose stays hidden when its price changes', async () => {
    const { service } = makeService();
    await service.updateItem('r-1', 'item-1', { isAvailable: false }, 'u-1');
    const repriced = await service.updateItem(
      'r-1',
      'item-1',
      { price: 12 },
      'u-1',
    );
    expect(repriced.isAvailable).toBe(false);
  });

  it('bulk price does the same', async () => {
    const { service } = makeService();
    await service.updateItem(
      'r-1',
      'item-1',
      { price: 0, isAvailable: false },
      'u-1',
    );
    const { items } = await service.bulkUpdatePrices('r-1', 'u-1', [
      { itemId: 'item-1', newPrice: 75 },
    ]);
    expect(items[0]).toMatchObject({ price: 75, isAvailable: true });
  });
});

describe('MenuService: an item that needs a price stays off the till (RX-71)', () => {
  const waiting = async () => {
    const made = makeService();
    await made.service.updateItem(
      'r-1',
      'item-1',
      { price: 0, isAvailable: false },
      'u-1',
    );
    return made;
  };
  const refused = {
    response: expect.objectContaining({ code: 'ITEM_NEEDS_PRICE' }),
  };

  it('refuses the till toggle, an edit that only shows it, and bulk show', async () => {
    const { service, db } = await waiting();
    await expect(
      service.toggleItemAvailability('r-1', 'item-1', 'u-1'),
    ).rejects.toMatchObject(refused);
    await expect(
      service.updateItem('r-1', 'item-1', { isAvailable: true }, 'u-1'),
    ).rejects.toMatchObject(refused);
    await expect(
      service.updateItem(
        'r-1',
        'item-1',
        { isAvailable: true, price: 0 },
        'u-1',
      ),
    ).rejects.toMatchObject(refused);
    await expect(
      service.bulkUpdateAvailability('r-1', ['item-1'], true, 'u-1'),
    ).rejects.toMatchObject(refused);
    expect(db.row.categories.items[0]).toMatchObject({
      price: 0,
      isAvailable: false,
    });
  });

  it('a price and "show" in one edit is fine; hiding it again is fine', async () => {
    const { service } = await waiting();
    await expect(
      service.bulkUpdateAvailability('r-1', ['item-1'], false, 'u-1'),
    ).resolves.toBeDefined();
    const shown = await service.updateItem(
      'r-1',
      'item-1',
      { isAvailable: true, price: 99 },
      'u-1',
    );
    expect(shown).toMatchObject({ price: 99, isAvailable: true });
  });
});

describe('MenuService: one size at the item price (CQ-1)', () => {
  const sizes = (...prices: number[]) => ({
    modifiers: {
      sizes: prices.map((price, i) => ({
        name: `Size ${i}`,
        price,
        sortOrder: i,
      })),
    },
  });
  const refused = {
    response: expect.objectContaining({ code: 'MENU_SIZE_BASE_MISSING' }),
  };

  it('refuses an edit whose sizes all cost extra, and writes nothing', async () => {
    const { service, db } = makeService();
    const before = structuredClone(db.row.categories.items[0]);
    await expect(
      service.updateItem('r-1', 'item-1', sizes(150, 80), 'u-1'),
    ).rejects.toMatchObject(refused);
    expect(db.row.categories.items[0]).toEqual(before);
  });

  it('saves Half 230 / Full 380 as base 230 with Half +0, Full +150', async () => {
    const { service } = makeService();
    const item = await service.updateItem(
      'r-1',
      'item-1',
      { price: 230, ...sizes(0, 150) },
      'u-1',
    );
    expect(item.price).toBe(230);
    expect(item.modifiers!.sizes!.map((s) => s.price)).toEqual([0, 150]);
  });

  it('allows sizes tied at the item price, and edits that leave sizes alone', async () => {
    const { service } = makeService();
    await expect(
      service.updateItem('r-1', 'item-1', sizes(0, 0, 40), 'u-1'),
    ).resolves.toBeDefined();
    await expect(
      service.updateItem('r-1', 'item-1', { price: 99 }, 'u-1'),
    ).resolves.toMatchObject({ price: 99 });
  });

  it('refuses a new item with no size at its price', async () => {
    const { service } = makeService();
    await expect(
      service.createItem(
        'r-1',
        {
          name: 'Biryani',
          price: 230,
          categoryId: 'cat-1',
          ...sizes(150),
        } as never,
        'u-1',
      ),
    ).rejects.toMatchObject(refused);
  });
});

describe('MenuService.createInOneWrite skipExistingItemNames (RX-71)', () => {
  it('skips names the catalog or the same write already has, under the write lock', async () => {
    const { service, db } = makeService();
    const out = await service.createInOneWrite(
      'r-1',
      'u-1',
      [
        {
          category: { name: 'Staples' },
          items: [
            { name: ' burger ', price: 0, isAvailable: false },
            { name: 'Atta 5 kg', price: 0, isAvailable: false },
            { name: 'ATTA 5 KG', price: 0, isAvailable: false },
          ],
        },
        { category: { name: 'Empty' }, items: [{ name: 'Burger', price: 1 }] },
      ],
      { reuseByName: true, skipExistingItemNames: true },
    );
    expect(out.items.map((i) => i.name)).toEqual(['Atta 5 kg']);
    expect(out.categories.map((c) => c.name)).toEqual(['Staples']);
    expect(out.skipped).toBe(3);
    expect(db.row.categories.categories.map((c) => c.name)).not.toContain(
      'Empty',
    );
    // Again: everything is there now, nothing is written.
    const again = await service.createInOneWrite(
      'r-1',
      'u-1',
      [
        {
          category: { name: 'Staples' },
          items: [{ name: 'Atta 5 kg', price: 0 }],
        },
      ],
      { reuseByName: true, skipExistingItemNames: true },
    );
    expect(again).toMatchObject({ items: [], categories: [], skipped: 1 });
  });
});
