/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await -- hand-built async mocks are untyped */
/**
 * Owner home "Today" (NAT-08, native-apps-brief §2.2). The aggregates are
 * the reporting library's (proven against Postgres in
 * `src/lib/reporting/*.spec.ts`); this proves the composition: today is the
 * outlet's business day in its timezone, the money is in the outlet's
 * currency with other-currency rows reported as excluded (never summed in),
 * deltas compare with the same weekday cut at the same time, tables only
 * when the feature is on, and the route never serves STAFF or ACCOUNTANT.
 */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('./analytics.service', () => ({
  AnalyticsService: class AnalyticsService {},
  rangeDto: (r: any) => ({ from: r.from, to: r.to, timeZone: r.timeZone }),
  comparisonDto: (c: any) => ({
    mode: c.mode,
    from: c.previous.from,
    to: c.previous.to,
    cutoff: c.cutoff,
  }),
}));
const salesFigures = jest.fn();
jest.mock('src/lib/reporting', () => {
  const actual = jest.requireActual('src/lib/reporting');
  return {
    ...actual,
    salesFigures: (...a: unknown[]) => salesFigures(...a),
    orderCounts: jest.fn(async () => ({
      orders: 12,
      open: 3,
      completed: 8,
      cancelled: 1,
    })),
    // Placed value (unpaid orders included) must never reach the chart.
    placedOrdersByHour: jest.fn(async () =>
      Array.from({ length: 24 }, (_, hour) => ({
        hour,
        orders: hour === 13 ? 4 : 0,
        value: hour === 13 ? 99_999 : 0,
      })),
    ),
    // CQ-5 (RE-8): the chart's money is net sales by hour (the headline's rule).
    netSalesByHour: jest.fn(async (_p: unknown, q: any) =>
      Array.from({ length: 24 }, (_, hour) =>
        hour === 13
          ? q.window.start.getTime() < Date.parse('2026-10-10')
            ? 900
            : 1234
          : 0,
      ),
    ),
  };
});
jest.mock('./home.queries', () => ({
  ...jest.requireActual('./home.queries'),
  // The folded statement (perf PR 2) is proven against Postgres in
  // home-figures.spec.ts; failing here, the composition below runs on the
  // part-by-part fallback these mocks feed.
  homeFigures: jest.fn(async () => {
    throw new Error('fold not routed');
  }),
  liveOrders: jest.fn(async () => ({
    openOrders: 3,
    kitchenTickets: 2,
    oldestTicketAt: null,
  })),
  tradingHours: jest.fn(async () => ({ first: 9, last: 22 })),
}));

import 'reflect-metadata';
import { USER_ROLES } from '@ocopus/domain';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { PERMISSION_KEY } from 'src/lib/common/decorators/require-permission.decorator';
import { resolveAnalyticsRange } from 'src/lib/reporting';
import { OwnerHomeController } from './owner-home.controller';
import { OwnerHomeService } from './owner-home.service';

const TZ = 'America/New_York';
/** Wednesday 14 Oct 2026, 00:30 UTC = Tuesday 13 Oct, 20:30 in New York. */
const NOW = new Date('2026-10-14T00:30:00.000Z');

const figures = (
  net: number,
  bills: number,
  excluded = { count: 0, currencies: [] as string[] },
) => ({
  netSales: net,
  grossSales: net,
  refunds: 0,
  taxableValue: net,
  tax: 0,
  discounts: 0,
  serviceCharge: 0,
  bills,
  creditNotes: 0,
  averageBill: bills ? Math.round((net / bills) * 100) / 100 : null,
  invoiceTaxableValue: net,
  invoiceTax: 0,
  excluded,
});

function make(features: string[] = ['tables'], cache?: unknown) {
  const prisma: any = { order: { count: jest.fn(async () => 2) } };
  const analytics: any = {
    range: jest.fn(async (_id: string, query: any, now: Date) => ({
      ctx: { timeZone: TZ, currency: 'USD', enabledFeatures: features },
      range: resolveAnalyticsRange(query, TZ, now),
    })),
  };
  const tables: any = {
    getTableStats: jest.fn(async () => ({
      total: 10,
      occupied: 4,
      available: 6,
    })),
  };
  return {
    svc: new OwnerHomeService(prisma, analytics, tables, cache as any),
    prisma,
    analytics,
    tables,
  };
}

beforeEach(() => salesFigures.mockReset());

