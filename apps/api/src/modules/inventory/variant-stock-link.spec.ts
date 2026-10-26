import {
  ensureBrandVariantStock,
  ensureBrandVariantStockInTx,
  refsWithoutLink,
} from './variant-stock-link';

/**
 * RX-39: lazy per-outlet stock links for brand variants. One probe when
 * nothing needs a link; otherwise the per-outlet advisory lock, a re-read
 * under it, then set-based writes; tenant-scoped throughout; an unusable SKU
 * never refuses the stock touch.
 */

const ROW = {
  variantId: 'v-m',
  itemId: 'polo',
  sku: 'PL-NAVY-M',
  barcode: '2000000000017',
  barcodeFormat: 'EAN13',
  itemName: 'Polo',
  styleCode: 'PL',
  category: 'Tops',
  axes: [
    { key: 'colour', label: 'Colour' },
    { key: 'size', label: 'Size' },
  ],
  values: { colour: 'Navy', size: 'M' },
};

function tx(
  opts: {
    probe?: unknown[][];
    existingInventory?: Array<Record<string, unknown>>;
    linked?: Array<Record<string, unknown>>;
  } = {},
) {
  const probes = [...(opts.probe ?? [[ROW], [ROW]])];
  const calls: string[] = [];
  const t = {
    calls,
    $queryRaw: jest.fn(async () => {
      calls.push('probe');
      return probes.shift() ?? [];
    }),
    $executeRaw: jest.fn(async () => {
      calls.push('lock');
      return 1;
    }),
    recipe: {
      findMany: jest.fn(async () => (calls.push('links'), opts.linked ?? [])),
      createMany: jest.fn(async () => (calls.push('recipes'), { count: 1 })),
    },
    recipeLine: {
      createMany: jest.fn(async () => (calls.push('lines'), { count: 1 })),
    },
    inventoryItem: {
      findMany: jest.fn(
        async () => (calls.push('skus'), opts.existingInventory ?? []),
      ),
      createMany: jest.fn(async () => (calls.push('items'), { count: 1 })),
    },
  };
  return t;
}

const sqlOf = (t: ReturnType<typeof tx>, i: number) =>
  (
    t.$queryRaw.mock.calls[i] as unknown as [{ sql: string; values: unknown[] }]
  )[0];

