// Reorder suggestions from recipe usage (BE-INV-30): the dishes come from
// recipe_lines and are named from the menu blob (never "Unknown"), usage is
// the ledger's sale + sale_reversal rows over 14 days, and every quantity is
// in the item's display unit. F-12: the rate is over the days actually
// observed (the stock screens' rule), never a fixed 14.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));

import { Prisma } from '@prisma/client';
import { daysOfCover } from '@ocopus/domain';
import { isCatalogScoped } from 'src/modules/catalog';
import { PredictionService } from './prediction.service';
import {
  isCatalogRead,
  withStaleCatalogReads,
} from '../../../../test/helpers/fake-catalog-raw';

const D = (v: string) => new Prisma.Decimal(v);
const NOW = new Date('2026-10-09T10:00:00Z');

const item = (
  id: string,
  displayUnit: string,
  stockBase: string,
  parBase: string,
) => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  sku: `SKU-${id}`,
  displayUnit,
  stockBase: D(stockBase),
  parBase: D(parBase),
});

const DAY = 86_400_000;
/** Net ledger usage, first sale `daysAgo` days before NOW (default: the whole window). */
const usage = (inventoryItemId: string, qtyBase: string, daysAgo = 14) => ({
  inventoryItemId,
  _sum: { qtyBase: D(qtyBase) },
  _min: { performedAt: new Date(NOW.getTime() - daysAgo * DAY) },
});

function setup() {
  const prisma = {
    recipeLine: {
      findMany: jest.fn().mockResolvedValue([
        {
          inventoryItemId: 'flour',
          recipe: { menuItemId: 'm-paratha', ownerType: 'catalog_item' },
        },
        {
          inventoryItemId: 'flour',
          recipe: { menuItemId: 'm-naan', ownerType: 'catalog_item' },
        },
        // Two recipes for one dish (base + option): named once.
        {
          inventoryItemId: 'flour',
          recipe: { menuItemId: 'm-naan', ownerType: 'catalog_option' },
        },
        // A prep recipe has no dish; a dish gone from the menu has no name.
        {
          inventoryItemId: 'flour',
          recipe: { menuItemId: null, ownerType: 'prep_item' },
        },
        {
          inventoryItemId: 'flour',
          recipe: { menuItemId: 'm-gone', ownerType: 'catalog_item' },
        },
        {
          inventoryItemId: 'cans',
          recipe: { menuItemId: 'm-coke', ownerType: 'catalog_item' },
        },
        {
          inventoryItemId: 'milk',
          recipe: { menuItemId: 'm-chai', ownerType: 'catalog_item' },
        },
        {
          inventoryItemId: 'sugar',
          recipe: { menuItemId: 'm-chai', ownerType: 'catalog_item' },
        },
      ]),
    },
    inventoryItem: {
      findMany: jest.fn().mockResolvedValue([
        // 5 kg on hand, par 2 kg.
        item('flour', 'kg', '5000', '2000'),
        // 3 cans, par 24.
        item('cans', 'piece', '3', '24'),
        // 100 L of milk: 100 days at 1 L/day, above par.
        item('milk', 'L', '100000', '0'),
        // Not used in 14 days.
        item('sugar', 'kg', '100', '1000'),
      ]),
    },
    stockTransaction: {
      groupBy: jest.fn().mockResolvedValue([
        // −15 kg sold, +1 kg returned → 14 kg used over 14 days.
        usage('flour', '-14000'),
        usage('cans', '-28'),
        usage('milk', '-14000'),
      ]),
    },
    catalogHead: {
      findFirst: jest.fn().mockResolvedValue({
        categories: {
          items: [
            { id: 'm-paratha', name: 'Paratha' },
            { id: 'm-naan', name: 'Butter naan' },
            { id: 'm-coke', name: 'Coke can' },
            { id: 'm-chai', name: 'Masala chai' },
          ],
          categories: [],
        },
      }),
    },
  };
  // CAT-6: the dish names come from one catalog statement; this fake
  // answers it as the reader answers stale rows (the copy above). The rows
  // path is the catalog-analytics-reads e2e on pos_test.
  withStaleCatalogReads(prisma);
  const service = new PredictionService(prisma as any);
  return {
    service,
    prisma: prisma as typeof prisma & { $queryRaw: jest.Mock },
  };
}

beforeEach(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'],
  });
});
afterEach(() => jest.useRealTimers());

