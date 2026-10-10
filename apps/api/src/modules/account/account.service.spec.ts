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
 *
 * Revenue comes from the shared reporting library (`salesFiguresBy`), run for
 * real against a `$queryRaw` double: its one aggregate (`WITH inv AS …`) is
 * answered with rows shaped as Postgres returns them (numeric strings, `k` =
 * `rid|YYYY-MM-DD` for outlet × day, `rid` for outlet), and only for the
 * outlet ids actually bound into the query — so a query that reached an
 * outlet it should not would get that outlet's money back and fail the test.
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

import { USER_ROLES } from '@ocopus/domain';
import { AccountService } from './account.service';
import type { PrismaService } from 'src/modules/prisma/prisma.service';

const NOW = new Date('2026-07-19T06:00:00.000Z'); // 11:30 IST, Sunday
const IST = 'Asia/Kolkata';
const OWNER = USER_ROLES.RESTAURANT_OWNER;

interface RawQuery {
  text: string;
  values: unknown[];
}

type Rows = unknown[] | ((query: RawQuery) => unknown[]);

/**
 * Route each `$queryRaw` call to a canned result by matching the SQL text.
 * The service issues several structurally similar aggregates, so the matcher
 * keys on the distinguishing table/expression in each.
 */
function rawRouter(handlers: { match: RegExp; rows: Rows }[]) {
  return jest.fn((query: RawQuery) => {
    const text = query?.text ?? '';
    for (const handler of handlers) {
      if (handler.match.test(text)) {
        return Promise.resolve(
          typeof handler.rows === 'function'
            ? handler.rows(query)
            : handler.rows,
        );
      }
    }
    return Promise.resolve([]);
  });
}

/** The shared sales aggregate, keyed by outlet × business day. */
const SALES_BY_OUTLET_DAY = /WITH inv AS[\s\S]*SELECT x\.rid \|\| '\|' \|\|/;
/** The shared sales aggregate, keyed by outlet. */
const SALES_BY_OUTLET = /WITH inv AS[\s\S]*SELECT x\.rid AS k/;
/** Any shared sales aggregate. */
const SALES = /WITH inv AS/;

/**
 * A `salesAggSql` row. `net` is gross unless a credit note is given;
 * `refund` adds one credit note of that value (net = gross − refund).
 */
function salesRow(
  k: string,
  bills: number,
  gross: number,
  refund = 0,
): Record<string, unknown> {
  return {
    k,
    bills,
    gross: gross.toFixed(2),
    tax: '0',
    taxable: gross.toFixed(2),
    discount: '0',
    service_charge: '0',
    notes: refund ? 1 : 0,
    cn_value: refund ? refund.toFixed(2) : null,
    cn_tax: refund ? '0' : null,
    cn_taxable: refund ? refund.toFixed(2) : null,
  };
}

/** Only the rows whose outlet id was bound into the query (emulates `IN (…)`). */
const scoped =
  (rows: Record<string, unknown>[]) =>
  (query: RawQuery): unknown[] =>
    rows.filter((r) => query.values.includes((r.k as string).split('|')[0]));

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

const salesCalls = (prisma: PrismaService, match: RegExp = SALES) =>
  rawCalls(prisma).filter((q) => match.test(q.text));

const isoDates = (values: unknown[]) =>
  values
    .filter((v): v is Date => v instanceof Date)
    .map((d) => d.toISOString());

const outlet = (
  id: string,
  name: string,
  currency: string,
  timezone: string,
) => ({
  id,
  name,
  type: 'restaurant',
  currency,
  timezone,
  settings: {},
  franchiseId: null,
  configSource: 'local',
});

const INR_1 = outlet('r-inr-1', 'Spice Route', 'INR', IST);
const INR_2 = outlet('r-inr-2', 'Spice Route Andheri', 'INR', IST);
const AED = outlet('r-aed', 'Spice Route Dubai', 'AED', 'Asia/Dubai');

