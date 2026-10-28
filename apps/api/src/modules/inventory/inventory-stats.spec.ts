// UI-4b: the Stock page's figures (BE-INV-21 + the health bar, reorder
// levels and value by category). Money only for cost roles; every statement
// filters on the business; one aggregate plus one statement by category.
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { Prisma } from '@prisma/client';
import { InventoryService, statsDto } from './inventory.service';

const AGG = {
  total: 12,
  active: 10,
  tracked: 9,
  in_stock: 5,
  low: 2,
  out: 1,
  count_needed: 1,
  not_counted: 4,
  expiring: 0,
  with_par: 3,
  stock_value: new Prisma.Decimal('12345.60'),
};
const CATEGORIES = [
  { category: 'packaging', items: 2, value: new Prisma.Decimal('45.60') },
  { category: 'finished_goods', items: 7, value: new Prisma.Decimal('12300') },
  { category: 'other', items: 1, value: null },
];

function setup() {
  const calls: { sql: string; values: unknown[] }[] = [];
  const prisma = {
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ timezone: 'Asia/Kolkata', currency: 'INR' }),
    },
    restaurant: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ timezone: 'Asia/Kolkata', currency: 'INR' }),
    },
    $queryRaw: jest.fn((strings: readonly string[], ...values: unknown[]) => {
      const sql = strings.join('?');
      calls.push({ sql, values });
      return Promise.resolve(
        sql.includes('GROUP BY "category"') ? CATEGORIES : [AGG],
      );
    }),
  };
  const service = new InventoryService(
    prisma as never,
    { create: jest.fn() } as never,
    { recompute: jest.fn() } as never,
    { emit: jest.fn() } as never,
  );
  return { service, prisma, calls };
}

describe('InventoryService.getInventoryStats (UI-4b)', () => {
  it('returns the health parts and reorder levels for every role', async () => {
    const t = setup();
    const s = await t.service.getInventoryStats('b-1', false);
    expect(s).toMatchObject({
      totalItems: 12,
      activeItems: 10,
      trackedItems: 9,
      inStockCount: 5,
      lowStockCount: 2,
      outOfStockCount: 1,
      countNeededCount: 1,
      reorderLevelsSet: 3,
      categoryBreakdown: { packaging: 2, finished_goods: 7, other: 1 },
    });
    // The health parts add up to the tracked items.
    expect(
      s.inStockCount + s.lowStockCount + s.outOfStockCount + s.countNeededCount,
    ).toBe(s.trackedItems);
  });

  it('leaves every money field out for counts-only roles', async () => {
    const t = setup();
    const s = await t.service.getInventoryStats('b-1', false);
    expect(s).not.toHaveProperty('stockValue');
    expect(s).not.toHaveProperty('valueByCategory');
  });

  it('gives cost roles the value per category, largest first, as decimal strings', async () => {
    const t = setup();
    const s = await t.service.getInventoryStats('b-1', true);
    expect(s.stockValue).toBe('12345.60');
    expect(s.valueByCategory).toEqual([
      { category: 'finished_goods', items: 7, value: '12300.00' },
      { category: 'packaging', items: 2, value: '45.60' },
      { category: 'other', items: 1, value: '0.00' },
    ]);
  });

  it('runs two statements, each scoped to the business', async () => {
    const t = setup();
    await t.service.getInventoryStats('b-1', true);
    expect(t.calls).toHaveLength(2);
    for (const c of t.calls) {
      expect(c.sql).toContain('"business_id" = ?');
      expect(c.values).toContain('b-1');
    }
    expect(t.calls[0].sql).toContain('"stock_base" > "par_base"');
    expect(t.calls[0].sql).toContain('"par_base" > 0');
  });
});

describe('statsDto', () => {
  it('is all zero for a business with no items', () => {
    expect(statsDto(undefined, [], true)).toMatchObject({
      trackedItems: 0,
      inStockCount: 0,
      reorderLevelsSet: 0,
      stockValue: '0.00',
      valueByCategory: [],
    });
  });
});
