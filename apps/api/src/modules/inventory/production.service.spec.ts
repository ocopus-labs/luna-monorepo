// Prep production (inventory-brief §5.8, §6.8, §9.3 E) and prep batch
// recipes (D18): the money path from ingredients to the prep item's cost.
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { ProductionService } from './production.service';
import {
  createFakeStockDb,
  matches,
  type FakeInventoryItem,
} from '../../../test/helpers/fake-stock-db';

const D = (v: unknown) => new Prisma.Decimal(v as string);
const MANAGER = { userId: 'u-m', name: 'Asha', role: 'manager' };
const STAFF = { userId: 'u-s', name: 'Sam', role: 'staff' };

interface StoredLine {
  inventoryItemId: string;
  qty: string;
  unit: string;
  qtyBase: string;
  yieldPctOverride: string | null;
  sortOrder: number;
}
interface StoredRecipe {
  id: string;
  restaurantId: string;
  ownerType: string;
  inventoryItemId: string | null;
  menuItemId: string | null;
  optionId: string | null;
  mode: string;
  yieldBase: string | null;
  version: number;
  needsReview: boolean;
  lines: StoredLine[];
}

const unique = () =>
  new Prisma.PrismaClientKnownRequestError('unique', {
    code: 'P2002',
    clientVersion: 'test',
  });

