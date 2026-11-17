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
let uuidCounter = 0;
jest.mock('uuid', () => ({ v4: () => `uuid-${++uuidCounter}` }));

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { MenuService } from './menu.service';
import type { MenuData, MenuItem } from './interfaces';
import type { CreateMenuItemDto, UpdateMenuItemDto } from './dto';
import { ITEM_PLAIN_FIELDS, ITEM_RESOLVED_FIELDS } from './menu-catalog.util';
import { FakeCatalogRepository } from '../../../test/helpers/fake-catalog-repository';
import { FakeCatalogReader } from '../../../test/helpers/fake-catalog-reader';

/**
 * Catalog service behaviour for the rebuild (PRD 08): every item field
 * round-trips (BE-18), modifier option ids survive edits and removed options
 * go (BE-04), the item ↔ modifier-group link (BE-43), bulk writes, category
 * reorder, and the database-side item search (GAPS-17).
 */

const BIZ = 'biz-1';

const blob = (): MenuData =>
  ({
    categories: [
      { id: 'cat-1', name: 'Mains', sortOrder: 1, isActive: true },
      { id: 'cat-2', name: 'Drinks', sortOrder: 2, isActive: true },
      { id: 'cat-3', name: 'Desserts', sortOrder: 3, isActive: true },
    ],
    items: [
      {
        id: 'item-1',
        categoryId: 'cat-1',
        name: 'Burger',
        price: 100,
        isAvailable: true,
        sortOrder: 1,
        barcode: '890001',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'item-2',
        categoryId: 'cat-1',
        name: 'Fries',
        price: 50,
        isAvailable: true,
        sortOrder: 2,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    modifierGroups: [
      {
        id: 'mg-1',
        name: 'Sauces',
        required: false,
        multiSelect: true,
        options: [
          { id: 'opt-ketchup', name: 'Ketchup', price: 0, sortOrder: 1 },
          { id: 'opt-mayo', name: 'Mayo', price: 10, sortOrder: 2 },
        ],
        sortOrder: 1,
      },
      {
        id: 'mg-2',
        name: 'Cheese',
        required: false,
        multiSelect: false,
        options: [
          { id: 'opt-cheddar', name: 'Cheddar', price: 20, sortOrder: 1 },
        ],
        sortOrder: 2,
      },
      {
        id: 'mg-3',
        name: 'Drinks',
        required: false,
        multiSelect: false,
        options: [{ id: 'opt-cola', name: 'Cola', price: 40, sortOrder: 1 }],
        sortOrder: 3,
      },
    ],
    groups: [
      {
        id: 'qg-1',
        name: 'Lunch',
        itemIds: ['item-1', 'item-2'],
        sortOrder: 0,
        isActive: true,
      },
    ],
    posLayout: {
      tabs: [
        { id: 'tab-1', type: 'category', referenceId: 'cat-3', sortOrder: 1 },
      ],
    },
  }) as unknown as MenuData;

function makeService(seed: MenuData = blob()) {
  const db = { categories: structuredClone(seed), revision: 1 };
  // CAT-3: writes go through the catalog repository (rows); this in-memory
  // twin runs the same explode → diff → assemble pipeline and stores the
  // compat copy where getMenu reads it.
  const catalog = new FakeCatalogRepository(
    () => ({ blob: db.categories, revision: db.revision }),
    (next, revision) => {
      db.categories = next;
      db.revision = revision;
    },
    { businessId: BIZ, catalogId: 'cat-biz-1' },
  );
  const prisma = {
    catalogHead: {
      findFirst: jest.fn(() => ({
        id: 'menu-1',
        businessId: BIZ,
        menuVersion: 1,
        revision: db.revision,
        lastPublished: null,
        categories: structuredClone(db.categories),
      })),
      update: jest.fn(),
    },
    business: {
      findUnique: jest.fn().mockResolvedValue({ type: 'restaurant' }),
    },
    inventoryItem: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'inv-flour',
          businessId: BIZ,
          name: 'Flour',
          isActive: true,
          costPerUnit: 40,
          linkedMenuItems: [],
        },
      ]),
      update: jest.fn(),
    },
    businessUser: {
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.filter((id) => id.startsWith('bu-')).map((id) => ({ id })),
      ),
    },
    resource: {
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.filter((id) => id.startsWith('res-')).map((id) => ({ id })),
      ),
    },
    staffFavorite: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn((args: { create: object }) => ({
        id: 'fav-1',
        ...args.create,
      })),
    },
    $queryRaw: jest.fn(),
  };
  const audit = { create: jest.fn().mockResolvedValue(undefined) };
  const cloudinary = {
    uploadImage: jest.fn().mockResolvedValue({ url: 'https://cdn/x.webp' }),
  };
  const recipes = {
    saveLegacyIngredients: jest.fn().mockResolvedValue(undefined),
    deleteForMenuItem: jest.fn().mockResolvedValue(undefined),
    deleteForOptions: jest.fn().mockResolvedValue(undefined),
  };
  const service = new MenuService(
    prisma as any,
    cloudinary as any,
    recipes as any,
    audit as any,
    { emit: jest.fn() } as any,
    catalog as any,
    new FakeCatalogReader(() => prisma.catalogHead.findFirst()) as never,
  );
  const stored = () => db.categories;
  const storedItem = (id: string) => stored().items.find((i) => i.id === id);
  return { service, prisma, audit, stored, storedItem, recipes, catalog, db };
}