describe('OwnerHomeService.today', () => {
  it('uses the outlet’s business day in its timezone, its currency, and same-weekday deltas cut at now', async () => {
    salesFigures
      .mockResolvedValueOnce(
        figures(1500, 6, { count: 2, currencies: ['EUR'] }),
      )
      .mockResolvedValueOnce(figures(1000, 5));
    const { svc } = make();
    const t = await svc.today('r-1', NOW);

    // 20:30 on Tuesday in New York: still the 13th there, though UTC says the 14th.
    expect(t.range).toEqual({
      from: '2026-10-13',
      to: '2026-10-13',
      timeZone: TZ,
    });
    expect(t.currentHour).toBe(20);
    expect(t.currency).toBe('USD');
    expect(t.comparison).toMatchObject({
      mode: 'same_weekday',
      from: '2026-10-06',
    });

    // Both windows are queried in the business currency, scoped to this business.
    for (const call of salesFigures.mock.calls) {
      expect(call[1]).toMatchObject({ scope: 'r-1', currency: 'USD' });
    }
    const [current, previous] = salesFigures.mock.calls.map((c) => c[1].window);
    expect(current.end).toEqual(NOW);
    // Last Tuesday, up to the same time.
    expect(previous.end.getTime()).toBe(NOW.getTime() - 7 * 86_400_000);

    expect(t.netSales).toEqual({
      value: 1500,
      compare: { previous: 1000, change: 500, changePct: 50 },
    });
    expect(t.bills.value).toBe(6);
    expect(t.averageBill.value).toBe(250);
    // Other-currency rows are reported, never added in.
    expect(t.excluded).toEqual({ count: 2, currencies: ['EUR'] });
  });

  it('counts orders, open and waiting orders, occupied tables and the hour shape', async () => {
    salesFigures.mockResolvedValue(figures(0, 0));
    const { svc, prisma } = make();
    const t = await svc.today('r-1', NOW);
    expect(t.orders).toBe(12);
    expect(t.openOrders).toBe(3);
    expect(t.pendingOrders).toBe(2);
    expect(prisma.order.count).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        status: 'pending_approval',
        deletedAt: null,
      },
    });
    expect(t.tables).toEqual({ occupied: 4, total: 10 });
    expect(t.hours).toHaveLength(24);
    expect(t.hours[13]).toEqual({ hour: 13, value: 1234, previousValue: 900 });
    expect(t.tradingHours).toEqual({ first: 9, last: 22 });
    // No bills: no average and no average delta.
    expect(t.averageBill).toEqual({ value: null, compare: null });
  });

  it('skips tables when the business doesn’t use them', async () => {
    salesFigures.mockResolvedValue(figures(0, 0));
    const { svc, tables } = make([]);
    const t = await svc.today('r-1', NOW);
    expect(t.tables).toBeNull();
    expect(tables.getTableStats).not.toHaveBeenCalled();
  });
});

describe('OwnerHomeService.today - short cache (perf PR 2)', () => {
  const fakeCache = () => {
    let version = 'v1';
    let generation = 0;
    return {
      version: jest.fn(async () => version),
      localGeneration: () => generation,
      setVersion: (v: string) => (version = v),
      bump: () => (generation += 1),
    };
  };

  it('a second read inside the TTL reads nothing; a version bump or a local event recomputes', async () => {
    salesFigures.mockResolvedValue(figures(100, 2));
    const cache = fakeCache();
    const { svc, analytics } = make(['tables'], cache);
    const a = await svc.today('r-1', NOW);
    const b = await svc.today('r-1', NOW);
    expect(b).toEqual(a);
    expect(analytics.range).toHaveBeenCalledTimes(1);
    cache.setVersion('v2');
    await svc.today('r-1', NOW);
    expect(analytics.range).toHaveBeenCalledTimes(2);
    cache.bump();
    await svc.today('r-1', NOW);
    expect(analytics.range).toHaveBeenCalledTimes(3);
  });

  it("never serves one business the other one's figures", async () => {
    salesFigures.mockResolvedValue(figures(100, 2));
    const cache = fakeCache();
    const { svc, analytics } = make(['tables'], cache);
    await svc.today('r-1', NOW);
    await svc.today('r-2', NOW);
    expect(analytics.range.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      'r-1',
      'r-2',
    ]);
  });
});

describe('OwnerHomeController (money visibility, server-side)', () => {
  it('serves owners and managers with analytics:view; never STAFF or ACCOUNTANT', () => {
    const roles: string[] = Reflect.getMetadata(
      BUSINESS_ROLES_KEY,
      OwnerHomeController.prototype.today,
    );
    expect(roles).toEqual(
      expect.arrayContaining([
        USER_ROLES.RESTAURANT_OWNER,
        USER_ROLES.FRANCHISE_OWNER,
        USER_ROLES.MANAGER,
      ]),
    );
    expect(roles).not.toContain(USER_ROLES.STAFF);
    expect(roles).not.toContain(USER_ROLES.ACCOUNTANT);
    expect(
      Reflect.getMetadata(PERMISSION_KEY, OwnerHomeController.prototype.today),
    ).toEqual(['analytics:view']);
  });
});