function setup(
  opts: {
    items?: FakeInventoryItem[];
    recipes?: Array<Partial<StoredRecipe> & { inventoryItemId: string }>;
    settings?: unknown;
  } = {},
) {
  const items: FakeInventoryItem[] = opts.items ?? [
    {
      id: 'gravy',
      restaurantId: 'r-1',
      kind: 'prep',
      baseUnit: 'ml',
      displayUnit: 'l',
      stockBase: '0',
      avgCostBase: '0',
    },
    {
      id: 'tomato',
      restaurantId: 'r-1',
      stockBase: '10000',
      avgCostBase: '0.10',
    },
    {
      id: 'cream',
      restaurantId: 'r-1',
      baseUnit: 'ml',
      displayUnit: 'l',
      stockBase: '3000',
      avgCostBase: '0.24',
    },
  ];
  const db = createFakeStockDb({
    items,
    restaurants: [
      {
        id: 'r-1',
        enabledFeatures: ['inventory'],
        settings: opts.settings ?? {},
      },
    ],
  });
  const c = db.client;
  const origFindFirst = c.inventoryItem.findFirst;

  // Recipes: an in-memory store with the prep-recipe shape the service reads.
  let seq = 0;
  const recipes: StoredRecipe[] = (
    opts.recipes ?? [
      {
        inventoryItemId: 'gravy',
        yieldBase: '5000',
        lines: [
          {
            inventoryItemId: 'tomato',
            qty: '4000',
            unit: 'g',
            qtyBase: '4000',
            yieldPctOverride: null,
            sortOrder: 0,
          },
          {
            inventoryItemId: 'cream',
            qty: '1000',
            unit: 'ml',
            qtyBase: '1000',
            yieldPctOverride: null,
            sortOrder: 1,
          },
        ],
      },
    ]
  ).map((r) => ({
    id: `rec-${++seq}`,
    restaurantId: 'r-1',
    ownerType: 'prep_item',
    menuItemId: null,
    optionId: null,
    mode: 'base',
    yieldBase: null,
    version: 1,
    needsReview: false,
    lines: [],
    ...r,
  }));

  const loaded = async (r: StoredRecipe) => {
    const rows = await Promise.all(
      r.lines.map(async (l, i) => ({
        id: `${r.id}-l${i}`,
        recipeId: r.id,
        restaurantId: r.restaurantId,
        inventoryItemId: l.inventoryItemId,
        qty: D(l.qty),
        unit: l.unit,
        qtyBase: D(l.qtyBase),
        yieldPctOverride: l.yieldPctOverride ? D(l.yieldPctOverride) : null,
        sortOrder: l.sortOrder,
        inventoryItem: await origFindFirst({
          where: { id: l.inventoryItemId, restaurantId: r.restaurantId },
        }),
      })),
    );
    return {
      ...r,
      yieldBase: r.yieldBase != null ? D(r.yieldBase) : null,
      scaleFactor: null,
      stopWhenOut: true,
      updatedAt: new Date(),
      lines: rows.sort((a, b) => a.sortOrder - b.sortOrder),
    };
  };

  c.recipe = {
    findFirst: jest.fn(async ({ where }: any) => {
      const r = recipes.find((x) => matches(x as any, where));
      return r ? loaded(r) : null;
    }),
    findMany: jest.fn(async () => []),
    update: jest.fn(async ({ where, data }: any) => {
      const r = recipes.find((x) => x.id === where.id)!;
      if (data.yieldBase !== undefined) r.yieldBase = data.yieldBase;
      if (data.version?.increment) r.version += data.version.increment;
      if (data.needsReview !== undefined) r.needsReview = data.needsReview;
      return { ...r };
    }),
    create: jest.fn(async ({ data }: any) => {
      const r: StoredRecipe = {
        id: `rec-${++seq}`,
        version: 1,
        needsReview: false,
        lines: [],
        ...data,
      };
      recipes.push(r);
      return { ...r };
    }),
    deleteMany: jest.fn(async ({ where }: any) => {
      const before = recipes.length;
      for (let i = recipes.length - 1; i >= 0; i--) {
        if (matches(recipes[i] as any, where)) recipes.splice(i, 1);
      }
      return { count: before - recipes.length };
    }),
  };
  c.recipeLine = {
    findMany: jest.fn(async ({ where }: any) => {
      // The cycle walk: lines of this tenant's prep recipes for some items.
      const owners: string[] = where.recipe?.inventoryItemId?.in ?? [];
      return recipes
        .filter(
          (r) =>
            r.restaurantId === where.restaurantId &&
            r.ownerType === 'prep_item' &&
            r.inventoryItemId &&
            owners.includes(r.inventoryItemId),
        )
        .flatMap((r) =>
          r.lines.map((l) => ({ inventoryItemId: l.inventoryItemId })),
        );
    }),
    deleteMany: jest.fn(async ({ where }: any) => {
      const r = recipes.find((x) => x.id === where.recipeId);
      if (r) r.lines = [];
      return { count: 1 };
    }),
    createMany: jest.fn(async ({ data }: any) => {
      for (const d of data) {
        const r = recipes.find((x) => x.id === d.recipeId)!;
        r.lines.push({
          inventoryItemId: d.inventoryItemId,
          qty: d.qty,
          unit: d.unit,
          qtyBase: d.qtyBase,
          yieldPctOverride: d.yieldPctOverride,
          sortOrder: d.sortOrder,
        });
      }
      return { count: data.length };
    }),
  };

  // Production batches.
  const batches: Array<Record<string, any>> = [];
  const batchRow = async (b: Record<string, any>) => ({
    ...b,
    batches: D(b.batches),
    plannedYieldBase: D(b.plannedYieldBase),
    actualYieldBase: D(b.actualYieldBase),
    yieldVariancePct: D(b.yieldVariancePct),
    ingredientsValue: D(b.ingredientsValue),
    unitCostBase: D(b.unitCostBase),
    producedAt: new Date('2026-10-16T10:00:00Z'),
    prepItem: await origFindFirst({
      where: { id: b.prepItemId, restaurantId: b.restaurantId },
    }),
  });
  c.productionBatch = {
    create: jest.fn(async ({ data }: any) => {
      if (
        data.idempotencyKey &&
        batches.some(
          (b) =>
            b.restaurantId === data.restaurantId &&
            b.idempotencyKey === data.idempotencyKey,
        )
      ) {
        throw unique();
      }
      batches.push({ ...data });
      return { ...data };
    }),
    findFirst: jest.fn(async ({ where }: any) => {
      const b = batches.find((x) => matches(x, where));
      return b ? batchRow(b) : null;
    }),
    findMany: jest.fn(async ({ where }: any) =>
      Promise.all(batches.filter((x) => matches(x, where)).map(batchRow)),
    ),
    count: jest.fn(
      async ({ where }: any) => batches.filter((x) => matches(x, where)).length,
    ),
  };

  const inventory = {
    getItem: jest.fn(async (_r: string, id: string) => ({
      id,
      stockBase: db.stockOf(id),
    })),
    findAll: jest.fn(async () => ({ items: [], total: 0 })),
  };
  const availability = { recompute: jest.fn().mockResolvedValue([]) };
  const events = { emit: jest.fn() };
  const service = new ProductionService(
    c,
    inventory as never,
    availability as never,
    events as never,
  );
  return { db, c, service, recipes, batches, inventory, availability };
}