/** Every optional field the editor can send, set to a non-default value. */
const FULL_OPTIONALS = {
  description: 'Two patties',
  image: 'https://cdn.example.com/burger.webp',
  isVegetarian: false,
  isVegan: false,
  isGlutenFree: true,
  requiresKitchen: false,
  isCombo: true,
  comboComponents: [{ menuItemId: 'item-2', quantity: 2 }],
  preparationTime: 15,
  modifiers: {
    sizes: [
      { name: 'Regular', price: 0, sortOrder: 0 },
      { name: 'Large', price: 30, sortOrder: 1 },
    ],
    spiceLevels: [{ name: 'Hot', price: 0, sortOrder: 1 }],
    preparation: ['Well done'],
    addOns: [{ name: 'Bacon', price: 40.5, sortOrder: 1 }],
    removals: ['Onion'],
  },
  modifierGroupIds: ['mg-2', 'mg-1'],
  taxCode: '996331',
  taxCategory: 'restaurant',
  customTaxRate: 5,
  ingredients: [
    { inventoryItemId: 'inv-flour', quantityUsed: 0.25, unit: 'kg' },
  ],
  barcode: '890099',
  barcodeFormat: 'EAN13',
  sku: 'BURGER-DBL',
  styleCode: 'BRG-1',
  durationMinutes: 30,
  bufferBeforeMinutes: 5,
  bufferAfterMinutes: 10,
  eligibleStaffIds: ['bu-1'],
  requiresResource: true,
  eligibleResourceIds: ['res-1'],
};

/** What each optional field reads back as (resolved fields differ). */
function expectFullOptionals(item: MenuItem) {
  expect(item).toMatchObject({
    ...BLOB_OPTIONALS,
    comboComponents: [{ menuItemId: 'item-2', name: 'Fries', quantity: 2 }],
    modifiers: {
      sizes: [
        { id: expect.any(String), name: 'Regular', price: 0 },
        { id: expect.any(String), name: 'Large', price: 30 },
      ],
      spiceLevels: [{ id: expect.any(String), name: 'Hot', price: 0 }],
      preparation: ['Well done'],
      addOns: [{ id: expect.any(String), name: 'Bacon', price: 40.5 }],
      removals: ['Onion'],
    },
  });
  // Recipes live in `recipes` now (BE-INV-09): never in the blob.
  expect(item).not.toHaveProperty('ingredients');
  expect(item).not.toHaveProperty('foodCost');
}

/** Every optional field the blob stores (ingredients go to recipes). */
const { ingredients: _ingredients, ...BLOB_OPTIONALS } = FULL_OPTIONALS;