describe('ensureBrandVariantStockInTx (RX-39)', () => {
  it('one probe and nothing else when no brand variant needs a link', async () => {
    const t = tx({ probe: [[]] });
    const out = await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [{ itemId: 'polo', variantId: 'v-m' }],
      'u1',
    );
    expect(out.linked).toBe(0);
    expect(t.calls).toEqual(['probe']);
  });

  it('nothing at all for no refs', async () => {
    const t = tx();
    await ensureBrandVariantStockInTx(t as never, 'b1', [], 'u1');
    expect(t.calls).toEqual([]);
  });

  it('the probe reads only brand variants in the outlet read scope that it has no recipe for', async () => {
    const t = tx({ probe: [[]] });
    await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [{ itemId: 'polo', variantId: 'v-m' }],
      'u1',
    );
    const q = sqlOf(t, 0);
    expect(q.sql).toMatch(/catalog_scope/);
    expect(q.sql).toMatch(/franchise_id IS NOT NULL/);
    expect(q.sql).toMatch(/archived_at IS NULL/);
    expect(q.sql).toMatch(
      /NOT EXISTS[\s\S]*FROM recipes r[\s\S]*r\.business_id =/,
    );
    expect(q.values).toContain('b1');
  });

  it('locks the outlet, re-reads under the lock, then makes the stock item + 1 pc recipe', async () => {
    const t = tx();
    const out = await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [
        { itemId: 'polo', variantId: 'v-m' },
        { itemId: 'polo', variantId: 'v-m' },
      ],
      'u1',
    );
    expect(t.calls).toEqual([
      'probe',
      'lock',
      'probe',
      'skus',
      'items',
      'recipes',
      'lines',
    ]);
    expect(out).toMatchObject({ linked: 1, menuItemIds: ['polo'] });
    const lock = t.$executeRaw.mock.calls[0] as unknown as [
      TemplateStringsArray,
      ...unknown[],
    ];
    expect(lock.slice(1)).toEqual(['brand_variant_stock:b1']);
    const item = (
      t.inventoryItem.createMany.mock.calls[0] as unknown as [
        { data: Array<Record<string, unknown>> },
      ]
    )[0].data[0];
    expect(item).toMatchObject({
      businessId: 'b1',
      name: 'Polo · Navy / M',
      sku: 'PL-NAVY-M',
      barcode: '2000000000017',
      category: 'Tops',
      kind: 'retail',
      baseUnit: 'pc',
      stockBase: '0',
      trackStock: true,
      gatesAvailability: true,
    });
    const recipe = (
      t.recipe.createMany.mock.calls[0] as unknown as [
        { data: Array<Record<string, unknown>> },
      ]
    )[0].data[0];
    expect(recipe).toMatchObject({
      businessId: 'b1',
      ownerType: 'catalog_option',
      menuItemId: 'polo',
      optionId: 'v-m',
      mode: 'replace',
    });
    const line = (
      t.recipeLine.createMany.mock.calls[0] as unknown as [
        { data: Array<Record<string, unknown>> },
      ]
    )[0].data[0];
    expect(line).toMatchObject({
      businessId: 'b1',
      recipeId: recipe.id,
      inventoryItemId: item.id,
      qtyBase: '1.000',
      unit: 'pc',
    });
    // Every read is the outlet's (the probe's links check replaces a
    // second recipe read).
    expect(t.recipe.findMany).not.toHaveBeenCalled();
    expect(t.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ businessId: 'b1' }),
      }),
    );
  });

  it('the probe is retail-only and skips a SKU an unusable stock item holds', async () => {
    const t = tx({ probe: [[]] });
    await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [{ itemId: 'polo', variantId: 'v-m' }],
      'u1',
    );
    const q = sqlOf(t, 0);
    expect(q.sql).toMatch(
      /JOIN businesses biz ON biz\.id = [\s\S]*?AND biz\.type = ANY/,
    );
    expect(q.values).toContainEqual(['retail']);
    expect(q.sql).toMatch(
      /NOT EXISTS \(\s*SELECT 1 FROM inventory_items ii[\s\S]*lower\(ii\.sku\) = lower\(v\.sku\)[\s\S]*NOT \(ii\.is_active AND ii\.base_unit = 'pc' AND ii\.kind = 'retail'\)/,
    );
  });

  it('a stock item someone else just added with the SKU is linked, never a failed sale', async () => {
    const t = tx();
    t.inventoryItem.findMany
      .mockResolvedValueOnce([]) // the SKU read: free
      .mockResolvedValueOnce([
        // after the skipped insert: Inventory › Add item took it meanwhile
        {
          id: 'inv-racer',
          sku: 'pl-navy-m',
          isActive: true,
          baseUnit: 'pc',
          kind: 'retail',
        },
      ]);
    t.inventoryItem.createMany.mockResolvedValueOnce({ count: 0 });
    const out = await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [{ itemId: 'polo', variantId: 'v-m' }],
      'u1',
    );
    expect(t.inventoryItem.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(out.inventoryItemIds).toEqual(['inv-racer']);
    const line = (
      t.recipeLine.createMany.mock.calls[0] as unknown as [
        { data: Array<Record<string, unknown>> },
      ]
    )[0].data[0];
    expect(line.inventoryItemId).toBe('inv-racer');
  });

  it('a recipe someone else just attached wins: no second line, nothing linked', async () => {
    const t = tx();
    t.recipe.createMany.mockResolvedValueOnce({ count: 0 });
    t.recipe.findMany.mockResolvedValueOnce([]); // none of ours went in
    const out = await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [{ itemId: 'polo', variantId: 'v-m' }],
      'u1',
    );
    expect(t.recipe.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(out.linked).toBe(0);
    expect(t.recipeLine.createMany).not.toHaveBeenCalled();
  });

  it('stops after the lock when a concurrent touch linked it meanwhile', async () => {
    const t = tx({ probe: [[ROW], []] });
    const out = await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [{ itemId: 'polo', variantId: 'v-m' }],
      'u1',
    );
    expect(out.linked).toBe(0);
    expect(t.calls).toEqual(['probe', 'lock', 'probe']);
  });

  it('reuses an active retail pc stock item with the SKU', async () => {
    const t = tx({
      existingInventory: [
        {
          id: 'inv-1',
          sku: 'PL-NAVY-M',
          isActive: true,
          baseUnit: 'pc',
          kind: 'retail',
        },
      ],
    });
    const out = await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [{ itemId: 'polo', variantId: 'v-m' }],
      'u1',
    );
    expect(out.inventoryItemIds).toEqual(['inv-1']);
    expect(t.inventoryItem.createMany).not.toHaveBeenCalled();
  });

  it('leaves a variant unlinked (never refuses the touch) when an unusable stock item holds its SKU', async () => {
    const t = tx({
      existingInventory: [
        {
          id: 'inv-1',
          sku: 'PL-NAVY-M',
          isActive: false,
          baseUnit: 'pc',
          kind: 'retail',
        },
      ],
    });
    const out = await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [{ itemId: 'polo', variantId: 'v-m' }],
      'u1',
    );
    expect(out.linked).toBe(0);
    expect(t.recipe.createMany).not.toHaveBeenCalled();
  });

  it('a variant without a SKU gets one from the style and its id', async () => {
    const t = tx({
      probe: [
        [{ ...ROW, sku: null, barcode: null }],
        [{ ...ROW, sku: null, barcode: null, variantId: 'abcd-ef12-3456' }],
      ],
    });
    await ensureBrandVariantStockInTx(
      t as never,
      'b1',
      [{ itemId: 'polo', variantId: 'abcd-ef12-3456' }],
      null,
    );
    const item = (
      t.inventoryItem.createMany.mock.calls[0] as unknown as [
        { data: Array<Record<string, unknown>> },
      ]
    )[0].data[0];
    expect(item).toMatchObject({ sku: 'PL-ABCDEF1234', barcode: null });
  });
});

describe('ensureBrandVariantStock (RX-39)', () => {
  it('opens its own transaction on a client that can', async () => {
    const inner = tx({ probe: [[]] });
    const client = {
      ...inner,
      $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(inner)),
    };
    await ensureBrandVariantStock(
      client as never,
      'b1',
      [{ itemId: 'polo', variantId: 'v-m' }],
      null,
    );
    expect(client.$transaction).toHaveBeenCalledTimes(1);
    expect(inner.calls).toEqual(['probe']);
  });

  it('refsWithoutLink: only variant refs without an option recipe', () => {
    expect(
      refsWithoutLink(
        [
          { catalogItemId: 'polo', variantId: 'v-m' },
          { catalogItemId: 'polo', variantId: 'v-l' },
          { catalogItemId: 'cap', variantId: null },
        ],
        [
          { ownerType: 'catalog_option', menuItemId: 'polo', optionId: 'v-m' },
          { ownerType: 'catalog_option', menuItemId: 'other', optionId: 'v-l' },
        ],
      ),
    ).toEqual([{ itemId: 'polo', variantId: 'v-l' }]);
  });
});
