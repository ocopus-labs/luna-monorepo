import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  STARTER_LIBRARY,
  STARTER_LIBRARY_VERSION,
  starterEntry,
} from '@ocopus/domain';
import { MenuStarterLibraryService } from './menu-starter-library.service';

type FakeGroup = {
  category: { name: string };
  items: { name: string; price: number }[];
};

/**
 * Stands in for the catalog write: skips names already there (and repeats
 * within the write) the way `skipExistingItemNames` does under the lock.
 */
function fakeCatalogWrite(existing: readonly string[]) {
  return (
    _b: string,
    _u: string,
    groups: FakeGroup[],
    o: { skipExistingItemNames?: boolean },
  ) => {
    const taken = new Set(existing.map((n) => n.trim().toLowerCase()));
    let skipped = 0;
    const keep = (it: { name: string }) => {
      const n = it.name.toLowerCase();
      if (o.skipExistingItemNames && taken.has(n)) return !++skipped;
      taken.add(n);
      return true;
    };
    const live = groups
      .map((g) => ({ ...g, items: g.items.filter(keep) }))
      .filter((g) => g.items.length);
    return Promise.resolve({
      categories: live.map((g, i) => ({
        id: `cat-${i}`,
        name: g.category.name,
      })),
      items: live
        .flatMap((g) => g.items)
        .map((it, i) => ({ id: `item-${i}`, name: it.name, price: it.price })),
      reused: 0,
      skipped,
    });
  };
}

/**
 * RX-71: the starter library goes through the catalog's own bulk create, and
 * the tax data on every created item is the library's, never the request's.
 */
function setup(
  opts: {
    currency?: string;
    existing?: string[];
    settings?: unknown;
    missing?: boolean;
  } = {},
) {
  const row = opts.missing
    ? null
    : { currency: opts.currency ?? 'INR', settings: opts.settings ?? {} };
  const prisma = {
    business: { findUnique: jest.fn().mockResolvedValue(row) },
  };
  const menu = {
    createInOneWrite: jest.fn(fakeCatalogWrite(opts.existing ?? [])),
    seedTemplateVariants: jest.fn((_b: string, _u: string, styles: unknown[]) =>
      Promise.resolve(styles.length * 5),
    ),
  };
  const service = new MenuStarterLibraryService(prisma as never, menu as never);
  return { service, prisma, menu };
}

type Groups = {
  category: { name: string; translations: unknown };
  items: Record<string, unknown>[];
}[];
const groupsOf = (menu: ReturnType<typeof setup>['menu']): Groups =>
  menu.createInOneWrite.mock.calls[0][2] as unknown as Groups;

