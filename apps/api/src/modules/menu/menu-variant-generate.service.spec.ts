/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment -- hand-built Prisma/tx mock */
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { MenuItem } from './interfaces';
import { MenuVariantGenerateService } from './menu-variant-generate.service';

/**
 * RX-13: the generator's transaction — the catalog write and the per-variant
 * stock link (inventory item + 1 pc replace recipe) commit together; events
 * go out after commit.
 */

const ITEM: MenuItem = {
  id: 'dj',
  name: 'Denim jacket',
  price: 2499,
  categoryId: 'c1',
  isAvailable: true,
  sortOrder: 0,
  styleCode: 'DJ-24',
  createdAt: '',
  updatedAt: '',
};

function setup(
  opts: {
    inventory?: boolean;
    linkedVariantIds?: string[];
    existingInventory?: {
      id: string;
      sku: string;
      isActive: boolean;
      baseUnit: string;
      kind: string;
    }[];
    usedSequence?: number;
  } = {},
) {
  const calls: string[] = [];
  let draftItem: MenuItem = { ...ITEM };
  const tx = {
    recipe: {
      findMany: jest.fn(async () =>
        (opts.linkedVariantIds ?? []).map((optionId) => ({
          menuItemId: 'dj',
          optionId,
        })),
      ),
      createMany: jest.fn(
        async () => (calls.push('recipe.createMany'), { count: 1 }),
      ),
    },
    recipeLine: {
      createMany: jest.fn(
        async () => (calls.push('recipeLine.createMany'), { count: 1 }),
      ),
    },
    inventoryItem: {
      findMany: jest.fn(async () => opts.existingInventory ?? []),
      createMany: jest.fn(
        async () => (calls.push('inventoryItem.createMany'), { count: 1 }),
      ),
    },
    $queryRaw: jest.fn(async () => [{ seq: opts.usedSequence ?? null }]),
    auditLog: { create: jest.fn(async () => (calls.push('audit'), {})) },
  };
  const prisma = {
    business: {
      findUnique: jest.fn(async () => ({
        enabledFeatures:
          opts.inventory === false ? ['menu'] : ['menu', 'inventory'],
        settings: {},
      })),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => {
      calls.push('tx:begin');
      const out = await fn(tx);
      calls.push('tx:commit');
      return out;
    }),
    recipe: { findMany: jest.fn() },
  };
  const catalog = {
    writeInExistingTx: jest.fn(
      async (_tx: unknown, _b: string, mutate: (d: unknown) => unknown) => {
        calls.push('catalog.write');
        const draft = {
          items: [draftItem],
          categories: [{ id: 'c1', name: 'Menswear' }],
        };
        const result = mutate(draft);
        draftItem = draft.items[0];
        return {
          result,
          written: true,
          revision: 8,
          menu: { items: [draftItem] },
          changes: 7,
        };
      },
    ),
  };
  const availability = {
    recompute: jest.fn(
      async () => (calls.push('recompute'), [{ menuItemId: 'dj' }]),
    ),
  };
  const events = { emit: jest.fn(() => (calls.push('emit'), true)) };
  const reader = { items: jest.fn() };
  const service = new MenuVariantGenerateService(
    prisma as never,
    catalog as never,
    reader as never,
    availability as never,
    events as never,
  );
  return { service, tx, prisma, catalog, availability, events, calls, reader };
}

const BODY = {
  axes: [
    { key: 'colour', label: 'Colour', values: ['Navy'] },
    { key: 'size', label: 'Size', values: ['S', 'M'] },
  ],
  barcode: 'internal' as const,
  price: 1999,
  mrp: 2499,
};

