/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
// CQ-25: HQ stock health counts par-level-only items as levels, judged low by
// the outlet's own rule (`stockStatusOf`), not only `auto_reorder_rules`.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/locks', () => ({
  CronLock: () => () => undefined,
}));
jest.mock('src/lib/franchise', () => ({
  ...jest.requireActual<object>('src/lib/franchise'),
  hqScope: jest.fn(),
}));

import { Prisma } from '@prisma/client';
import { hqScope } from 'src/lib/franchise';
import { stockStatusOf } from 'src/lib/inventory';
import {
  parHealthLine,
  ReplenishmentService,
  stockHealthOf,
} from './replenishment.service';

const D = (v: string | number) => new Prisma.Decimal(v);
const item = (o: Record<string, unknown> = {}) => ({
  id: 'i-1',
  name: 'Paneer',
  sku: 'PAN',
  stockBase: D(1500),
  parBase: D(2000),
  displayUnit: 'kg',
  baseUnit: 'g',
  units: [],
  ...o,
});

describe('parHealthLine (CQ-25)', () => {
  it('low when on hand is at or below par, shown in the display unit', () => {
    const l = parHealthLine(item());
    expect(l).toMatchObject({
      displayUnit: 'kg',
      onHand: '1.500',
      min: '2.000',
      max: null,
      low: true,
    });
  });

  it.each([
    ['above par', 2500, false],
    ['exactly par', 2000, true],
    ['out of stock', 0, true],
    ['negative (count needed)', -10, true],
  ])('%s follows stockStatusOf', (_l, stock, low) => {
    const l = parHealthLine(item({ stockBase: D(stock) }));
    expect(l.low).toBe(low);
    expect(stockStatusOf(stock, 2000) !== 'in_stock').toBe(low);
  });

  it('an unknown display unit falls back to the base unit, never dropped', () => {
    const l = parHealthLine(item({ displayUnit: 'crate' }));
    expect(l).toMatchObject({
      displayUnit: 'g',
      onHand: '1500.000',
      min: '2000.000',
    });
    expect(stockHealthOf([l]).low).toBe(1);
  });

  it('stockHealthOf uses the par verdict, not a rounded comparison', () => {
    // 1999.6 g vs par 2000 g: low on base units even though both show 2.000 kg.
    const below = parHealthLine(item({ stockBase: D('1999.600') }));
    expect(below.onHand).toBe('2.000');
    expect(stockHealthOf([below])).toMatchObject({ low: 1, over: 0 });
    const above = parHealthLine(
      item({ stockBase: D('2000.400'), parBase: D(2000) }),
    );
    expect(stockHealthOf([above])).toMatchObject({ low: 0, over: 0 });
  });
});

describe('ReplenishmentService.hqStockHealth with par levels (CQ-25)', () => {
  const NOW = new Date('2026-11-14T06:30:00Z');
  function make(pars: unknown[]) {
    (hqScope as jest.Mock).mockResolvedValue({
      outlets: [
        {
          businessId: 'b-1',
          name: 'Tandoor Tales Andheri',
          kind: 'store',
          coverage: 'covered',
          timeZone: 'Asia/Kolkata',
          joinedAt: new Date('2026-01-01T00:00:00Z'),
        },
      ],
      get reportable() {
        return this.outlets;
      },
    });
    const prisma: any = {
      $queryRaw: jest.fn(async () => [
        { business_id: 'b-1', items: 3, out: 0, inbound: 0 },
      ]),
      autoReorderRule: { findMany: jest.fn(async () => []) },
      inventoryItem: {
        findMany: jest.fn(async () =>
          pars.map((p: any) => ({ businessId: 'b-1', ...p })),
        ),
      },
    };
    return {
      service: new ReplenishmentService(prisma, {} as never, {} as never),
      prisma,
    };
  }

  it('an outlet with par levels and no rules has levels and flags low items', async () => {
    const { service, prisma } = make([
      item(),
      item({ id: 'i-2', name: 'Rice', sku: 'RICE', stockBase: D(9000) }),
    ]);
    const out = await service.hqStockHealth('f', 'u', {}, NOW);
    expect(out.outlets[0]).toMatchObject({
      rules: 0,
      levels: 2,
      low: 1,
      over: 0,
    });
    expect(out.outlets[0].lines).toEqual([
      expect.objectContaining({
        inventoryItemId: 'i-1',
        state: 'low',
        displayUnit: 'kg',
        onHand: '1.500',
        min: '2.000',
      }),
    ]);
    // Par-only items of the scope's outlets: active, tracked, par set, no enabled rule.
    expect(prisma.inventoryItem.findMany.mock.calls[0][0].where).toEqual({
      businessId: { in: ['b-1'] },
      isActive: true,
      trackStock: true,
      parBase: { gt: 0 },
      autoReorderRules: { none: { enabled: true } },
    });
  });

  it('no par and no rules: no levels', async () => {
    const { service } = make([]);
    const out = await service.hqStockHealth('f', 'u', {}, NOW);
    expect(out.outlets[0]).toMatchObject({ rules: 0, levels: 0, low: 0 });
  });
});
