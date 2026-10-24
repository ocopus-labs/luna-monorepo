// The real OrderController with stub services: BE-ORD-09 revenue stripping.
jest.mock('@thallesp/nestjs-better-auth', () => ({
  Session: () => () => undefined,
}));
jest.mock('src/lib/common', () => ({
  GuestContactInterceptor: jest.requireActual(
    'src/lib/common/interceptors/guest-contact.interceptor',
  ).GuestContactInterceptor,
  BusinessRoles: () => () => undefined,
  ActorThrottle: () => () => undefined,
  INSTANT_SALE_THROTTLE: {},
  RequireBusinessFeature: () => () => undefined,
  HttpCacheTTL: () => () => undefined,
  Sanitize: () => () => undefined,
  generateCsv: jest.fn(),
  clampPagination: jest.fn(),
}));
jest.mock('./order.service', () => ({ OrderService: class OrderService {} }));
jest.mock('./order-rejection.service', () => ({
  OrderRejectionService: class OrderRejectionService {},
}));

import { canSeeRevenue } from '@ocopus/domain';
import { OrderController } from './order.controller';

/**
 * Q33 / BE-ORD-09: revenue fields on `GET …/orders/stats` and
 * `GET …/orders/summary` go to MANAGER+ and ACCOUNTANT only. STAFF (and a
 * request with no business role) get the counts and no money at all.
 */

const stats = {
  stats: {
    totalOrders: 42,
    activeOrders: 3,
    completedOrders: 30,
    cancelledOrders: 2,
    totalRevenue: 12345.5,
    averageOrderValue: 411.52,
  },
};
const summary = {
  summary: {
    count: 42,
    revenueOrders: 30,
    gross: 13000,
    refunds: 654.5,
    net: 12345.5,
  },
};

function setup() {
  const service = {
    getOrderStats: jest.fn().mockResolvedValue(structuredClone(stats)),
    getOrdersSummary: jest.fn().mockResolvedValue(structuredClone(summary)),
  };
  const controller = new OrderController(service as never, {} as never, {} as never);
  return { controller, service };
}

const as = (role?: string) => ({ businessUser: role ? { role } : undefined });

describe('BE-ORD-09 revenue on stats and summary', () => {
  it.each([
    'manager',
    'restaurant_owner',
    'franchise_owner',
    'super_admin',
    'accountant',
  ])('%s gets the revenue fields', async (role) => {
    const { controller } = setup();
    await expect(
      controller.getOrderStats('b-1', {} as never, as(role)),
    ).resolves.toEqual(stats);
    await expect(
      controller.getOrdersSummary('b-1', {} as never, as(role)),
    ).resolves.toEqual(summary);
  });

  it.each(['staff', undefined])(
    '%s gets counts only, no money in the body',
    async (role) => {
      const { controller } = setup();
      const s = await controller.getOrderStats('b-1', {} as never, as(role));
      expect(s).toEqual({
        stats: {
          totalOrders: 42,
          activeOrders: 3,
          completedOrders: 30,
          cancelledOrders: 2,
        },
      });
      const m = await controller.getOrdersSummary('b-1', {} as never, as(role));
      expect(m).toEqual({ summary: { count: 42, revenueOrders: 30 } });
      expect(JSON.stringify([s, m])).not.toMatch(/12345|13000|654|411/);
    },
  );

  it('analytics: STAFF get top items and peak hours without revenue; revenue trends are MANAGER+ / ACCOUNTANT', async () => {
    const service = {
      getTopSellingItems: jest.fn().mockResolvedValue({
        items: [
          {
            id: 'm-1',
            name: 'Chai',
            category: 'Hot',
            quantitySold: 9,
            revenue: 360,
          },
        ],
      }),
      getPeakHours: jest.fn().mockResolvedValue({
        hours: [
          { hour: '1:00 PM', hourValue: 13, orderCount: 4, revenue: 1200 },
        ],
      }),
    };
    const controller = new OrderController(service as never, {} as never, {} as never);
    const staff = as('staff');
    const top = await controller.getTopSellingItems('b-1', {} as never, staff);
    expect(top.items[0]).not.toHaveProperty('revenue');
    expect(top.items[0]).toMatchObject({ name: 'Chai', quantitySold: 9 });
    const peak = await controller.getPeakHours('b-1', {} as never, staff);
    expect(peak.hours[0]).not.toHaveProperty('revenue');
    const mgr = await controller.getTopSellingItems(
      'b-1',
      {} as never,
      as('manager'),
    );
    expect(mgr.items[0]).toHaveProperty('revenue', 360);
  });

  it('canSeeRevenue: MANAGER+ and ACCOUNTANT; STAFF and unknown roles fail closed', () => {
    expect(canSeeRevenue('manager')).toBe(true);
    expect(canSeeRevenue('accountant')).toBe(true);
    expect(canSeeRevenue('restaurant_owner')).toBe(true);
    expect(canSeeRevenue('staff')).toBe(false);
    expect(canSeeRevenue('viewer')).toBe(false);
    expect(canSeeRevenue('')).toBe(false);
    expect(canSeeRevenue(undefined)).toBe(false);
  });
});

describe('GET …/orders/counts (perf PR 2)', () => {
  const withPos = (role?: string, features: string[] = ['pos']) => ({
    businessUser: role
      ? { role, business: { enabledFeatures: features } }
      : undefined,
  });

  it('no offline review count without the pos feature (its queue would 403)', async () => {
    const { controller, service } = counts();
    await expect(
      controller.getOrderCounts('r-1', withPos('manager', ['orders'])),
    ).resolves.toMatchObject({ offlineReview: null });
    expect(service.getOrderCounts).toHaveBeenCalledWith('r-1', {
      offlineReview: false,
    });
  });

  const counts = () => {
    const service = {
      getOrderCounts: jest.fn(
        async (_b: string, opts: { offlineReview: boolean }) => ({
          pendingApproval: 2,
          open: 5,
          offlineReview: opts.offlineReview ? 1 : null,
        }),
      ),
    };
    return {
      service,
      controller: new OrderController(service as never, {} as never, {} as never),
    };
  };

  it.each(['restaurant_owner', 'manager', 'franchise_owner', 'super_admin'])(
    '%s gets the offline review count',
    async (role) => {
      const { controller, service } = counts();
      await expect(
        controller.getOrderCounts('r-1', withPos(role)),
      ).resolves.toEqual({ pendingApproval: 2, open: 5, offlineReview: 1 });
      expect(service.getOrderCounts).toHaveBeenCalledWith('r-1', {
        offlineReview: true,
      });
    },
  );

  it.each(['staff', 'accountant', undefined])(
    '%s gets the badges without the offline review count',
    async (role) => {
      const { controller, service } = counts();
      await expect(
        controller.getOrderCounts('r-1', withPos(role)),
      ).resolves.toEqual({ pendingApproval: 2, open: 5, offlineReview: null });
      expect(service.getOrderCounts).toHaveBeenCalledWith('r-1', {
        offlineReview: false,
      });
    },
  );
});
