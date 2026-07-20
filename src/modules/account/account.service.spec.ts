/*
 * Asserting on a mocked Prisma method means reading it off its object as a
 * value, which is exactly what `unbound-method` flags. There is no unbound
 * `this` hazard here -- these are `jest.fn()`s, not real methods.
 */
/* eslint-disable @typescript-eslint/unbound-method */

/**
 * `account.service.ts` imports `src/lib/common`, whose decorator barrel
 * re-exports `@thallesp/nestjs-better-auth` — an ESM-only package using
 * `import.meta`, which ts-jest cannot downlevel to CJS. Same stub as
 * `business.service.spec.ts`; the decorators are metadata-only and unreachable
 * from the paths under test.
 */
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});

jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { AccountService } from './account.service';
import type { PrismaService } from 'src/modules/prisma/prisma.service';

const NOW = new Date('2026-07-19T06:00:00.000Z'); // 11:30 IST, Sunday
const IST = 'Asia/Kolkata';

interface RawQuery {
  text: string;
  values: unknown[];
}

/**
 * Route each `$queryRaw` call to a canned result by matching the SQL text.
 * The service issues several structurally similar aggregates, so the matcher
 * keys on the distinguishing table/expression in each.
 */
function rawRouter(handlers: { match: RegExp; rows: unknown[] }[]) {
  return jest.fn((query: RawQuery) => {
    const text = query?.text ?? '';
    for (const handler of handlers) {
      if (handler.match.test(text)) return Promise.resolve(handler.rows);
    }
    return Promise.resolve([]);
  });
}

/** Typed view of a mocked Prisma method, so assertions stay free of `any`. */
function mocked(fn: unknown): jest.Mock {
  return fn as jest.Mock;
}

/** Every `$queryRaw` invocation recorded so far, as typed query objects. */
function rawCalls(prisma: PrismaService): RawQuery[] {
  return mocked(prisma.$queryRaw).mock.calls.map(
    (call: unknown[]) => call[0] as RawQuery,
  );
}

function buildPrisma(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    businessUser: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { restaurantId: 'r-inr-1' },
          { restaurantId: 'r-inr-2' },
          { restaurantId: 'r-aed' },
        ]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    restaurant: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'r-inr-1',
          name: 'Spice Route',
          type: 'restaurant',
          currency: 'INR',
          timezone: IST,
          settings: {},
          franchiseId: null,
          configSource: 'local',
        },
        {
          id: 'r-inr-2',
          name: 'Spice Route Andheri',
          type: 'restaurant',
          currency: 'INR',
          timezone: IST,
          settings: {},
          franchiseId: null,
          configSource: 'local',
        },
        {
          id: 'r-aed',
          name: 'Spice Route Dubai',
          type: 'restaurant',
          currency: 'AED',
          timezone: 'Asia/Dubai',
          settings: {},
          franchiseId: null,
          configSource: 'local',
        },
      ]),
    },
    customer: { count: jest.fn().mockResolvedValue(0) },
    refund: { count: jest.fn().mockResolvedValue(0) },
    inventoryItem: { groupBy: jest.fn().mockResolvedValue([]) },
    order: { groupBy: jest.fn().mockResolvedValue([]) },
    staffShift: { groupBy: jest.fn().mockResolvedValue([]) },
    subscription: { findFirst: jest.fn().mockResolvedValue(null) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: rawRouter([]),
    ...overrides,
  } as unknown as PrismaService;
}