/** The ids the batch locked, from its `SELECT … FOR UPDATE`. */
function lockedIds(c: any): string[] {
  const call = c.$queryRaw.mock.calls.find((args: any[]) =>
    (Array.isArray(args[0]) ? args[0] : args[0].strings)
      .join('?')
      .includes('FOR UPDATE'),
  );
  if (!call) return [];
  const join = call.slice(1).find((v: any) => v && Array.isArray(v.values));
  return join.values as string[];
}

describe('ProductionService.produce (§5.8, §9.3 E)', () => {
  it('example E: 4,700 ml of a 5,000 ml batch without a note is a 422; nothing moves', async () => {
    const t = setup();
    await expect(
      t.service.produce(
        'r-1',
        'gravy',
        { batches: 1, actualYield: 4.7, actualYieldUnit: 'l' },
        MANAGER,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'PRODUCTION_NOTE_REQUIRED',
        details: { variancePct: '-6.00' },
      },
    });
    expect(t.db.ledger).toHaveLength(0);
    expect(t.batches).toHaveLength(0);
  });

  it('example E with a note: ingredients out at their average, gravy in at ₹640 ÷ 4,700 ml', async () => {
    const t = setup();
    const r = await t.service.produce(
      'r-1',
      'gravy',
      {
        batches: 1,
        actualYield: 4.7,
        actualYieldUnit: 'l',
        note: 'Reduced longer',
      },
      MANAGER,
    );
    expect(t.db.stockOf('gravy')).toBe('4700.000');
    expect(t.db.stockOf('tomato')).toBe('6000.000');
    expect(t.db.stockOf('cream')).toBe('2000.000');
    expect(t.db.avgOf('gravy')).toBe('0.136170');

    const outs = t.db.ledger.filter((l) => l.kind === 'production_out');
    expect(outs.map((o) => [o.inventoryItemId, o.qtyBase, o.value])).toEqual(
      expect.arrayContaining([
        ['tomato', '-4000.000', '-400.00'],
        ['cream', '-1000.000', '-240.00'],
      ]),
    );
    const inn = t.db.ledger.find((l) => l.kind === 'production_in')!;
    expect(inn).toMatchObject({
      inventoryItemId: 'gravy',
      qtyBase: '4700.000',
      unitCostBase: '0.136170',
      sourceType: 'production',
      withinTolerance: false,
      reason: 'Reduced longer',
    });
    expect(outs.every((o) => o.sourceId === inn.sourceId)).toBe(true);

    expect(t.batches[0]).toMatchObject({
      prepItemId: 'gravy',
      plannedYieldBase: '5000.000',
      actualYieldBase: '4700.000',
      yieldVariancePct: '-6.00',
      ingredientsValue: '640.00',
      unitCostBase: '0.136170',
      note: 'Reduced longer',
      recipeVersion: 1,
    });
    expect(r.batch).toMatchObject({
      ingredientsValue: '640.00',
      unitCostBase: '0.136170',
      outsideTolerance: true,
      yieldVariancePct: '-6.00',
    });
  });

  it('blends into the prep item’s weighted average', async () => {
    // 1,000 ml at ₹0.12 + 4,700 ml at ₹0.136170 → ₹0.133333/ml.
    const items = setup({
      items: [
        {
          id: 'gravy',
          restaurantId: 'r-1',
          kind: 'prep',
          baseUnit: 'ml',
          displayUnit: 'l',
          stockBase: '1000',
          avgCostBase: '0.12',
        },
        {
          id: 'tomato',
          restaurantId: 'r-1',
          stockBase: '10000',
          avgCostBase: '0.10',
        },
        {
          id: 'cream',
          restaurantId: 'r-1',
          baseUnit: 'ml',
          displayUnit: 'l',
          stockBase: '3000',
          avgCostBase: '0.24',
        },
      ],
    });
    await items.service.produce(
      'r-1',
      'gravy',
      {
        batches: 1,
        actualYield: 4700,
        actualYieldUnit: 'ml',
        note: 'Reduced longer',
      },
      MANAGER,
    );
    expect(items.db.avgOf('gravy')).toBe('0.133333');
    expect(items.db.stockOf('gravy')).toBe('5700.000');
  });

  it('default actual yield is the planned yield: no note needed, within tolerance', async () => {
    const t = setup();
    await t.service.produce('r-1', 'gravy', { batches: 2 }, MANAGER);
    expect(t.db.stockOf('gravy')).toBe('10000.000');
    expect(t.db.stockOf('tomato')).toBe('2000.000');
    expect(t.db.avgOf('gravy')).toBe('0.128000');
    expect(t.batches[0]).toMatchObject({
      batches: '2.000',
      plannedYieldBase: '10000.000',
      yieldVariancePct: '0.00',
      ingredientsValue: '1280.00',
    });
  });

  it('±5 % is still within: 4,750 ml needs no note', async () => {
    const t = setup();
    await t.service.produce(
      'r-1',
      'gravy',
      { batches: 1, actualYield: 4750, actualYieldUnit: 'ml' },
      MANAGER,
    );
    expect(t.db.stockOf('gravy')).toBe('4750.000');
    expect(t.batches[0].yieldVariancePct).toBe('-5.00');
  });

  it('uses the business prep-yield tolerance from settings', async () => {
    const t = setup({ settings: { inventory: { prepYieldTolerancePct: 10 } } });
    await t.service.produce(
      'r-1',
      'gravy',
      { batches: 1, actualYield: 4.6, actualYieldUnit: 'l' },
      MANAGER,
    );
    expect(t.db.stockOf('gravy')).toBe('4600.000');
  });

  it('gross by yield × batches, rounded per row (onion at 90 %)', async () => {
    const t = setup({
      items: [
        {
          id: 'paste',
          restaurantId: 'r-1',
          kind: 'prep',
          stockBase: '0',
          avgCostBase: '0',
        },
        {
          id: 'onion',
          restaurantId: 'r-1',
          stockBase: '10000',
          avgCostBase: '0.04',
          yieldPct: '90',
        },
      ],
      recipes: [
        {
          inventoryItemId: 'paste',
          yieldBase: '800',
          lines: [
            {
              inventoryItemId: 'onion',
              qty: '1000',
              unit: 'g',
              qtyBase: '1000',
              yieldPctOverride: null,
              sortOrder: 0,
            },
          ],
        },
      ],
    });
    await t.service.produce('r-1', 'paste', { batches: 1.5 }, MANAGER);
    // 1,000 g usable ÷ 0.9 × 1.5 = 1,666.667 g from stock.
    expect(t.db.stockOf('onion')).toBe('8333.333');
    expect(t.db.stockOf('paste')).toBe('1200.000');
    // 1,666.667 g × ₹0.04 = ₹66.67 over 1,200 g.
    expect(t.batches[0].ingredientsValue).toBe('66.67');
    expect(t.db.avgOf('paste')).toBe('0.055558');
  });

  it('an untracked ingredient (water) is costed but never moved', async () => {
    const t = setup({
      items: [
        {
          id: 'stock',
          restaurantId: 'r-1',
          kind: 'prep',
          baseUnit: 'ml',
          displayUnit: 'l',
          stockBase: '0',
          avgCostBase: '0',
        },
        {
          id: 'water',
          restaurantId: 'r-1',
          baseUnit: 'ml',
          displayUnit: 'l',
          stockBase: '0',
          avgCostBase: '0.001',
          trackStock: false,
        },
        {
          id: 'bones',
          restaurantId: 'r-1',
          stockBase: '5000',
          avgCostBase: '0.05',
        },
      ],
      recipes: [
        {
          inventoryItemId: 'stock',
          yieldBase: '4000',
          lines: [
            {
              inventoryItemId: 'water',
              qty: '5000',
              unit: 'ml',
              qtyBase: '5000',
              yieldPctOverride: null,
              sortOrder: 0,
            },
            {
              inventoryItemId: 'bones',
              qty: '2000',
              unit: 'g',
              qtyBase: '2000',
              yieldPctOverride: null,
              sortOrder: 1,
            },
          ],
        },
      ],
    });
    await t.service.produce('r-1', 'stock', { batches: 1 }, MANAGER);
    expect(t.db.stockOf('water')).toBe('0.000');
    expect(t.db.ledger.some((l) => l.inventoryItemId === 'water')).toBe(false);
    // ₹5.00 water + ₹100.00 bones.
    expect(t.batches[0].ingredientsValue).toBe('105.00');
  });

  it('an ingredient may go below zero (the shelf may be right, D4)', async () => {
    const t = setup();
    t.db.setStock('tomato', '100');
    await t.service.produce('r-1', 'gravy', { batches: 1 }, MANAGER);
    expect(t.db.stockOf('tomato')).toBe('-3900.000');
    expect(t.db.stockOf('gravy')).toBe('5000.000');
  });

  it('locks the prep item and every ingredient in id order', async () => {
    const t = setup();
    await t.service.produce('r-1', 'gravy', { batches: 1 }, MANAGER);
    expect(lockedIds(t.c)).toEqual(['cream', 'gravy', 'tomato']);
    // The ledger's deltas run in id order too (V-03).
    expect(t.db.updateOrder).toEqual(['cream', 'gravy', 'tomato']);
  });

  it('no recipe → 422 PREP_RECIPE_MISSING', async () => {
    const t = setup({ recipes: [] });
    await expect(
      t.service.produce('r-1', 'gravy', { batches: 1 }, MANAGER),
    ).rejects.toMatchObject({ response: { code: 'PREP_RECIPE_MISSING' } });
    expect(t.db.ledger).toHaveLength(0);
  });

  it('a raw item can’t be produced → 422', async () => {
    const t = setup();
    await expect(
      t.service.produce('r-1', 'tomato', { batches: 1 }, MANAGER),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'PREP_RECIPE_MISSING', details: { kind: 'raw' } },
    });
  });

  it('an untracked prep item → 422 STOCK_UNTRACKED', async () => {
    const t = setup({
      items: [
        {
          id: 'gravy',
          restaurantId: 'r-1',
          kind: 'prep',
          baseUnit: 'ml',
          displayUnit: 'l',
          stockBase: '0',
          trackStock: false,
        },
        {
          id: 'tomato',
          restaurantId: 'r-1',
          stockBase: '10000',
          avgCostBase: '0.10',
        },
        { id: 'cream', restaurantId: 'r-1', baseUnit: 'ml', stockBase: '3000' },
      ],
    });
    await expect(
      t.service.produce('r-1', 'gravy', { batches: 1 }, MANAGER),
    ).rejects.toMatchObject({ response: { code: 'STOCK_UNTRACKED' } });
  });

  it('another tenant’s prep item is not found', async () => {
    const t = setup();
    await expect(
      t.service.produce('r-2', 'gravy', { batches: 1 }, MANAGER),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('a retry with the same key replays the first batch; nothing moves twice', async () => {
    const t = setup();
    const body = { batches: 1, idempotencyKey: 'prod-1' };
    await t.service.produce('r-1', 'gravy', body, MANAGER);
    const again = await t.service.produce('r-1', 'gravy', body, MANAGER);
    expect(again.idempotentReplay).toBe(true);
    expect(again.batch.id).toBe(t.batches[0].id);
    expect(t.batches).toHaveLength(1);
    expect(t.db.stockOf('gravy')).toBe('5000.000');
    expect(t.db.ledger.filter((l) => l.kind === 'production_in')).toHaveLength(
      1,
    );
  });

  it('the same key with another body is a 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const t = setup();
    await t.service.produce(
      'r-1',
      'gravy',
      { batches: 1, idempotencyKey: 'prod-1' },
      MANAGER,
    );
    await expect(
      t.service.produce(
        'r-1',
        'gravy',
        { batches: 2, idempotencyKey: 'prod-1' },
        MANAGER,
      ),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
    expect(t.db.stockOf('gravy')).toBe('5000.000');
  });

  it('STAFF can produce but see no costs', async () => {
    const t = setup();
    const r = await t.service.produce('r-1', 'gravy', { batches: 1 }, STAFF);
    expect(t.db.stockOf('gravy')).toBe('5000.000');
    expect(r.batch).not.toHaveProperty('ingredientsValue');
    expect(r.batch).not.toHaveProperty('unitCostBase');
  });
});

describe('ProductionService prep recipes (D18)', () => {
  const line = (inventoryItemId: string, qty: number, unit: string) => ({
    inventoryItemId,
    qty,
    unit,
  });

  it('converts units on write: 4 kg → 4,000 g; a 5 L batch → 5,000 ml', async () => {
    const t = setup({ recipes: [] });
    const r = await t.service.saveRecipe(
      'r-1',
      'gravy',
      {
        yieldQty: 5,
        yieldUnit: 'l',
        lines: [line('tomato', 4, 'kg'), line('cream', 1, 'l')],
      },
      MANAGER,
    );
    expect(t.recipes[0]).toMatchObject({
      ownerType: 'prep_item',
      inventoryItemId: 'gravy',
      yieldBase: '5000.000',
      version: 1,
    });
    expect(
      t.recipes[0].lines.map((l) => [l.inventoryItemId, l.qtyBase]),
    ).toEqual([
      ['tomato', '4000.000'],
      ['cream', '1000.000'],
    ]);
    expect(r).toMatchObject({
      yieldBase: '5000.000',
      batchCost: '640.00',
      plannedUnitCostBase: '0.128000',
    });
    expect(r!.lines[0]).toMatchObject({
      grossBase: '4000.000',
      lineCost: '400.00',
    });
  });

  it('an unchanged save keeps the version; a changed one bumps it', async () => {
    const t = setup({ recipes: [] });
    const dto = {
      yieldQty: 5,
      yieldUnit: 'l',
      lines: [line('tomato', 4000, 'g'), line('cream', 1000, 'ml')],
    };
    await t.service.saveRecipe('r-1', 'gravy', dto, MANAGER);
    await t.service.saveRecipe('r-1', 'gravy', dto, MANAGER);
    expect(t.recipes[0].version).toBe(1);
    expect(t.c.recipe.update).not.toHaveBeenCalled();
    await t.service.saveRecipe(
      'r-1',
      'gravy',
      { ...dto, lines: [line('tomato', 4500, 'g'), line('cream', 1000, 'ml')] },
      MANAGER,
    );
    expect(t.recipes[0].version).toBe(2);
    expect(t.recipes[0].lines[0].qtyBase).toBe('4500.000');
    // A new yield alone is a change too.
    await t.service.saveRecipe(
      'r-1',
      'gravy',
      {
        ...dto,
        yieldQty: 6,
        lines: [line('tomato', 4500, 'g'), line('cream', 1000, 'ml')],
      },
      MANAGER,
    );
    expect(t.recipes[0].version).toBe(3);
  });

  it('empty lines remove the recipe', async () => {
    const t = setup();
    const r = await t.service.saveRecipe(
      'r-1',
      'gravy',
      { yieldQty: 5, yieldUnit: 'l', lines: [] },
      MANAGER,
    );
    expect(r).toBeNull();
    expect(t.recipes).toHaveLength(0);
  });

  it('a prep item can’t use itself → 422 RECIPE_CYCLE', async () => {
    const t = setup({ recipes: [] });
    await expect(
      t.service.saveRecipe(
        'r-1',
        'gravy',
        { yieldQty: 5, yieldUnit: 'l', lines: [line('gravy', 1, 'l')] },
        MANAGER,
      ),
    ).rejects.toMatchObject({ response: { code: 'RECIPE_CYCLE' } });
  });

  it('A uses B, B can’t use A → 422 RECIPE_CYCLE', async () => {
    const t = setup({
      items: [
        { id: 'a', restaurantId: 'r-1', kind: 'prep', stockBase: '0' },
        { id: 'b', restaurantId: 'r-1', kind: 'prep', stockBase: '0' },
      ],
      recipes: [
        {
          inventoryItemId: 'a',
          yieldBase: '1000',
          lines: [
            {
              inventoryItemId: 'b',
              qty: '500',
              unit: 'g',
              qtyBase: '500',
              yieldPctOverride: null,
              sortOrder: 0,
            },
          ],
        },
      ],
    });
    await expect(
      t.service.saveRecipe(
        'r-1',
        'b',
        { yieldQty: 1, yieldUnit: 'kg', lines: [line('a', 100, 'g')] },
        MANAGER,
      ),
    ).rejects.toMatchObject({ response: { code: 'RECIPE_CYCLE' } });
    expect(t.recipes.filter((r) => r.inventoryItemId === 'b')).toHaveLength(0);
  });

  it('the same ingredient twice → 422 RECIPE_INGREDIENT_INVALID', async () => {
    const t = setup({ recipes: [] });
    await expect(
      t.service.saveRecipe(
        'r-1',
        'gravy',
        {
          yieldQty: 5,
          yieldUnit: 'l',
          lines: [line('tomato', 1, 'kg'), line('tomato', 2, 'kg')],
        },
        MANAGER,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'RECIPE_INGREDIENT_INVALID',
        details: { lineIndex: 1, reason: 'duplicate' },
      },
    });
  });

  it('another tenant’s or an archived ingredient → 422 RECIPE_INGREDIENT_INVALID', async () => {
    const t = setup({
      items: [
        {
          id: 'gravy',
          restaurantId: 'r-1',
          kind: 'prep',
          baseUnit: 'ml',
          displayUnit: 'l',
          stockBase: '0',
        },
        { id: 'foreign', restaurantId: 'r-2', stockBase: '1000' },
        { id: 'old', restaurantId: 'r-1', stockBase: '1000', isActive: false },
      ],
      recipes: [],
    });
    for (const id of ['foreign', 'old']) {
      await expect(
        t.service.saveRecipe(
          'r-1',
          'gravy',
          { yieldQty: 5, yieldUnit: 'l', lines: [line(id, 1, 'kg')] },
          MANAGER,
        ),
      ).rejects.toMatchObject({
        response: {
          code: 'RECIPE_INGREDIENT_INVALID',
          details: { lineIndex: 0, inventoryItemId: id },
        },
      });
    }
    expect(t.recipes).toHaveLength(0);
  });

  it('a unit outside the ingredient’s family → 422 UNIT_INCOMPATIBLE', async () => {
    const t = setup({ recipes: [] });
    await expect(
      t.service.saveRecipe(
        'r-1',
        'gravy',
        { yieldQty: 5, yieldUnit: 'l', lines: [line('tomato', 1, 'ml')] },
        MANAGER,
      ),
    ).rejects.toMatchObject({ response: { code: 'UNIT_INCOMPATIBLE' } });
  });

  it('getRecipe hides line and batch costs for STAFF', async () => {
    const t = setup();
    const r = await t.service.getRecipe('r-1', 'gravy', false);
    expect(r).not.toHaveProperty('batchCost');
    expect(r).not.toHaveProperty('plannedUnitCostBase');
    expect(r!.lines.every((l) => !('lineCost' in l))).toBe(true);
    expect(r!.lines[0]).toMatchObject({
      stockBase: '10000.000',
      qtyBase: '4000.000',
    });
  });

  it('saveRecipe as STAFF role returns the recipe without costs', async () => {
    const t = setup();
    const r = await t.service.saveRecipe(
      'r-1',
      'gravy',
      {
        yieldQty: 5,
        yieldUnit: 'l',
        lines: [line('tomato', 4000, 'g'), line('cream', 1000, 'ml')],
      },
      STAFF,
    );
    expect(r).not.toHaveProperty('batchCost');
  });
});