describe('MenuService items: every field round-trips (BE-18)', () => {
  it('the field lists cover every DTO field', () => {
    const covered = new Set<string>([
      ...ITEM_PLAIN_FIELDS,
      ...ITEM_RESOLVED_FIELDS,
    ]);
    for (const key of Object.keys(FULL_OPTIONALS)) {
      expect(covered).toContain(key);
    }
  });

  it('create stores every field the update accepts', async () => {
    const { service, storedItem } = makeService();
    const dto = {
      name: 'Double burger',
      price: 199.99,
      categoryId: 'cat-1',
      isAvailable: false,
      sortOrder: 7,
      ...FULL_OPTIONALS,
    } as CreateMenuItemDto;

    const created = await service.createItem(BIZ, dto, 'u-1');

    expect(created).toMatchObject({
      name: 'Double burger',
      price: 199.99,
      categoryId: 'cat-1',
      isAvailable: false,
      sortOrder: 7,
    });
    expectFullOptionals(created);
    // What GET items/:id reads back is what create returned.
    expect(storedItem(created.id)).toEqual(created);
    expect(await service.getItemById(BIZ, created.id)).toEqual(created);
  });

  it.each(Object.entries(BLOB_OPTIONALS).map(([key, value]) => [key, value]))(
    'update sets %s and reads it back',
    async (key, value) => {
      const { service } = makeService();
      const updated = await service.updateItem(
        BIZ,
        'item-1',
        { [key]: value } as UpdateMenuItemDto,
        'u-1',
      );
      const reread = await service.getItemById(BIZ, 'item-1');
      expect(reread).toEqual(updated);
      expect(reread[key as keyof MenuItem]).toBeDefined();
    },
  );

  it.each(Object.keys(BLOB_OPTIONALS))(
    'update with %s: null clears it and the clear persists',
    async (key) => {
      const { service } = makeService();
      await service.updateItem(
        BIZ,
        'item-1',
        FULL_OPTIONALS as UpdateMenuItemDto,
        'u-1',
      );

      const cleared = await service.updateItem(
        BIZ,
        'item-1',
        { [key]: null } as unknown as UpdateMenuItemDto,
        'u-1',
      );

      expect(cleared).not.toHaveProperty(key);
      const reread = await service.getItemById(BIZ, 'item-1');
      expect(reread).not.toHaveProperty(key);
      // Untouched fields survive.
      expect(reread.name).toBe('Burger');
      expect(reread.price).toBe(100);
    },
  );

  it('legacy ingredients become the base recipe, never the blob (BE-INV-09)', async () => {
    const { service, recipes } = makeService();
    const updated = await service.updateItem(
      BIZ,
      'item-1',
      { ingredients: FULL_OPTIONALS.ingredients } as UpdateMenuItemDto,
      'u-1',
    );
    expect(recipes.saveLegacyIngredients).toHaveBeenCalledWith(
      BIZ,
      'item-1',
      [{ inventoryItemId: 'inv-flour', quantityUsed: 0.25, unit: 'kg' }],
      'u-1',
    );
    expect(updated).not.toHaveProperty('ingredients');
    expect(updated).not.toHaveProperty('foodCost');
    await service.updateItem(BIZ, 'item-1', { ingredients: null }, 'u-1');
    expect(recipes.saveLegacyIngredients).toHaveBeenLastCalledWith(
      BIZ,
      'item-1',
      null,
      'u-1',
    );
  });

  it('a body cannot overwrite the id or createdAt', async () => {
    const { service, stored } = makeService();
    const updated = await service.updateItem(
      BIZ,
      'item-1',
      {
        id: 'hijacked',
        createdAt: '1999-01-01',
        price: 120,
      } as unknown as UpdateMenuItemDto,
      'u-1',
    );
    expect(updated.id).toBe('item-1');
    expect(updated.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(stored().items.map((i) => i.id)).toEqual(['item-1', 'item-2']);
  });

  it('a combo cannot contain itself or an unknown item', async () => {
    const { service } = makeService();
    await expect(
      service.updateItem(
        BIZ,
        'item-1',
        { comboComponents: [{ menuItemId: 'item-1', quantity: 1 }] },
        'u-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateItem(
        BIZ,
        'item-1',
        { comboComponents: [{ menuItemId: 'other-biz-item', quantity: 1 }] },
        'u-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a barcode already used by another item is a 409', async () => {
    const { service } = makeService();
    await expect(
      service.updateItem(BIZ, 'item-2', { barcode: '890001' }, 'u-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    // Re-saving an item's own barcode is fine.
    await expect(
      service.updateItem(BIZ, 'item-1', { barcode: '890001' }, 'u-1'),
    ).resolves.toMatchObject({ barcode: '890001' });
  });

  it('CQ-29: a style code another live item has is a 409; own, unchanged and archived ones pass', async () => {
    const { service, catalog } = makeService();
    await service.updateItem(BIZ, 'item-1', { styleCode: 'MFFK01' }, 'u-1');
    const write = jest.spyOn(catalog, 'write');
    // Another item, any case or spacing: refused, nothing written.
    await expect(
      service.updateItem(BIZ, 'item-2', { styleCode: ' mffk 01 ' }, 'u-1'),
    ).rejects.toMatchObject({
      response: {
        code: 'CATALOG_STYLE_CODE_TAKEN',
        details: { field: 'styleCode', item: 'Burger' },
      },
    });
    // A style code edit plans from the whole catalog (no narrowed scope).
    expect(write.mock.calls.at(-1)?.[2]).not.toHaveProperty('scope');
    await expect(
      service.createItem(
        BIZ,
        { name: 'Kurti', price: 10, categoryId: 'cat-1', styleCode: 'MFFK01' },
        'u-1',
      ),
    ).rejects.toMatchObject({
      response: { code: 'CATALOG_STYLE_CODE_TAKEN' },
    });
    // The same item re-saving its code, and an edit without one, pass.
    await expect(
      service.updateItem(BIZ, 'item-1', { styleCode: 'MFFK01' }, 'u-1'),
    ).resolves.toMatchObject({ styleCode: 'MFFK01' });
    await expect(
      service.updateItem(BIZ, 'item-2', { price: 60 }, 'u-1'),
    ).resolves.toMatchObject({ price: 60 });
    // An archived item's code is free again.
    await service.deleteItem(BIZ, 'item-1', 'u-1');
    await expect(
      service.createItem(
        BIZ,
        { name: 'Kurti', price: 10, categoryId: 'cat-1', styleCode: 'mffk01' },
        'u-1',
      ),
    ).resolves.toMatchObject({ styleCode: 'mffk01' });
  });

  it('staff and resource ids must belong to this business', async () => {
    const { service, prisma } = makeService();
    await expect(
      service.updateItem(
        BIZ,
        'item-1',
        { eligibleStaffIds: ['bu-1', 'someone-elses'] },
        'u-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.businessUser.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessId: BIZ,
          id: { in: ['bu-1', 'someone-elses'] },
          status: { not: 'removed' },
        },
      }),
    );
    await expect(
      service.updateItem(
        BIZ,
        'item-1',
        { eligibleResourceIds: ['other-room'] },
        'u-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.resource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { businessId: BIZ, id: { in: ['other-room'] } },
      }),
    );
  });

  it('unknown modifier group ids are refused', async () => {
    const { service } = makeService();
    await expect(
      service.updateItem(
        BIZ,
        'item-1',
        { modifierGroupIds: ['mg-1', 'nope'] },
        'u-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('create defaults availability and sort order', async () => {
    const { service } = makeService();
    const created = await service.createItem(
      BIZ,
      { name: 'Shake', price: 80, categoryId: 'cat-2' },
      'u-1',
    );
    expect(created).toMatchObject({ isAvailable: true, sortOrder: 1 });
  });
});

describe('MenuService modifier option ids (BE-04)', () => {
  it('a group edit keeps the ids of kept options and drops removed ones', async () => {
    const { service, stored } = makeService();

    const updated = await service.updateModifierGroup(
      BIZ,
      'mg-1',
      {
        // Mayo re-sent by id and repriced, Ketchup left out, one new option.
        options: [
          { id: 'opt-mayo', name: 'Mayo', price: 15 },
          { name: 'Mustard', price: 5 },
        ],
      },
      'u-1',
    );

    expect(updated.options.map((o) => [o.id, o.name, o.price])).toEqual([
      ['opt-mayo', 'Mayo', 15],
      [expect.any(String), 'Mustard', 5],
    ]);
    const ids = stored().modifierGroups[0].options.map((o) => o.id);
    expect(ids).not.toContain('opt-ketchup');
    expect(ids[1]).not.toMatch(/^opt-/);
  });

  it('an edit that does not touch options leaves every id alone', async () => {
    const { service, stored } = makeService();
    await service.updateModifierGroup(BIZ, 'mg-1', { name: 'Dips' }, 'u-1');
    expect(stored().modifierGroups[0]).toMatchObject({
      name: 'Dips',
      options: [{ id: 'opt-ketchup' }, { id: 'opt-mayo' }],
    });
  });

  it('an item edit keeps kept option ids and drops removed options', async () => {
    const { service } = makeService();
    const first = await service.updateItem(
      BIZ,
      'item-1',
      {
        modifiers: {
          sizes: [
            { name: 'Regular', price: 0, sortOrder: 1 },
            { name: 'Large', price: 30, sortOrder: 2 },
          ],
        },
      },
      'u-1',
    );
    const [regular, large] = first.modifiers.sizes;

    const second = await service.updateItem(
      BIZ,
      'item-1',
      {
        modifiers: {
          // CQ-1: the one size left is at the item's price.
          sizes: [{ id: large.id, name: 'Large', price: 0, sortOrder: 1 }],
        },
      },
      'u-1',
    );

    expect(second.modifiers.sizes).toEqual([
      { id: large.id, name: 'Large', price: 0, sortOrder: 1 },
    ]);
    expect(second.modifiers.sizes.map((o) => o.id)).not.toContain(regular.id);
  });

  it('group selection rules are enforced on save', async () => {
    const { service } = makeService();
    await expect(
      service.updateModifierGroup(BIZ, 'mg-1', { minSelections: 3 }, 'u-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateModifierGroup(
        BIZ,
        'mg-2',
        {
          options: [
            { name: 'Cheddar', price: 20, isDefault: true },
            { name: 'Swiss', price: 25, isDefault: true },
          ],
        },
        'u-1',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    // null clears a bound.
    await service.updateModifierGroup(BIZ, 'mg-1', { maxSelections: 2 }, 'u-1');
    const cleared = await service.updateModifierGroup(
      BIZ,
      'mg-1',
      { maxSelections: null },
      'u-1',
    );
    expect(cleared).not.toHaveProperty('maxSelections');
  });
});

describe('MenuService item ↔ modifier-group link (BE-43)', () => {
  it('attach appends, attach with a position moves, detach removes', async () => {
    const { service, storedItem } = makeService();

    await service.attachItemModifierGroup(
      BIZ,
      'item-1',
      'mg-1',
      undefined,
      'u-1',
    );
    let r = await service.attachItemModifierGroup(
      BIZ,
      'item-1',
      'mg-2',
      undefined,
      'u-1',
    );
    expect(r.item.modifierGroupIds).toEqual(['mg-1', 'mg-2']);
    expect(r.modifierGroups.map((g) => g.id)).toEqual(['mg-1', 'mg-2']);

    r = await service.attachItemModifierGroup(BIZ, 'item-1', 'mg-2', 0, 'u-1');
    expect(r.item.modifierGroupIds).toEqual(['mg-2', 'mg-1']);

    // Attaching again without a position is a no-op.
    r = await service.attachItemModifierGroup(
      BIZ,
      'item-1',
      'mg-2',
      undefined,
      'u-1',
    );
    expect(r.item.modifierGroupIds).toEqual(['mg-2', 'mg-1']);

    r = await service.detachItemModifierGroup(BIZ, 'item-1', 'mg-2', 'u-1');
    expect(r.item.modifierGroupIds).toEqual(['mg-1']);
    expect(storedItem('item-1').modifierGroupIds).toEqual(['mg-1']);
  });

  it('set replaces the ordered list and validates every id', async () => {
    const { service, storedItem } = makeService();
    const r = await service.setItemModifierGroups(
      BIZ,
      'item-1',
      ['mg-3', 'mg-1'],
      'u-1',
    );
    expect(r.modifierGroups.map((g) => g.name)).toEqual(['Drinks', 'Sauces']);
    expect(storedItem('item-1').modifierGroupIds).toEqual(['mg-3', 'mg-1']);
    await expect(
      service.setItemModifierGroups(BIZ, 'item-1', ['mg-x'], 'u-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('attaching an unknown group or to an unknown item is a 404', async () => {
    const { service } = makeService();
    await expect(
      service.attachItemModifierGroup(BIZ, 'item-1', 'mg-x', undefined, 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.attachItemModifierGroup(BIZ, 'nope', 'mg-1', undefined, 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('deleting a group detaches it from every item', async () => {
    const { service, storedItem } = makeService();
    await service.setItemModifierGroups(BIZ, 'item-1', ['mg-1', 'mg-2'], 'u-1');
    await service.deleteModifierGroup(BIZ, 'mg-1', 'u-1');
    expect(storedItem('item-1').modifierGroupIds).toEqual(['mg-2']);
  });
});

describe('MenuService bulk writes', () => {
  it('bulk price updates only the listed items and returns them', async () => {
    const { service, storedItem, audit } = makeService();
    const r = await service.bulkUpdatePrices(BIZ, 'u-1', [
      { itemId: 'item-2', newPrice: 54.9 },
    ]);
    expect(r.updatedCount).toBe(1);
    expect(r.items).toEqual([
      expect.objectContaining({ id: 'item-2', price: 54.9 }),
    ]);
    expect(storedItem('item-2').price).toBe(54.9);
    expect(storedItem('item-1').price).toBe(100);
    expect((audit.create.mock.calls[0] as unknown[])[5]).toMatchObject({
      updates: [{ itemId: 'item-2', oldPrice: 50, newPrice: 54.9 }],
    });
  });

  it('bulk price refuses unknown or repeated items and writes nothing', async () => {
    const { service, storedItem } = makeService();
    await expect(
      service.bulkUpdatePrices(BIZ, 'u-1', [
        { itemId: 'item-1', newPrice: 1 },
        { itemId: 'other-biz-item', newPrice: 1 },
      ]),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.bulkUpdatePrices(BIZ, 'u-1', [
        { itemId: 'item-1', newPrice: 1 },
        { itemId: 'item-1', newPrice: 2 },
      ]),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(storedItem('item-1').price).toBe(100);
  });

  it('bulk availability refuses unknown items and returns the changed ones', async () => {
    const { service } = makeService();
    await expect(
      service.bulkUpdateAvailability(BIZ, ['item-1', 'ghost'], false, 'u-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    const items = await service.bulkUpdateAvailability(
      BIZ,
      ['item-1', 'item-2'],
      false,
      'u-1',
    );
    expect(items.map((i) => [i.id, i.isAvailable])).toEqual([
      ['item-1', false],
      ['item-2', false],
    ]);
  });
});

describe('MenuService categories, groups, layout, favorites', () => {
  it('reorder with a partial list keeps the unlisted categories', async () => {
    const { service, stored } = makeService();
    const out = await service.reorderCategories(BIZ, ['cat-3'], 'u-1');
    expect(out.map((c) => [c.id, c.sortOrder])).toEqual([
      ['cat-3', 1],
      ['cat-1', 2],
      ['cat-2', 3],
    ]);
    expect(stored().categories).toHaveLength(3);
    await expect(
      service.reorderCategories(BIZ, ['cat-x'], 'u-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('category update clears description with null and keeps the rest', async () => {
    const { service } = makeService();
    await service.updateCategory(BIZ, 'cat-1', { description: 'Big' }, 'u-1');
    const c = await service.updateCategory(
      BIZ,
      'cat-1',
      { description: null },
      'u-1',
    );
    expect(c).not.toHaveProperty('description');
    expect(c.name).toBe('Mains');
  });

  it('deleting a category drops its POS tab', async () => {
    const { service, stored } = makeService();
    await service.deleteCategory(BIZ, 'cat-3', 'u-1');
    // CAT-3: a layout with no tabs left is absent (≡ empty on every reader).
    expect(stored().posLayout?.tabs ?? []).toEqual([]);
  });

  it('deleting an item removes it from quick groups and favorites', async () => {
    const { service, stored, prisma } = makeService();
    await service.deleteItem(BIZ, 'item-2', 'u-1');
    expect(stored().groups[0].itemIds).toEqual(['item-1']);
    expect(prisma.staffFavorite.deleteMany).toHaveBeenCalledWith({
      where: { businessId: BIZ, menuItemId: 'item-2' },
    });
  });

  it('quick groups keep only this menu’s item ids', async () => {
    const { service } = makeService();
    const g = await service.createGroup(
      BIZ,
      { name: 'Combo', itemIds: ['item-1', 'ghost', 'item-1'] },
      'u-1',
    );
    expect(g.itemIds).toEqual(['item-1']);
  });

  it('POS layout save drops tabs whose target is gone', async () => {
    const { service } = makeService();
    const layout = await service.savePOSLayout(
      BIZ,
      {
        tabs: [
          { id: 't1', type: 'category', referenceId: 'cat-1', sortOrder: 1 },
          { id: 't2', type: 'group', referenceId: 'qg-gone', sortOrder: 2 },
          { id: 't3', type: 'group', referenceId: 'qg-1', sortOrder: 3 },
        ],
      },
      'u-1',
    );
    expect(layout.tabs.map((t) => t.id)).toEqual(['t1', 't3']);
  });

  it('favoriting an item that is not on this menu is a 404', async () => {
    const { service, prisma } = makeService();
    await expect(
      service.addFavorite(BIZ, 'u-1', 'other-biz-item'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.staffFavorite.upsert).not.toHaveBeenCalled();
  });
});

describe('MenuService.getItems: search runs in the database (GAPS-17, CAT-4)', () => {
  const reader = (service: unknown) =>
    (service as { reader: FakeCatalogReader }).reader;

  it('passes the tenant, filters, escaped pattern and page to one rows read', async () => {
    const { service, prisma } = makeService();
    const page = await service.getItems(BIZ, 'cat-1', {
      q: ' 50%_off ',
      isAvailable: true,
      page: 3,
      limit: 20,
    });
    expect(reader(service).pageQueries).toEqual([
      {
        pattern: '%50\\%\\_off%',
        categoryId: 'cat-1',
        isAvailable: true,
        limit: 20,
        offset: 40,
      },
    ]);
    // CAT-7a: never the retired JSON query.
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(page).toMatchObject({ limit: 20, offset: 40, page: 3 });
  });

  it('defaults to the first 50 and caps the limit at 200', async () => {
    const { service } = makeService();
    const first = await service.getItems(BIZ);
    expect(first).toMatchObject({ limit: 50, page: 1, offset: 0 });
    await service.getItems(BIZ, undefined, { limit: 5000, offset: 7 });
    expect(reader(service).pageQueries.map((q) => [q.limit, q.offset])).toEqual(
      [
        [50, 0],
        [200, 7],
      ],
    );
  });

  it('filters 86’d items with isAvailable=false', async () => {
    const { service } = makeService();
    await service.getItems(BIZ, undefined, { isAvailable: false });
    expect(reader(service).pageQueries[0]).toMatchObject({
      isAvailable: false,
    });
  });
});

describe('CQ-23 (CE-4): a café bakery category starts off the kitchen', () => {
  const asCafe = (s: ReturnType<typeof makeService>) =>
    s.prisma.business.findUnique.mockResolvedValue({ type: 'cafe' });

  it('a new café "Bakery" category is ready to serve; "Hot drinks" goes to the kitchen', async () => {
    const s = makeService();
    asCafe(s);
    const bakery = await s.service.createCategory(BIZ, { name: 'Bakery' } as never, 'u-1');
    const hot = await s.service.createCategory(BIZ, { name: 'Hot drinks' } as never, 'u-1');
    expect(bakery.requiresKitchen).toBe(false);
    expect(hot.requiresKitchen).toBe(true);
  });

  it('what the owner sends wins', async () => {
    const s = makeService();
    asCafe(s);
    const c = await s.service.createCategory(
      BIZ,
      { name: 'Desserts', requiresKitchen: true } as never,
      'u-1',
    );
    expect(c.requiresKitchen).toBe(true);
  });

  it('a restaurant dessert category still goes to the kitchen', async () => {
    const s = makeService();
    const c = await s.service.createCategory(BIZ, { name: 'Desserts' } as never, 'u-1');
    expect(c.requiresKitchen).toBe(true);
  });

  it('the starter library write (one write, many groups) defaults per category', async () => {
    const s = makeService();
    asCafe(s);
    const res = await s.service.createInOneWrite(
      BIZ,
      'u-1',
      [
        { category: { name: 'Bakery and desserts' } as never, items: [] },
        { category: { name: 'Snacks' } as never, items: [] },
      ],
      { reuseByName: false },
    );
    expect(res.categories.map((c) => [c.name, c.requiresKitchen])).toEqual([
      ['Bakery and desserts', false],
      ['Snacks', true],
    ]);
  });
});