function buildPrisma(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    businessUser: {
      findMany: jest.fn().mockResolvedValue([
        { restaurantId: 'r-inr-1', role: OWNER },
        { restaurantId: 'r-inr-2', role: OWNER },
        { restaurantId: 'r-aed', role: OWNER },
      ]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    restaurant: {
      findMany: jest.fn().mockResolvedValue([INR_1, INR_2, AED]),
    },
    customer: { count: jest.fn().mockResolvedValue(0) },
    refund: { count: jest.fn().mockResolvedValue(0) },
    inventoryItem: { groupBy: jest.fn().mockResolvedValue([]) },
    order: { groupBy: jest.fn().mockResolvedValue([]) },
    staffShift: { groupBy: jest.fn().mockResolvedValue([]) },
    subscription: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: rawRouter([]),
    ...overrides,
  } as unknown as PrismaService;
}

/** STAFF in r-inr-1 (A), OWNER in r-inr-2 (B). */
function mixedRolePrisma(overrides: Partial<Record<string, unknown>> = {}) {
  return buildPrisma({
    businessUser: {
      findMany: jest.fn().mockResolvedValue([
        { restaurantId: 'r-inr-1', role: USER_ROLES.STAFF },
        { restaurantId: 'r-inr-2', role: OWNER },
      ]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    restaurant: { findMany: jest.fn().mockResolvedValue([INR_1, INR_2]) },
    ...overrides,
  });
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

    // The outlet set (and the caller's role in each) is resolved from
    // BusinessUser for this user only...
    expect(mocked(prisma.businessUser.findMany)).toHaveBeenCalledWith({
      where: { userId: 'u1', status: 'active' },
      select: { restaurantId: true, role: true },
    });
    // ...and every raw aggregate carries those ids as bound parameters.
    const calls = rawCalls(prisma);
    expect(calls.length).toBeGreaterThan(0);
    for (const query of calls) {
      expect(query.values).toEqual(
        expect.arrayContaining([expect.stringMatching(/^r-/)]),
      );
    }
    // Revenue goes through the shared sales definition, nothing else.
    expect(salesCalls(prisma, SALES_BY_OUTLET_DAY).length).toBeGreaterThan(0);
    expect(salesCalls(prisma, SALES_BY_OUTLET).length).toBeGreaterThan(0);
  });

  describe('multi-currency accounts', () => {
    // Two INR outlets outweigh the single AED outlet by order count, so INR is
    // the reported currency and the AED outlet is excluded rather than summed.
    // r-inr-1 billed 31000 and refunded 1000 in the window: net 30000.
    const handlers = [
      {
        match: /GROUP BY o\.currency/,
        rows: [{ currency: 'INR', orders: 40 }],
      },
      {
        match: SALES_BY_OUTLET_DAY,
        rows: scoped([
          salesRow('r-inr-1|2026-07-19', 30, 31000, 1000),
          salesRow('r-inr-2|2026-07-19', 10, 10000),
          // Would only come back if the AED outlet were queried.
          salesRow('r-aed|2026-07-19', 99, 99999),
        ]),
      },
      {
        match: SALES_BY_OUTLET,
        rows: scoped([
          salesRow('r-inr-1', 20, 20000),
          salesRow('r-inr-2', 10, 5000),
          salesRow('r-aed', 99, 99999),
        ]),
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
      // Every sales query filters on INR and never binds the AED outlet.
      const sales = salesCalls(prisma);
      expect(sales.length).toBeGreaterThan(0);
      for (const q of sales) {
        expect(q.values).toContain('INR');
        expect(q.values).not.toContain('AED');
        expect(q.values).not.toContain('r-aed');
      }
    });

    it('revenue is net sales: a refund made in the window reduces it', async () => {
      const prisma = buildPrisma({ $queryRaw: rawRouter(handlers) });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );

      const first = dashboard?.byBusiness.find(
        (b) => b.businessId === 'r-inr-1',
      );
      // 31000 billed − 1000 credit note.
      expect(first?.revenue).toBe(30000);
      // Orders are bills (invoices), not credit notes.
      expect(first?.orders).toBe(30);
      expect(dashboard?.totals.orders.value).toBe(40);
    });

    it('is not flagged mixed when every outlet shares a currency', async () => {
      const prisma = buildPrisma({
        $queryRaw: rawRouter(handlers),
        businessUser: {
          findMany: jest
            .fn()
            .mockResolvedValue([{ restaurantId: 'r-inr-1', role: OWNER }]),
        },
        restaurant: { findMany: jest.fn().mockResolvedValue([INR_1]) },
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
        match: SALES_BY_OUTLET_DAY,
        rows: scoped([
          salesRow('r-inr-1|2026-07-19', 30, 30000),
          salesRow('r-inr-2|2026-07-18', 10, 10000),
        ]),
      },
      {
        match: SALES_BY_OUTLET,
        rows: scoped([salesRow('r-inr-1', 20, 20000)]),
      },
    ];

    it('computes average order value from the totals, not per-row', async () => {
      const prisma = buildPrisma({
        $queryRaw: rawRouter([
          handlers[0],
          {
            match: SALES_BY_OUTLET_DAY,
            rows: scoped([
              salesRow('r-inr-1|2026-07-19', 30, 30000), // AOV 1000
              salesRow('r-inr-2|2026-07-18', 10, 5000), // AOV 500
            ]),
          },
        ]),
      });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );

      // 35000 / 40 bills = 875. The mean of the per-outlet averages would be
      // 750; the sum of the rows' averages 1500.
      expect(dashboard?.totals.avgOrderValue.value).toBe(875);
      expect(
        dashboard?.byBusiness.map((b) => [b.businessId, b.avgOrderValue]),
      ).toEqual([
        ['r-inr-1', 1000],
        ['r-inr-2', 500],
      ]);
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
      expect(revenues).toEqual([30000, 10000]);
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

    it('measures change against the previous window of the same length', async () => {
      const prisma = buildPrisma({ $queryRaw: rawRouter(handlers) });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );

      // 40000 now vs 20000 before.
      expect(dashboard?.totals.revenue.change).toBe(100);
      // The previous-window query is 13→6 days back in IST: 6 Jul 00:00 to
      // 13 Jul 00:00 IST.
      const previous = salesCalls(prisma, SALES_BY_OUTLET)[0];
      expect(new Set(isoDates(previous.values))).toEqual(
        new Set(['2026-07-05T18:30:00.000Z', '2026-07-12T18:30:00.000Z']),
      );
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
          // Today's series: net sales by the hour invoiced (same definition
          // as the headline), so the bars tie to the total.
          match: /WITH inv AS[\s\S]*EXTRACT\(HOUR/,
          rows: [
            salesRow('3', 1, 500), // before the 9a bucket
            salesRow('13', 1, 1000),
            salesRow('23', 1, 700), // after the 8p bucket
          ],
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
          match: SALES_BY_OUTLET_DAY,
          rows: scoped([salesRow('r-inr-1|2026-07-19', 3, 2200)]),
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
          match: SALES_BY_OUTLET_DAY,
          rows: scoped([salesRow('r-inr-1|2026-07-19', 1, 100)]),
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

  describe('revenue roles per outlet (BE-ANA-02)', () => {
    const handlers = [
      {
        match: /GROUP BY o\.currency/,
        rows: [{ currency: 'INR', orders: 5 }],
      },
      {
        match: SALES_BY_OUTLET_DAY,
        rows: scoped([
          salesRow('r-inr-1|2026-07-19', 7, 7000),
          salesRow('r-inr-2|2026-07-19', 5, 5000),
        ]),
      },
      {
        match: SALES_BY_OUTLET,
        rows: scoped([
          salesRow('r-inr-1', 7, 7000),
          salesRow('r-inr-2', 4, 4000),
        ]),
      },
    ];

    it('STAFF in A and OWNER in B: the rollup covers B only', async () => {
      const prisma = mixedRolePrisma({ $queryRaw: rawRouter(handlers) });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );

      expect(dashboard?.byBusiness.map((b) => b.businessId)).toEqual([
        'r-inr-2',
      ]);
      expect(dashboard?.totals.revenue.value).toBe(5000);
      expect(dashboard?.totals.orders.value).toBe(5);

      // Every sales query is for B and never binds A.
      const sales = salesCalls(prisma);
      expect(sales.length).toBeGreaterThan(0);
      for (const q of sales) {
        expect(q.values).toContain('r-inr-2');
        expect(q.values).not.toContain('r-inr-1');
      }
      // Nor does any other raw aggregate, or the Prisma reads behind the
      // other tiles and the activity feed.
      for (const q of rawCalls(prisma)) {
        expect(q.values).not.toContain('r-inr-1');
      }
      const onlyB = { restaurantId: { in: ['r-inr-2'] } };
      expect(mocked(prisma.customer.count)).toHaveBeenCalledWith({
        where: expect.objectContaining(onlyB) as unknown,
      });
      expect(mocked(prisma.refund.count)).toHaveBeenCalledWith({
        where: expect.objectContaining(onlyB) as unknown,
      });
      expect(mocked(prisma.inventoryItem.groupBy)).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining(onlyB) as unknown,
        }),
      );
      expect(mocked(prisma.auditLog.findMany)).toHaveBeenCalledWith(
        expect.objectContaining({ where: onlyB }),
      );
    });

    it('ACCOUNTANT is a revenue role; STAFF is not', async () => {
      const prisma = buildPrisma({
        $queryRaw: rawRouter(handlers),
        businessUser: {
          findMany: jest.fn().mockResolvedValue([
            { restaurantId: 'r-inr-1', role: USER_ROLES.ACCOUNTANT },
            { restaurantId: 'r-inr-2', role: USER_ROLES.STAFF },
          ]),
        },
        restaurant: { findMany: jest.fn().mockResolvedValue([INR_1, INR_2]) },
      });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );
      expect(dashboard?.byBusiness.map((b) => b.businessId)).toEqual([
        'r-inr-1',
      ]);
      for (const q of rawCalls(prisma)) {
        expect(q.values).not.toContain('r-inr-2');
      }
    });

    it('STAFF everywhere: no dashboard and no money read at all', async () => {
      const prisma = buildPrisma({
        $queryRaw: rawRouter(handlers),
        businessUser: {
          findMany: jest.fn().mockResolvedValue([
            { restaurantId: 'r-inr-1', role: USER_ROLES.STAFF },
            { restaurantId: 'r-inr-2', role: USER_ROLES.STAFF },
          ]),
        },
        restaurant: { findMany: jest.fn().mockResolvedValue([INR_1, INR_2]) },
      });
      const dashboard = await new AccountService(prisma).getAccountDashboard(
        'u1',
        '7d',
        NOW,
      );
      expect(dashboard).toBeNull();
      expect(mocked(prisma.$queryRaw)).not.toHaveBeenCalled();
    });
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
    expect(summaries[0].sparkline).toEqual([0, 0, 0, 0, 0, 0, 0]);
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

    const totals = salesCalls(prisma, SALES_BY_OUTLET);
    const inr = totals.filter((q) => q.values.includes('r-inr-1'));
    const aed = totals.filter((q) => q.values.includes('r-aed'));
    // Today and the same elapsed slice of yesterday, per (currency, window).
    expect(inr).toHaveLength(2);
    expect(aed).toHaveLength(2);

    // INR outlets share an IST window, in INR, without the Dubai outlet.
    for (const q of inr) {
      expect(q.values).toEqual(expect.arrayContaining(['r-inr-2', 'INR']));
      expect(q.values).not.toContain('r-aed');
      expect(q.values).not.toContain('AED');
    }
    // The Dubai outlet gets its own Dubai window, in AED.
    for (const q of aed) {
      expect(q.values).toContain('AED');
      expect(q.values).not.toContain('r-inr-1');
      expect(q.values).not.toContain('INR');
    }
    // IST midnight and Dubai midnight are different instants; both appear.
    const inrDates = inr.flatMap((q) => isoDates(q.values));
    const aedDates = aed.flatMap((q) => isoDates(q.values));
    expect(inrDates).toContain('2026-07-18T18:30:00.000Z');
    expect(aedDates).toContain('2026-07-18T20:00:00.000Z');
    // Yesterday is cut at the same elapsed time (11:30 IST → 06:00Z).
    expect(inrDates).toContain('2026-07-17T18:30:00.000Z');
    expect(inrDates).toContain('2026-07-18T06:00:00.000Z');

    // Sparklines bucket each group in its own zone.
    const sparks = salesCalls(prisma, SALES_BY_OUTLET_DAY);
    const aedSpark = sparks.find((q) => q.values.includes('r-aed'));
    expect(aedSpark?.values).toEqual(
      expect.arrayContaining(['Asia/Dubai', 'AED']),
    );
    expect(aedSpark?.values).not.toContain(IST);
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
      select: { restaurantId: true, role: true },
    });
  });

  it('STAFF in A, OWNER in B: A carries no money, B carries its figures', async () => {
    const YESTERDAY_START = '2026-07-17T18:30:00.000Z';
    const today = [salesRow('r-inr-1', 2, 900), salesRow('r-inr-2', 3, 1500)];
    const yesterday = [
      salesRow('r-inr-1', 1, 400),
      salesRow('r-inr-2', 2, 1000),
    ];
    const prisma = mixedRolePrisma({
      $queryRaw: rawRouter([
        {
          match: SALES_BY_OUTLET_DAY,
          rows: scoped([
            salesRow('r-inr-1|2026-07-19', 2, 900),
            salesRow('r-inr-2|2026-07-17', 1, 700),
            salesRow('r-inr-2|2026-07-19', 3, 1500),
          ]),
        },
        {
          match: SALES_BY_OUTLET,
          rows: (q) =>
            scoped(
              isoDates(q.values).includes(YESTERDAY_START) ? yesterday : today,
            )(q),
        },
      ]),
    });

    const summaries = await new AccountService(prisma).getBusinessSummaries(
      'u1',
      NOW,
    );
    const a = summaries.find((s) => s.businessId === 'r-inr-1');
    const b = summaries.find((s) => s.businessId === 'r-inr-2');

    expect(a.todayRevenue).toBeNull();
    expect(a.revenueChange).toBeNull();
    expect(a.sparkline).toEqual([]);
    // Operational counts are still every member's.
    expect(a.todayOrders).toBe(2);

    expect(b.todayRevenue).toBe(1500);
    expect(b.todayOrders).toBe(3);
    // 1500 today vs 1000 by the same time yesterday.
    expect(b.revenueChange).toBe(50);
    // 13–19 Jul, IST.
    expect(b.sparkline).toEqual([0, 0, 0, 0, 700, 0, 1500]);

    // A's money is never even read for the sparkline.
    for (const q of salesCalls(prisma, SALES_BY_OUTLET_DAY)) {
      expect(q.values).not.toContain('r-inr-1');
    }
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

  it('warns on an expiring trial only on the business that is trialing', async () => {
    let trialing = '';
    const prisma = buildPrisma({
      subscription: {
        findMany: jest.fn(async (args: { where: { restaurantId: { in: string[] } } }) => {
          trialing = args.where.restaurantId.in[0];
          return [
            {
              restaurantId: trialing,
              status: 'trialing',
              trialEnd: new Date(NOW.getTime() + 4 * 86_400_000),
            },
          ];
        }),
      },
    });
    const summaries = await new AccountService(prisma).getBusinessSummaries(
      'u1',
      NOW,
    );

    // Plans are per business (platform-admin brief §3): one outlet's trial.
    for (const summary of summaries) {
      const alert = {
        kind: 'subscription',
        message: 'Trial ends in 4 days',
        severity: 'warning',
      };
      if ((summary as { id?: string; businessId?: string }).id === trialing ||
          (summary as { businessId?: string }).businessId === trialing) {
        expect(summary.alerts).toContainEqual(alert);
      } else {
        expect(summary.alerts).not.toContainEqual(alert);
      }
    }
  });
});

describe('AccountService — getOutletsToday (an08)', () => {
  const PLACED = /FROM \(VALUES/;
  const handlers = [
    {
      match: SALES_BY_OUTLET,
      rows: scoped([
        salesRow('r-inr-1', 7, 7000),
        salesRow('r-inr-2', 4, 4000, 500),
        salesRow('r-aed', 3, 300),
      ]),
    },
    {
      match: PLACED,
      rows: (q: RawQuery) =>
        ['r-inr-1', 'r-inr-2', 'r-aed']
          .filter((id) => q.values.includes(id))
          .map((id, i) => ({ id, orders: 10 + i })),
    },
  ];

  it('STAFF in A, OWNER in B: A lists name, status and orders but no money', async () => {
    const prisma = mixedRolePrisma({ $queryRaw: rawRouter(handlers) });
    const r = await new AccountService(prisma).getOutletsToday('u1', NOW);
    const a = r.outlets.find((o) => o.businessId === 'r-inr-1');
    const b = r.outlets.find((o) => o.businessId === 'r-inr-2');
    expect(a).toMatchObject({
      money: false,
      netSales: null,
      bills: null,
      orders: 10,
    });
    expect(b).toMatchObject({
      money: true,
      netSales: 3500,
      bills: 4,
      orders: 11,
    });
    // No sales query ever bound A.
    for (const q of salesCalls(prisma)) {
      expect(q.values).not.toContain('r-inr-1');
    }
    expect(r.total).toEqual({ currency: 'INR', netSales: 3500 });
  });

  it('each outlet on its own clock; no total across currencies', async () => {
    const prisma = buildPrisma({ $queryRaw: rawRouter(handlers) });
    const r = await new AccountService(prisma).getOutletsToday('u1', NOW);
    expect(
      r.outlets.map((o) => [o.businessId, o.currency, o.date, o.timeZone]),
    ).toEqual([
      ['r-inr-1', 'INR', '2026-07-19', IST],
      ['r-inr-2', 'INR', '2026-07-19', IST],
      ['r-aed', 'AED', '2026-07-19', 'Asia/Dubai'],
      // Sorted by name: Spice Route < … Andheri < … Dubai.
    ]);
    expect(r.total).toBeNull();
  });

  it('no outlets: an empty strip', async () => {
    const prisma = buildPrisma({
      businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    });
    await expect(
      new AccountService(prisma).getOutletsToday('u1', NOW),
    ).resolves.toEqual({
      asOf: NOW.toISOString(),
      outlets: [],
      total: null,
    });
  });
});