describe('MenuVariantGenerateService (RX-13)', () => {
  it('writes the variants and their stock links in one transaction, events after commit', async () => {
    const s = setup();
    const out = await s.service.generate(
      'b1',
      'dj',
      { ...BODY, stockLink: true },
      'u1',
    );
    expect(out.addedIds).toHaveLength(2);
    expect(out.stockLinked).toBe(2);
    expect(s.calls).toEqual([
      'tx:begin',
      'catalog.write',
      'inventoryItem.createMany',
      'recipe.createMany',
      'recipeLine.createMany',
      'recompute',
      'audit',
      'tx:commit',
      'emit',
      'emit',
    ]);
    const items = (
      s.tx.inventoryItem.createMany.mock.calls[0] as unknown as [
        { data: Record<string, unknown>[] },
      ]
    )[0].data;
    expect(
      items.map((i) => [
        i.sku,
        i.name,
        i.kind,
        i.baseUnit,
        i.restockOnReturn,
        i.businessId,
        i.category,
      ]),
    ).toEqual([
      [
        'DJ24-NAVY-S',
        'Denim jacket · Navy / S',
        'retail',
        'pc',
        true,
        'b1',
        'Menswear',
      ],
      [
        'DJ24-NAVY-M',
        'Denim jacket · Navy / M',
        'retail',
        'pc',
        true,
        'b1',
        'Menswear',
      ],
    ]);
    // The variant's internal barcode is on its stock item too.
    expect(items[0].barcode).toMatch(/^20\d{11}$/);
    const recipes = (
      s.tx.recipe.createMany.mock.calls[0] as unknown as [
        { data: Record<string, unknown>[] },
      ]
    )[0].data;
    expect(
      recipes.every(
        (r) =>
          r.ownerType === 'catalog_option' &&
          r.mode === 'replace' &&
          r.menuItemId === 'dj' &&
          r.businessId === 'b1',
      ),
    ).toBe(true);
    expect(recipes.map((r) => r.optionId)).toEqual(out.addedIds);
    const lines = (
      s.tx.recipeLine.createMany.mock.calls[0] as unknown as [
        { data: Record<string, unknown>[] },
      ]
    )[0].data;
    expect(lines.map((l) => [l.qtyBase, l.unit, l.businessId])).toEqual([
      ['1.000', 'pc', 'b1'],
      ['1.000', 'pc', 'b1'],
    ]);
    expect(lines.map((l) => l.inventoryItemId)).toEqual(items.map((i) => i.id));
    // Every read in the link is scoped to the business.
    expect(s.tx.recipe.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ businessId: 'b1' }),
      }),
    );
    expect(s.tx.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ businessId: 'b1' }),
      }),
    );
  });

  it('reuses an active piece-counted stock item that already has the SKU', async () => {
    const s = setup({
      existingInventory: [
        {
          id: 'inv-old',
          sku: 'DJ24-NAVY-S',
          isActive: true,
          baseUnit: 'pc',
          kind: 'retail',
        },
      ],
    });
    await s.service.generate('b1', 'dj', { ...BODY, stockLink: true }, 'u1');
    const items = (
      s.tx.inventoryItem.createMany.mock.calls[0] as unknown as [
        { data: { sku: string }[] },
      ]
    )[0].data;
    expect(items.map((i) => i.sku)).toEqual(['DJ24-NAVY-M']);
    const lines = (
      s.tx.recipeLine.createMany.mock.calls[0] as unknown as [
        { data: { inventoryItemId: string }[] },
      ]
    )[0].data;
    expect(lines[0].inventoryItemId).toBe('inv-old');
  });

  it('refuses an archived or non-piece stock item with the SKU (409, nothing linked)', async () => {
    const s = setup({
      existingInventory: [
        {
          id: 'inv-kg',
          sku: 'DJ24-NAVY-S',
          isActive: true,
          baseUnit: 'g',
          kind: 'retail',
        },
      ],
    });
    await expect(
      s.service.generate('b1', 'dj', { ...BODY, stockLink: true }, 'u1'),
    ).rejects.toMatchObject({
      response: { code: 'VARIANT_GEN_STOCK_SKU_TAKEN' },
    });
    expect(s.tx.recipe.createMany).not.toHaveBeenCalled();
    expect(s.events.emit).not.toHaveBeenCalled();
  });

  it('skips variants that already have a stock link', async () => {
    const s = setup();
    // First call creates the variants; second links only the unlinked ones.
    const first = await s.service.generate('b1', 'dj', BODY, 'u1');
    expect(first.stockLinked).toBe(0);
    expect(s.tx.recipe.createMany).not.toHaveBeenCalled();
    s.tx.recipe.findMany.mockResolvedValueOnce([
      { menuItemId: 'dj', optionId: first.addedIds[0] },
    ]);
    const second = await s.service.generate(
      'b1',
      'dj',
      { ...BODY, stockLink: true },
      'u1',
    );
    expect(second.addedIds).toEqual([]);
    expect(second.stockLinked).toBe(1);
  });

  it('409 VARIANT_GEN_INVENTORY_OFF for stockLink without the inventory feature', async () => {
    const s = setup({ inventory: false });
    await expect(
      s.service.generate('b1', 'dj', { ...BODY, stockLink: true }, 'u1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(s.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('404 for an item not in the business catalog', async () => {
    const s = setup();
    await expect(
      s.service.generate('b1', 'nope', BODY, 'u1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses a stock item with the SKU that isn’t a retail item', async () => {
    const s = setup({
      existingInventory: [
        {
          id: 'inv-raw',
          sku: 'DJ24-NAVY-S',
          isActive: true,
          baseUnit: 'pc',
          kind: 'raw',
        },
      ],
    });
    await expect(
      s.service.generate('b1', 'dj', { ...BODY, stockLink: true }, 'u1'),
    ).rejects.toMatchObject({
      response: { code: 'VARIANT_GEN_STOCK_SKU_TAKEN' },
    });
  });

  it('never re-issues an internal barcode a stock item still carries', async () => {
    const s = setup({ usedSequence: 77 });
    const out = await s.service.generate('b1', 'dj', BODY, 'u1');
    expect(out.item.variants?.map((v) => v.barcode)).toEqual([
      '2000000000787',
      '2000000000794',
    ]);
    expect(s.tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('variantStock reads single-line links of the item’s variants, scoped to the business', async () => {
    const s = setup();
    s.reader.items.mockResolvedValue({
      items: [
        {
          ...ITEM,
          variantAxes: [{ key: 'size', label: 'Size' }],
          variants: [
            { id: 'v1', values: { size: 'M' }, sortOrder: 0 },
            { id: 'v2', values: { size: 'L' }, sortOrder: 1 },
          ],
        },
      ],
    });
    s.prisma.recipe.findMany.mockResolvedValue([
      {
        optionId: 'v1',
        lines: [
          {
            inventoryItem: {
              id: 'i1',
              stockBase: { toFixed: () => '4.000' },
              displayUnit: 'piece',
            },
          },
        ],
      },
      { optionId: 'v2', lines: [] },
    ]);
    await expect(s.service.variantStock('b1', 'dj')).resolves.toEqual([
      {
        variantId: 'v1',
        inventoryItemId: 'i1',
        onHand: '4.000',
        unit: 'piece',
      },
    ]);
    expect(s.prisma.recipe.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          businessId: 'b1',
          menuItemId: 'dj',
          optionId: { in: ['v1', 'v2'] },
        }),
      }),
    );
    s.reader.items.mockResolvedValue({ items: [] });
    await expect(s.service.variantStock('b1', 'x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