describe('AccountService — getAccountDashboard', () => {
  it('returns null when the caller belongs to no businesses', async () => {
    const prisma = buildPrisma({
      businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    });
    const service = new AccountService(prisma);

    expect(await service.getAccountDashboard('u1', '7d', NOW)).toBeNull();
  });

  it('scopes every aggregate to the caller‘s own businesses', async () => {
    const prisma = buildPrisma();
    const service = new AccountService(prisma);

    await service.getAccountDashboard('u1', '7d', NOW);

    // The outlet set is resolved from BusinessUser for this user only...
    expect(mocked(prisma.businessUser.findMany)).toHaveBeenCalledWith({
      where: { userId: 'u1', status: 'active' },
      select: { restaurantId: true },
    });
    // ...and every raw aggregate carries those ids as bound parameters.
    const calls = rawCalls(prisma);
    expect(calls.length).toBeGreaterThan(0);
    for (const query of calls) {
      expect(query.values).toEqual(
        expect.arrayContaining([expect.stringMatching(/^r-/)]),
      );
    }
  });

  describe('multi-currency accounts', () => {
    // Two INR outlets outweigh the single AED outlet by order count, so INR is
    // the reported currency and the AED outlet is excluded rather than summed.
    const handlers = [
      {
        match: /GROUP BY o\.currency/,
        rows: [{ currency: 'INR', orders: 40 }],
      },
      {
        match: /to_char\(o\.created_at/,
        rows: [
          {
            restaurantId: 'r-inr-1',
            day: '2026-07-19',
            orders: 30,
            revenue: 30000,
          },
          {
            restaurantId: 'r-inr-2',
            day: '2026-07-19',
            orders: 10,
            revenue: 10000,
          },
        ],
      },
      {
        match: /COUNT\(\*\)::int AS "orders"[\s\S]*GROUP BY 1\s*$/,
        rows: [
          { restaurantId: 'r-inr-1', orders: 20, revenue: 20000 },
          { restaurantId: 'r-inr-2', orders: 10, revenue: 5000 },
        ],
      },
    ];

    it('reports the dominant currency and flags the account as mixed', async () => {
      const prisma = buildPrisma({ $queryRaw: rawRouter(handlers) });
      const service = new AccountService(prisma);

      const dashboard = await service.getAccountDashboard('u1', '7d', NOW);

      expect(dashboard?.currency).toBe('INR');
      expect(dashboard?.mixedCurrency).toBe(true);
      // The AED outlet must not appear — its revenue is not INR and there is
      // no rate provider to convert it.
      expect(dashboard?.byBusiness.map((b) => b.businessId)).toEqual([
        'r-inr-1',
        'r-inr-2',
      ]);
    });

    it('never adds one currency to another', async () => {
      const prisma = buildPrisma({ $queryRaw: rawRouter(handlers) });
      const service = new AccountService(prisma);

      const dashboard = await service.getAccountDashboard('u1', '7d', NOW);

      // 30000 + 10000 INR only. Had the AED outlet been folded in, this would
      // be larger and denominated in nothing.
      expect(dashboard?.totals.revenue.value).toBe(40000);
    });

    it('is not flagged mixed when every outlet shares a currency', async () => {
      const prisma = buildPrisma({
        $queryRaw: rawRouter(handlers),
        restaurant: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'r-inr-1',
              name: 'Spice Route',
              type: 'restaurant',
              currency: 'INR',
              timezone: IST,
              settings: {},
              franchiseId: null,
              configSource: 'local',
            },
          ]),
        },
      });
      const service = new AccountService(prisma);

      const dashboard = await service.getAccountDashboard('u1', '7d', NOW);
      expect(dashboard?.mixedCurrency).toBe(false);
    });
  });

  describe('derived money figures', () => {
    const handlers = [
      {
        match: /GROUP BY o\.currency/,
        rows: [{ currency: 'INR', orders: 40 }],
      },
      {
        match: /to_char\(o\.created_at/,
        rows: [
          {
            restaurantId: 'r-inr-1',
            day: '2026-07-19',
            orders: 30,
            revenue: 30000,
          },
          {
            restaurantId: 'r-inr-2',
            day: '2026-07-18',
            orders: 10,
            revenue: 10000,
          },
        ],
      },
      {
        match: /COUNT\(\*\)::int AS "orders"[\s\S]*GROUP BY 1\s*$/,
        rows: [{ restaurantId: 'r-inr-1', orders: 20, revenue: 20000 }],
      },
    ];

    it('computes average order value from the totals, not per-row', async () => {
      const prisma = buildPrisma({ $queryRaw: rawRouter(handlers) });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );

      // 40000 / 40 orders
      expect(dashboard?.totals.avgOrderValue.value).toBe(1000);
    });

    it('reports share as a fraction of portfolio revenue summing to 1', async () => {
      const prisma = buildPrisma({ $queryRaw: rawRouter(handlers) });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );

      const shares = dashboard.byBusiness.map((b) => b.share);
      expect(shares[0]).toBeCloseTo(0.75);
      expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    });

    it('sorts the leaderboard by revenue descending', async () => {
      const prisma = buildPrisma({ $queryRaw: rawRouter(handlers) });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );

      const revenues = dashboard.byBusiness.map((b) => b.revenue);
      expect(revenues).toEqual([...revenues].sort((a, b) => b - a));
    });

    it('reports 0 change against an empty prior window, never Infinity', async () => {
      const prisma = buildPrisma({
        $queryRaw: rawRouter([
          handlers[0],
          handlers[1],
          // No previous-window rows at all.
        ]),
      });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );

      expect(dashboard?.totals.revenue.change).toBe(0);
      expect(Number.isFinite(dashboard.totals.revenue.change)).toBe(true);
    });

    it('keeps the revenue series aligned with the bucket labels', async () => {
      const prisma = buildPrisma({ $queryRaw: rawRouter(handlers) });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );

      expect(dashboard?.revenueSeries).toHaveLength(7);
      // The two seeded days land in their own buckets; the rest are zero, not
      // omitted — the chart renders a column per day regardless.
      const total = dashboard.revenueSeries.reduce((s, p) => s + p.revenue, 0);
      expect(total).toBe(40000);
    });
  });

  it('folds out-of-window hours into the rendered series so it ties to the total', async () => {
    const prisma = buildPrisma({
      $queryRaw: rawRouter([
        {
          match: /GROUP BY o\.currency/,
          rows: [{ currency: 'INR', orders: 3 }],
        },
        {
          match: /EXTRACT\(HOUR/,
          rows: [
            { hour: 3, orders: 1, revenue: 500 }, // before the 9a bucket
            { hour: 13, orders: 1, revenue: 1000 },
            { hour: 23, orders: 1, revenue: 700 }, // after the 8p bucket
          ],
        },
        {
          match: /to_char\(o\.created_at/,
          rows: [
            {
              restaurantId: 'r-inr-1',
              day: '2026-07-19',
              orders: 3,
              revenue: 2200,
            },
          ],
        },
      ]),
    });

    const dashboard = await new AccountService(prisma).getAccountDashboard(
      'u1',
      'today',
      NOW,
    );

    const seriesTotal = dashboard.revenueSeries.reduce(
      (s, p) => s + p.revenue,
      0,
    );
    // A 3am delivery order is counted in totals.revenue, so it must appear in
    // a bar too rather than silently vanishing from the chart.
    expect(seriesTotal).toBe(2200);
    expect(dashboard?.totals.revenue.value).toBe(2200);
  });

  it('marks a business needing attention and explains why', async () => {
    const prisma = buildPrisma({
      $queryRaw: rawRouter([
        {
          match: /GROUP BY o\.currency/,
          rows: [{ currency: 'INR', orders: 1 }],
        },
        {
          match: /to_char\(o\.created_at/,
          rows: [
            {
              restaurantId: 'r-inr-1',
              day: '2026-07-19',
              orders: 1,
              revenue: 100,
            },
          ],
        },
      ]),
      inventoryItem: {
        groupBy: jest
          .fn()
          .mockResolvedValue([
            { restaurantId: 'r-inr-1', _count: { _all: 3 } },
          ]),
      },
    });

    const dashboard = await new AccountService(prisma).getAccountDashboard(
      'u1',
      '7d',
      NOW,
    );

    const flagged = dashboard.byBusiness.find(
      (b) => b.businessId === 'r-inr-1',
    );
    expect(flagged?.status).toBe('attention');
    expect(flagged?.statusNote).toBe('Low stock on 3 items');
  });
});

describe('AccountService — getBusinessSummaries', () => {
  it('returns an entry for every business, including quiet ones', async () => {
    const prisma = buildPrisma();
    const summaries = await new AccountService(prisma).getBusinessSummaries(
      'u1',
      NOW,
    );

    // The grid renders a card per business, so a business with no orders today
    // must come back as zeros rather than be omitted.
    expect(summaries.map((s) => s.businessId)).toEqual([
      'r-inr-1',
      'r-inr-2',
      'r-aed',
    ]);
    expect(summaries[0].todayRevenue).toBe(0);
    expect(summaries[0].todayOrders).toBe(0);
    expect(summaries[0].lastActivityMinutesAgo).toBeNull();
  });

  it('carries each outlet‘s own currency rather than an account-wide one', async () => {
    const prisma = buildPrisma();
    const summaries = await new AccountService(prisma).getBusinessSummaries(
      'u1',
      NOW,
    );

    expect(summaries.map((s) => s.currency)).toEqual(['INR', 'INR', 'AED']);
  });

  it('builds a per-outlet window so outlets in other zones are not skewed', async () => {
    const prisma = buildPrisma();
    await new AccountService(prisma).getBusinessSummaries('u1', NOW);

    const windowed = rawCalls(prisma).find((q) => /JOIN \(VALUES/.test(q.text));
    expect(windowed).toBeDefined();
    // IST midnight and Dubai midnight are different instants; both must appear.
    const timestamps = windowed.values.filter(
      (v): v is Date => v instanceof Date,
    );
    const distinct = new Set(timestamps.map((d) => d.toISOString()));
    expect(distinct.size).toBeGreaterThan(2);
  });

  it('memoises per user so the list page does not re-aggregate on every hit', async () => {
    const prisma = buildPrisma();
    const service = new AccountService(prisma);

    await service.getBusinessSummaries('u1', NOW);
    await service.getBusinessSummaries('u1', new Date(NOW.getTime() + 5_000));

    expect(mocked(prisma.businessUser.findMany)).toHaveBeenCalledTimes(1);
  });

  it('does not serve one user‘s summaries to another', async () => {
    const prisma = buildPrisma();
    const service = new AccountService(prisma);

    await service.getBusinessSummaries('u1', NOW);
    await service.getBusinessSummaries('u2', NOW);

    // The cache is keyed by user id — a second caller must trigger its own
    // resolution rather than inherit the first caller's portfolio.
    expect(mocked(prisma.businessUser.findMany)).toHaveBeenCalledTimes(2);
    expect(mocked(prisma.businessUser.findMany)).toHaveBeenLastCalledWith({
      where: { userId: 'u2', status: 'active' },
      select: { restaurantId: true },
    });
  });

  it('raises a stock alert from the low-stock count', async () => {
    const prisma = buildPrisma({
      inventoryItem: {
        groupBy: jest
          .fn()
          .mockResolvedValue([
            { restaurantId: 'r-inr-1', _count: { _all: 1 } },
          ]),
      },
    });
    const summaries = await new AccountService(prisma).getBusinessSummaries(
      'u1',
      NOW,
    );

    const alert = summaries[0].alerts.find((a) => a.kind === 'stock');
    expect(alert).toEqual({
      kind: 'stock',
      message: '1 item below reorder point',
      severity: 'warning',
    });
  });

  it('warns on an expiring trial across every outlet the account owns', async () => {
    const prisma = buildPrisma({
      subscription: {
        findFirst: jest.fn().mockResolvedValue({
          status: 'trialing',
          trialEnd: new Date(NOW.getTime() + 4 * 86_400_000),
        }),
      },
    });
    const summaries = await new AccountService(prisma).getBusinessSummaries(
      'u1',
      NOW,
    );

    // Subscription is keyed on userId, so the trial genuinely covers all of them.
    for (const summary of summaries) {
      expect(summary.alerts).toContainEqual({
        kind: 'subscription',
        message: 'Trial ends in 4 days',
        severity: 'warning',
      });
    }
  });
});
