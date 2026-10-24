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
jest.mock('uuid', () => ({ v4: () => 'uuid-1' }));

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MenuService } from './menu.service';

/**
 * CAT-4: MenuService reads come from `CatalogReader` (rows) unless the kill
 * switch `CATALOG_READS=json` is set, which restores the pre-CAT-4 read of
 * the compat copy. The reader's SQL is covered by `catalog-reader.spec.ts`
 * and `test/catalog-reads.e2e-spec.ts`.
 */

const JSON_MENU = {
  categories: [{ id: 'c-json', name: 'From JSON', sortOrder: 0 }],
  items: [
    { id: 'i-1', name: 'Json item', price: 10, barcode: 'b1', sku: 's1' },
  ],
  modifierGroups: [],
  groups: [],
};
const ROWS_MENU = {
  categories: [{ id: 'c-rows', name: 'From rows', sortOrder: 0 }],
  items: [{ id: 'i-1', name: 'Rows item', price: 12 }],
  modifierGroups: [],
  groups: [],
  totalCategories: 1,
  totalItems: 1,
  totalModifierGroups: 0,
  menuVersion: 1,
  revision: 4,
};

function setup() {
  const prisma = {
    menuItem: {
      findFirst: jest.fn().mockResolvedValue({
        categories: JSON_MENU,
        menuVersion: 1,
        revision: 4,
        lastPublished: null,
      }),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ total: 0, items: [] }]),
  };
  const reader = {
    menu: jest.fn().mockResolvedValue(ROWS_MENU),
    pricingMenu: jest.fn().mockResolvedValue(ROWS_MENU),
    items: jest.fn().mockResolvedValue(ROWS_MENU),
    itemByCode: jest.fn().mockResolvedValue(ROWS_MENU.items[0]),
    itemsPage: jest
      .fn()
      .mockResolvedValue({ items: ROWS_MENU.items, total: 9 }),
    categories: jest.fn().mockResolvedValue(ROWS_MENU.categories),
  };
  const service = new MenuService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    { emit: jest.fn() } as never,
    {} as never,
    reader as never,
  );
  return { service, prisma, reader };
}

describe('MenuService reads (CAT-4)', () => {
  const saved = process.env.CATALOG_READS;
  afterEach(() => {
    if (saved === undefined) delete process.env.CATALOG_READS;
    else process.env.CATALOG_READS = saved;
  });

  it('reads from the rows by default', async () => {
    delete process.env.CATALOG_READS;
    const { service, prisma, reader } = setup();
    expect((await service.getMenu('b-1')).items[0].name).toBe('Rows item');
    await service.getPricingMenu('b-1', ['i-1']);
    expect(reader.pricingMenu).toHaveBeenCalledWith('b-1', ['i-1']);
    expect((await service.getItemById('b-1', 'i-1')).name).toBe('Rows item');
    expect(reader.items).toHaveBeenCalledWith('b-1', ['i-1']);
    await service.getItemByBarcode('b-1', 'b1');
    expect(reader.itemByCode).toHaveBeenCalledWith('b-1', 'barcode', 'b1');
    await service.getItemBySku('b-1', 's1');
    expect(reader.itemByCode).toHaveBeenCalledWith('b-1', 'sku', 's1');
    expect((await service.getCategories('b-1'))[0].id).toBe('c-rows');
    const page = await service.getItems('b-1', 'c-1', {
      q: '50%_off',
      isAvailable: true,
      limit: 5,
      page: 2,
    });
    expect(reader.itemsPage).toHaveBeenCalledWith('b-1', {
      pattern: '%50\\%\\_off%',
      categoryId: 'c-1',
      isAvailable: true,
      limit: 5,
      offset: 5,
    });
    expect(page).toMatchObject({ total: 9, page: 2, hasMore: true });
    expect(prisma.menuItem.findFirst).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('a page whose rows are stale falls back to the compat-copy query', async () => {
    const { service, prisma, reader } = setup();
    reader.itemsPage.mockResolvedValue(null);
    await service.getItems('b-1', undefined, {});
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('CATALOG_READS=json reads the compat copy, as before CAT-4', async () => {
    process.env.CATALOG_READS = 'json';
    const { service, reader } = setup();
    expect((await service.getMenu('b-1')).items[0].name).toBe('Json item');
    const priced = await service.getPricingMenu('b-1', ['i-1']);
    expect(priced.categories[0].id).toBe('c-json');
    expect((await service.getItemBySku('b-1', 's1')).name).toBe('Json item');
    expect((await service.getItemByBarcode('b-1', 'b1')).name).toBe(
      'Json item',
    );
    await expect(service.getItemBySku('b-1', 'nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect((await service.getCategories('b-1'))[0].id).toBe('c-json');
    for (const fn of Object.values(reader)) expect(fn).not.toHaveBeenCalled();
  });

  it('getItemsByIds keeps only the named items', async () => {
    const { service, reader } = setup();
    reader.items.mockResolvedValue({
      ...ROWS_MENU,
      items: [
        { id: 'i-1', name: 'A', price: 1 },
        { id: 'combo-part', name: 'B', price: 1 },
      ],
    });
    const out = await service.getItemsByIds('b-1', ['i-1', 'gone']);
    expect(out.items.map((i) => i.id)).toEqual(['i-1']);
  });

  it('a repeated barcode/sku query param (an array) is a 400, never reaches SQL', async () => {
    const { service, reader } = setup();
    await expect(
      service.getItemByBarcode('b-1', ['a', 'b'] as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.getItemBySku('b-1', ['a'] as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(reader.itemByCode).not.toHaveBeenCalled();
  });
});