describe('PredictionService.getReorderSuggestions (BE-INV-30)', () => {
  it('reads usage from sale + sale_reversal ledger rows over 14 days, tenant scoped', async () => {
    const { service, prisma } = setup();
    await service.getReorderSuggestions('r-1');
    expect(prisma.recipeLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ businessId: 'r-1' }),
      }),
    );
    expect(prisma.stockTransaction.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['inventoryItemId'],
        where: {
          businessId: 'r-1',
          inventoryItemId: { in: ['flour', 'cans', 'milk', 'sugar'] },
          kind: { in: ['sale', 'sale_reversal'] },
          performedAt: { gte: new Date('2026-09-25T10:00:00Z') },
        },
        _sum: { qtyBase: true },
        _min: { performedAt: true },
      }),
    );
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessId: 'r-1',
          id: { in: ['flour', 'cans', 'milk', 'sugar'] },
        },
      }),
    );
    // One catalog read, scoped to the business, naming the recipes' dishes.
    const reads = prisma.$queryRaw.mock.calls
      .map(([q]) => q as Prisma.Sql)
      .filter(isCatalogRead);
    expect(reads).toHaveLength(1);
    expect(isCatalogScoped(reads[0], 'r-1')).toBe(true);
    expect(reads[0].values).toContainEqual(
      expect.arrayContaining(['m-paratha', 'm-naan', 'm-gone', 'm-chai']),
    );
  });

  it('kg item, 14 days × 1,000 g/day → 1 kg/day; quantities in kg; dishes named from the menu', async () => {
    const { service } = setup();
    const out = await service.getReorderSuggestions('r-1');
    const flour = out.find((s) => s.inventoryItemId === 'flour')!;
    expect(flour).toEqual({
      inventoryItemId: 'flour',
      name: 'Flour',
      sku: 'SKU-flour',
      unit: 'kg',
      currentStock: 5,
      minimumStock: 2,
      basis: 'days',
      avgDailyConsumption: 1,
      estimatedDaysRemaining: 5,
      // 14 days above par: 2 + 14 − 5 = 11 kg.
      suggestedOrderQuantity: 11,
      linkedMenuItems: ['Butter naan', 'Paratha'],
    });
    expect(out.flatMap((s) => s.linkedMenuItems)).not.toContain('Unknown');
  });

  it('pieces: 2 cans/day with 3 left → 1.5 days, order 24 + 28 − 3 = 49; most urgent first', async () => {
    const { service } = setup();
    const out = await service.getReorderSuggestions('r-1');
    expect(out.map((s) => s.inventoryItemId)).toEqual(['cans', 'flour']);
    expect(out[0]).toMatchObject({
      unit: 'piece',
      currentStock: 3,
      minimumStock: 24,
      avgDailyConsumption: 2,
      estimatedDaysRemaining: 1.5,
      suggestedOrderQuantity: 49,
      linkedMenuItems: ['Coke can'],
    });
  });

  it('skips items with no usage (sugar, below par but unused) and items with plenty (milk)', async () => {
    const { service } = setup();
    const ids = (await service.getReorderSuggestions('r-1')).map(
      (s) => s.inventoryItemId,
    );
    expect(ids).not.toContain('sugar');
    expect(ids).not.toContain('milk');
  });

  it('net returns ≥ sales (usage ≤ 0) is no usage', async () => {
    const { service, prisma } = setup();
    prisma.stockTransaction.groupBy.mockResolvedValue([
      usage('flour', '500'),
      usage('cans', '0'),
    ]);
    await expect(service.getReorderSuggestions('r-1')).resolves.toEqual([]);
  });

  it('no recipe lines: no suggestions and no further reads', async () => {
    const { service, prisma } = setup();
    prisma.recipeLine.findMany.mockResolvedValue([]);
    await expect(service.getReorderSuggestions('r-1')).resolves.toEqual([]);
    expect(prisma.stockTransaction.groupBy).not.toHaveBeenCalled();
  });

  describe('observed days, as the stock screens (F-12)', () => {
    function withStock(
      rows: ReturnType<typeof item>[],
      used: ReturnType<typeof usage>[],
    ) {
      const ctx = setup();
      ctx.prisma.inventoryItem.findMany.mockResolvedValue(rows);
      ctx.prisma.stockTransaction.groupBy.mockResolvedValue(used);
      return ctx;
    }

    it('a new item: 4 kg over its first 5 days is 0.8 kg/day (not 4 ÷ 14), so 3 kg on hand is 3.7 days and it is suggested', async () => {
      const { service } = withStock(
        [item('paneer', 'kg', '3000', '1000')],
        [usage('paneer', '-4000', 5)],
      );
      const [paneer] = await service.getReorderSuggestions('r-1');
      expect(paneer).toMatchObject({
        inventoryItemId: 'paneer',
        basis: 'days',
        avgDailyConsumption: 0.8,
        estimatedDaysRemaining: 3.7,
        // 1 + 0.8 × 14 − 3 = 9.2 kg, rounded up.
        suggestedOrderQuantity: 10,
      });
      // The same figure the stock screens show.
      expect(paneer.estimatedDaysRemaining).toBe(
        (
          daysOfCover({ stock: 3000, used: 4000, observedDays: 5 }) as {
            days: number;
          }
        ).days,
      );
    });

    it('under 3 days of sales: no rate; a below-par item is topped up to par only', async () => {
      const { service } = withStock(
        [item('cream', 'L', '500', '1000')],
        [usage('cream', '-2000', 1)],
      );
      expect(await service.getReorderSuggestions('r-1')).toEqual([
        {
          inventoryItemId: 'cream',
          name: 'Cream',
          sku: 'SKU-cream',
          unit: 'L',
          currentStock: 0.5,
          minimumStock: 1,
          basis: 'short_history',
          avgDailyConsumption: null,
          estimatedDaysRemaining: null,
          // Par 1 L − 0.5 L, rounded up; no made-up 14 days of use on top.
          suggestedOrderQuantity: 1,
          linkedMenuItems: [],
        },
      ]);
    });

    it('under 3 days of sales and above par: nothing to suggest yet', async () => {
      const { service } = withStock(
        [item('ghee', 'kg', '1500', '1000')],
        [usage('ghee', '-3000', 2)],
      );
      await expect(service.getReorderSuggestions('r-1')).resolves.toEqual([]);
    });

    it('a short-history top-up comes after every item with a days figure', async () => {
      const { service } = withStock(
        [item('cream', 'L', '0', '1000'), item('paneer', 'kg', '3000', '1000')],
        [usage('cream', '-2000', 1), usage('paneer', '-4000', 5)],
      );
      const out = await service.getReorderSuggestions('r-1');
      expect(out.map((s) => [s.inventoryItemId, s.basis])).toEqual([
        ['paneer', 'days'],
        ['cream', 'short_history'],
      ]);
    });
  });
});
