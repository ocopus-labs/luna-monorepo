/*
 * Reading a handler off a controller prototype to look up its metadata is
 * exactly what `unbound-method` flags. Nothing is called with a lost `this`.
 */
/* eslint-disable @typescript-eslint/unbound-method */
import { GoneException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AnalyticsController, HomeController } from './analytics.controller';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { BUSINESS_FEATURE_KEY } from 'src/lib/common/decorators/require-business-feature.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/**
 * Who may reach which analytics endpoint (analytics-brief §4, BE-ANA-02,
 * BE-ANA-07, BE-ANA-10/-13).
 *
 * These assert the metadata `BusinessAccessGuard` actually resolves, with the
 * same `getAllAndOverride([handler, class])` lookup, rather than re-testing
 * the guard. Absent metadata means "every member", so the home being open and
 * the money routes being closed are both properties of this metadata.
 *
 *  - overview (the home's money): revenue roles — MANAGER+ and ACCOUNTANT.
 *  - sales / trend / breakdown / heatmap / top-items / staff (the analytics
 *    page): MANAGER+, never STAFF or ACCOUNTANT (§4, D9).
 *  - report and report/export (the reports hub): revenue roles; ACCOUNTANT
 *    gets the summary only (D9, enforced in the service).
 *  - home: every member (it carries no money).
 *  - dashboard / payments / hourly / daily/:date / daily/generate: 410
 *    `ENDPOINT_REMOVED`.
 */

const reflector = new Reflector();

function rolesFor(method: keyof AnalyticsController): string[] | undefined {
  return reflector.getAllAndOverride<string[]>(BUSINESS_ROLES_KEY, [
    AnalyticsController.prototype[method],
    AnalyticsController,
  ]);
}

const R = USER_ROLES;
const MANAGERS = [
  R.SUPER_ADMIN,
  R.FRANCHISE_OWNER,
  R.RESTAURANT_OWNER,
  R.MANAGER,
];

const MONEY_ROUTES = [
  'getSalesSummary',
  'getTrend',
  'getBreakdown',
  'getHeatmap',
  'getTopItems',
  'getStaffPerformance',
  // CQ-21 day close (Z report): totals, so never STAFF; not ACCOUNTANT.
  'getDayClose',
] as const;

/** The reports hub: MANAGER+ and ACCOUNTANT (summary only, D9). */
// AG-04 `getChannels` (sales by channel) reads revenue like the reports.
// RX-33 salesperson sales + commission and sales by variant: payroll roles.
const REPORT_ROUTES = [
  'getReport',
  'exportReport',
  'getChannels',
  'getSalespeople',
  'getSalesVariants',
] as const;

const RETIRED_ROUTES = [
  'getDashboard',
  'getPayments',
  'getHourly',
  'getDaily',
  'generateDaily',
] as const;

describe('AnalyticsController role metadata', () => {
  it('getOverview: revenue roles, so ACCOUNTANT yes and STAFF no', () => {
    const roles = rolesFor('getOverview');
    expect(roles).toBeDefined();
    expect(new Set(roles)).toEqual(new Set([...MANAGERS, R.ACCOUNTANT]));
    expect(roles).toContain(R.ACCOUNTANT);
    expect(roles).not.toContain(R.STAFF);
  });

  it.each(REPORT_ROUTES)(
    '%s: revenue roles (ACCOUNTANT yes, STAFF no)',
    (method) => {
      const roles = rolesFor(method);
      expect(new Set(roles)).toEqual(new Set([...MANAGERS, R.ACCOUNTANT]));
      expect(roles).not.toContain(R.STAFF);
    },
  );

  it.each(MONEY_ROUTES)('%s: MANAGER and above only', (method) => {
    const roles = rolesFor(method);
    expect(roles).toBeDefined();
    expect(new Set(roles)).toEqual(new Set(MANAGERS));
    expect(roles).not.toContain(R.STAFF);
    expect(roles).not.toContain(R.ACCOUNTANT);
  });

  it('every live route is role-gated (none open to every member by omission)', () => {
    const methods = Object.getOwnPropertyNames(
      AnalyticsController.prototype,
    ).filter((m) => m !== 'constructor') as (keyof AnalyticsController)[];
    const retired = new Set<string>(RETIRED_ROUTES);
    const live = methods.filter((m) => !retired.has(m));
    // The listed routes are the whole controller: a new one must be added
    // here with its role decision.
    expect(new Set(live)).toEqual(
      new Set(['getOverview', ...MONEY_ROUTES, ...REPORT_ROUTES]),
    );
    for (const m of live) {
      expect(rolesFor(m)?.length ?? 0).toBeGreaterThan(0);
      expect(rolesFor(m)).not.toContain(R.STAFF);
    }
    expect(new Set(methods)).toEqual(new Set([...live, ...RETIRED_ROUTES]));
  });

  it('the controller is gated on the analytics feature', () => {
    expect(
      reflector.get<string[]>(BUSINESS_FEATURE_KEY, AnalyticsController),
    ).toEqual(['analytics']);
  });
});

describe('HomeController role metadata', () => {
  it('getHome has no role restriction (every member reads the home)', () => {
    const roles = reflector.getAllAndOverride<string[]>(BUSINESS_ROLES_KEY, [
      HomeController.prototype.getHome,
      HomeController,
    ]);
    expect(roles ?? []).toEqual([]);
  });

  it('the home is not feature-gated (it is the tenant root)', () => {
    expect(
      reflector.getAllAndOverride<string[]>(BUSINESS_FEATURE_KEY, [
        HomeController.prototype.getHome,
        HomeController,
      ]),
    ).toBeUndefined();
  });

  it('passes the caller’s membership role to the service, never a client value', async () => {
    const home = { getHome: jest.fn().mockResolvedValue({}) };
    const controller = new HomeController(home as any);
    await controller.getHome(
      'r-1',
      { from: '2026-10-10', to: '2026-10-10' },
      { businessUser: { role: R.STAFF } },
    );
    expect(home.getHome).toHaveBeenCalledWith(
      'r-1',
      { from: '2026-10-10', to: '2026-10-10' },
      R.STAFF,
    );
    // No membership → no role (the service then treats it as least privilege).
    await controller.getHome('r-1', {}, {});
    expect(home.getHome).toHaveBeenLastCalledWith('r-1', {}, '');
  });
});

describe('AnalyticsController retired endpoints', () => {
  const analytics = {
    getOverview: jest.fn(),
    getSalesSummary: jest.fn(),
    getTopSellingItems: jest.fn(),
    getStaffPerformance: jest.fn(),
    getDateRangeReport: jest.fn(),
  };
  const trends = {
    getSales: jest.fn(),
    getTrend: jest.fn(),
    getBreakdown: jest.fn(),
    getHeatmap: jest.fn(),
  };
  const reports = { getReport: jest.fn(), toCsv: jest.fn() };
  const controller = new AnalyticsController(
    analytics as never,
    trends as never,
    reports as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  it.each(RETIRED_ROUTES)(
    '%s throws 410 GoneException with code ENDPOINT_REMOVED',
    (method) => {
      let thrown: unknown;
      try {
        controller[method]();
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(GoneException);
      const err = thrown as GoneException;
      expect(err.getStatus()).toBe(410);
      expect(err.getResponse()).toMatchObject({ code: 'ENDPOINT_REMOVED' });
      // Retiring a route never reaches the service.
      for (const fn of [
        ...Object.values(analytics),
        ...Object.values(trends),
        ...Object.values(reports),
      ]) {
        expect(fn).not.toHaveBeenCalled();
      }
    },
  );

  it('top-items parses limit and passes the rest as the range', async () => {
    analytics.getTopSellingItems.mockResolvedValue({ items: [] });
    await controller.getTopItems('r-1', {
      from: '2026-10-01',
      to: '2026-10-07',
      limit: '25',
    });
    expect(analytics.getTopSellingItems).toHaveBeenCalledWith(
      'r-1',
      { from: '2026-10-01', to: '2026-10-07' },
      25,
    );
    await controller.getTopItems('r-1', {});
    expect(analytics.getTopSellingItems).toHaveBeenLastCalledWith(
      'r-1',
      {},
      10,
    );
  });

  it('overview passes the membership role through', async () => {
    analytics.getOverview.mockResolvedValue({});
    await controller.getOverview(
      'r-1',
      {},
      {
        businessUser: { role: R.ACCOUNTANT },
      },
    );
    expect(analytics.getOverview).toHaveBeenCalledWith('r-1', {}, R.ACCOUNTANT);
  });

  it.each([
    ['getSalesSummary', 'getSales'],
    ['getTrend', 'getTrend'],
    ['getBreakdown', 'getBreakdown'],
    ['getHeatmap', 'getHeatmap'],
  ] as const)(
    '%s passes the query and the membership role (the cache key) through',
    async (route, method) => {
      trends[method].mockResolvedValue({});
      const query = { from: '2026-10-01', to: '2026-10-07' } as never;
      await (controller[route] as (...a: unknown[]) => Promise<unknown>)(
        'r-1',
        query,
        { businessUser: { role: R.MANAGER } },
      );
      expect(trends[method]).toHaveBeenCalledWith('r-1', query, R.MANAGER);
    },
  );

  it('report passes the membership role (ACCOUNTANT → summary) through', async () => {
    reports.getReport.mockResolvedValue({});
    const query = { from: '2026-10-01', to: '2026-10-31' } as never;
    await controller.getReport('r-1', query, {
      businessUser: { role: R.ACCOUNTANT },
    });
    expect(reports.getReport).toHaveBeenCalledWith('r-1', query, R.ACCOUNTANT);
  });
});