describe('MenuStarterLibraryService.add', () => {
  it('creates each item with the library HSN, GST rate and hi/mr names', async () => {
    const { service, menu } = setup();
    await service.add('biz-1', 'user-1', [
      { id: 'kirana.cola-750ml', price: 40 },
      { id: 'kirana.milk-1l', price: 68 },
      { id: 'pharmacy.paracetamol-500', price: 20 },
    ]);
    const groups = groupsOf(menu);
    const all = groups.flatMap((g) => g.items);
    expect(all).toEqual([
      expect.objectContaining({
        name: 'Cola 750 ml',
        taxCode: '22021010',
        customTaxRate: 40,
        price: 40,
        isAvailable: true,
        translations: {
          hi: { name: 'कोला 750 मिली' },
          mr: { name: 'कोला 750 मिली' },
        },
      }),
      expect.objectContaining({
        name: 'Milk 1 L',
        taxCode: '040120',
        customTaxRate: 0,
      }),
      expect.objectContaining({
        name: 'Paracetamol 500 mg (10 tablets)',
        taxCode: '300490',
        customTaxRate: 5,
      }),
    ]);
    expect(menu.createInOneWrite).toHaveBeenCalledWith(
      'biz-1',
      'user-1',
      expect.any(Array),
      { reuseByName: true, skipExistingItemNames: true },
    );
  });

  it('groups by library category, with the category’s translations', async () => {
    const { service, menu } = setup();
    await service.add('biz-1', 'user-1', [
      { id: 'kirana.toor-dal-1kg' },
      { id: 'kirana.cola-750ml' },
      { id: 'kirana.moong-dal-1kg' },
    ]);
    const groups = groupsOf(menu);
    expect(groups.map((g) => g.category.name)).toEqual([
      'Atta, rice and dal',
      'Beverages',
    ]);
    expect(groups[0].category.translations).toEqual({
      hi: { name: 'आटा, चावल और दाल' },
      mr: { name: 'पीठ, तांदूळ आणि डाळ' },
    });
    expect(groups[0].items.map((i) => [i.name, i.sortOrder])).toEqual([
      ['Toor dal 1 kg', 0],
      ['Moong dal 1 kg', 1],
    ]);
  });

  it('an item without a price is created at ₹0 and hidden (needs a price)', async () => {
    const { service, menu } = setup();
    const out = await service.add('biz-1', 'user-1', [
      { id: 'kirana.sugar-1kg' },
      { id: 'kirana.salt-1kg', price: null },
      { id: 'kirana.tea-250g', price: 0 },
      { id: 'kirana.ghee-1l', price: 650 },
    ]);
    const all = groupsOf(menu).flatMap((g) => g.items);
    const byName = new Map(all.map((i) => [i.name, i]));
    for (const name of ['Sugar 1 kg', 'Iodised salt 1 kg', 'Tea 250 g']) {
      expect(byName.get(name)).toMatchObject({ price: 0, isAvailable: false });
    }
    expect(byName.get('Ghee 1 L')).toMatchObject({
      price: 650,
      isAvailable: true,
    });
    expect(out.needsPrice).toBe(3);
  });

  it('skips names already in the catalog, and the same name picked from two packs (under the write lock)', async () => {
    const { service, menu } = setup({ existing: ['  milk 1 l '] });
    const out = await service.add('biz-1', 'user-1', [
      { id: 'kirana.milk-1l' },
      { id: 'kirana.baby-diapers' },
      { id: 'pharmacy.baby-diapers-pharma' },
    ]);
    expect(menu.createInOneWrite.mock.calls[0][3]).toEqual({
      reuseByName: true,
      skipExistingItemNames: true,
    });
    expect(out).toMatchObject({ skipped: 2, itemsCreated: 1, needsPrice: 1 });
  });

  it('reports a pick already in the catalog as skipped, with nothing made', async () => {
    const { service, menu } = setup({ existing: ['Milk 1 L'] });
    const out = await service.add('biz-1', 'user-1', [
      { id: 'kirana.milk-1l' },
    ]);
    expect(menu.seedTemplateVariants).toHaveBeenCalledWith(
      'biz-1',
      'user-1',
      [],
      [],
    );
    expect(out).toEqual({
      version: STARTER_LIBRARY_VERSION,
      categoriesCreated: 0,
      itemsCreated: 0,
      needsPrice: 0,
      skipped: 1,
      variantsCreated: 0,
    });
  });

  it('makes no variants for a style the catalog already had', async () => {
    const { service, menu } = setup({ existing: ['Jeans'] });
    await service.add('biz-1', 'user-1', [{ id: 'apparel.men-jeans' }]);
    expect(menu.seedTemplateVariants.mock.calls[0][2]).toEqual([]);
  });

  it('makes apparel sizes into variants with the item’s style code', async () => {
    const { service, menu } = setup();
    const out = await service.add('biz-1', 'user-1', [
      { id: 'apparel.men-jeans', price: 1299 },
      { id: 'apparel.saree-cotton', price: 899 },
    ]);
    const items = groupsOf(menu).flatMap((g) => g.items);
    expect(items[0]).toMatchObject({
      styleCode: 'MENJEANS',
      taxCode: '620342',
      customTaxRate: 5,
    });
    expect(items[1]).not.toHaveProperty('styleCode');
    expect(menu.seedTemplateVariants).toHaveBeenCalledWith(
      'biz-1',
      'user-1',
      [
        {
          name: 'Jeans',
          variants: {
            styleCode: 'MENJEANS',
            axes: [
              {
                key: 'size',
                label: 'Waist',
                values: ['28', '30', '32', '34', '36', '38', '40'],
              },
            ],
          },
        },
      ],
      expect.any(Array),
    );
    expect(out.variantsCreated).toBe(5);
  });

  it('refuses an unknown id or the same id twice, before writing anything', async () => {
    const { service, menu } = setup();
    await expect(
      service.add('biz-1', 'user-1', [{ id: 'kirana.caviar' }]),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.add('biz-1', 'user-1', [
        { id: 'kirana.milk-1l' },
        { id: 'kirana.milk-1l' },
      ]),
    ).rejects.toThrow(BadRequestException);
    expect(menu.createInOneWrite).not.toHaveBeenCalled();
  });

  it.each([
    ['sells in another currency', { currency: 'AED' }],
    [
      'has tax on under another regime',
      { settings: { tax: { enabled: true, regime: 'vat_uk' } } },
    ],
    [
      'has tax on under a custom regime',
      { settings: { tax: { enabled: true, regime: 'custom' } } },
    ],
  ])('refuses a business that %s (Indian GST data)', async (_why, opts) => {
    const { service, menu } = setup(opts);
    await expect(
      service.add('biz-1', 'user-1', [{ id: 'kirana.milk-1l' }]),
    ).rejects.toThrow(BadRequestException);
    expect(menu.createInOneWrite).not.toHaveBeenCalled();
  });

  it('accepts India GST, and tax not turned on yet (onboarding)', async () => {
    for (const settings of [
      { tax: { enabled: true, regime: 'gst_india' } },
      { tax: { enabled: false, regime: 'custom' } },
      {},
    ]) {
      const { service, menu } = setup({ settings });
      await service.add('biz-1', 'user-1', [{ id: 'kirana.milk-1l' }]);
      expect(menu.createInOneWrite).toHaveBeenCalled();
    }
  });

  it('a missing business is not found', async () => {
    const { service } = setup({ missing: true });
    await expect(
      service.add('biz-1', 'user-1', [{ id: 'kirana.milk-1l' }]),
    ).rejects.toThrow(NotFoundException);
  });

  it('can add a whole pack in one request', async () => {
    const { service, menu } = setup();
    const kirana = STARTER_LIBRARY.find((p) => p.id === 'kirana');
    const out = await service.add(
      'biz-1',
      'user-1',
      kirana.items.map((i) => ({ id: i.id })),
    );
    expect(out.itemsCreated).toBe(kirana.items.length);
    for (const item of groupsOf(menu).flatMap((g) => g.items)) {
      const lib = kirana.items.find((i) => i.name === item.name);
      expect(item.taxCode).toBe(lib.hsn);
      expect(item.customTaxRate).toBe(starterEntry(lib.id).item.gst);
    }
  });
});
