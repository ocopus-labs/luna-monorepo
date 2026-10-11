// BE-PUB-07 (tracker fields, suspended check) and BE-PUB-08 (30-day
// retention) on the real CustomerOrderService with plain mocks.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/qr/qr.service', () => ({
  QrService: class QrService {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/subscription/dodo/dodo.service', () => ({
  DodoService: class DodoService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/order/order.service', () => ({
  OrderService: class OrderService {},
}));
jest.mock('src/modules/inventory/stock-availability.service', () => ({
  StockAvailabilityService: class StockAvailabilityService {},
}));

import { HttpException } from '@nestjs/common';
import {
  CustomerOrderService,
  ORDER_TRACKING_TTL_DAYS,
  orderTrackingEndedAt,
  orderTrackingExpired,
} from './customer-order.service';

const NOW = new Date('2026-10-11T12:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const none = {} as never;

const orderRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  orderNumber: 'ORD-AB12-9F21',
  dailyNumber: 41,
  restaurantId: 'r-1',
  status: 'preparing',
  paymentStatus: 'paid',
  orderType: 'takeaway',
  orderSource: 'online',
  balanceDue: 0,
  pricing: { total: 210, subtotal: 200, taxAmount: 10 },
  currency: 'INR',
  timestamps: {},
  trackingToken: 'tok',
  deletedAt: null,
  customerInfo: {
    trackingToken: 'tok',
    name: 'Asha Rao',
    phone: '+919876543210',
    paymentMethod: 'upi',
  },
  items: [],
  table: null,
  tableNumber: null,
  feedback: null,
  prepayRequired: false,
  createdAt: daysAgo(0.01),
  updatedAt: daysAgo(0.005),
  estimatedCompletionTime: new Date('2026-10-11T12:10:00.000Z'),
  actualCompletionTime: null,
  ...overrides,
});

const business = (overrides: Record<string, unknown> = {}) => ({
  name: 'Chai Point',
  slug: 'chai-point',
  logo: null,
  status: 'active',
  timezone: 'UTC',
  settings: { palette: 'graphite', display: { publicBoard: true } },
  ...overrides,
});

function setup(
  order: Record<string, unknown> | null,
  biz: Record<string, unknown> | null = business(),
) {
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(order) },
    restaurant: { findUnique: jest.fn().mockResolvedValue(biz) },
    payment: { findFirst: jest.fn().mockResolvedValue(null) },
    delivery: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const orderService = { cancelByCustomer: jest.fn() };
  const service = new CustomerOrderService(
    prisma as never,
    none,
    none,
    none,
    { isOrderPaymentConfigured: () => true } as never,
    none,
    orderService as never,
  );
  return { service, prisma, orderService };
}

const errorOf = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

describe('order tracker fields (BE-PUB-07)', () => {
  it('returns the board/receipt call number, the ready-by time and the business clock', async () => {
    const { service } = setup(orderRow());
    const { order, business: b } = await service.getOrderByToken('tok', NOW);
    expect(order.callNumber).toBe('41');
    expect(order.estimatedReadyAt).toBe('2026-10-11T12:10:00.000Z');
    expect(order.readyAt).toBeNull();
    expect(b).toEqual({
      name: 'Chai Point',
      slug: 'chai-point',
      logo: null,
      palette: 'graphite',
      // Stored UTC = never set (D19).
      timezone: 'Asia/Kolkata',
      hasPublicBoard: true,
    });
  });

  it('falls back to the last four of the order number without a daily number (D7)', async () => {
    const { service } = setup(orderRow({ dailyNumber: null }));
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.callNumber).toBe('9F21');
  });

  it('keeps a real stored zone and reports the board off when it is off', async () => {
    const { service } = setup(
      orderRow(),
      business({ timezone: 'Asia/Dubai', settings: {} }),
    );
    const { business: b } = await service.getOrderByToken('tok', NOW);
    expect(b.timezone).toBe('Asia/Dubai');
    expect(b.hasPublicBoard).toBe(false);
  });

  it('readyAt comes from the ready stamp, else the last update while ready', async () => {
    const stamped = setup(
      orderRow({
        status: 'ready',
        timestamps: { readyAt: '2026-10-11T11:58:00.000Z' },
      }),
    );
    const a = (await stamped.service.getOrderByToken('tok', NOW)).order;
    expect(a.readyAt).toBe('2026-10-11T11:58:00.000Z');
    // Ready: no "ready by" estimate any more.
    expect(a.estimatedReadyAt).toBeNull();

    const unstamped = setup(orderRow({ status: 'serving' }));
    const b = (await unstamped.service.getOrderByToken('tok', NOW)).order;
    expect(b.readyAt).toBe(daysAgo(0.005).toISOString());
  });

  it('carries the completion time on a completed order only', async () => {
    const done = setup(
      orderRow({ status: 'completed', actualCompletionTime: daysAgo(0.001) }),
    );
    expect(
      (await done.service.getOrderByToken('tok', NOW)).order.completedAt,
    ).toBe(daysAgo(0.001).toISOString());
    const open = setup(orderRow());
    expect(
      (await open.service.getOrderByToken('tok', NOW)).order.completedAt,
    ).toBeNull();
  });

  it('gives no ready-by estimate for delivery or a finished order', async () => {
    for (const row of [
      orderRow({ orderType: 'delivery' }),
      orderRow({ status: 'completed', actualCompletionTime: daysAgo(0.001) }),
      orderRow({ status: 'cancelled' }),
      orderRow({ estimatedCompletionTime: null }),
    ]) {
      const { service } = setup(row);
      const { order } = await service.getOrderByToken('tok', NOW);
      expect(order.estimatedReadyAt).toBeNull();
    }
  });

  it("never carries the guest's name or phone", async () => {
    const { service } = setup(orderRow());
    const view = await service.getOrderByToken('tok', NOW);
    const json = JSON.stringify(view);
    expect(json).not.toContain('Asha');
    expect(json).not.toContain('+9198');
    expect(view.business).not.toHaveProperty('phone');
  });

  it('403s a suspended business and 404s a deleted or missing one on GET', async () => {
    const suspended = await errorOf(
      setup(
        orderRow(),
        business({ status: 'suspended' }),
      ).service.getOrderByToken('tok', NOW),
    );
    expect(suspended.getStatus()).toBe(403);
    expect(suspended.getResponse()).toMatchObject({
      code: 'BUSINESS_SUSPENDED',
    });

    for (const biz of [business({ status: 'deleted' }), null]) {
      const err = await errorOf(
        setup(orderRow(), biz).service.getOrderByToken('tok', NOW),
      );
      expect(err.getStatus()).toBe(404);
      expect(err.getResponse()).toMatchObject({ code: 'BUSINESS_NOT_FOUND' });
    }
  });

  it('a suspended business answers its blocked code even for an expired link', async () => {
    const old = orderRow({
      status: 'completed',
      actualCompletionTime: daysAgo(40),
    });
    const err = await errorOf(
      setup(old, business({ status: 'suspended' })).service.getOrderByToken(
        'tok',
        NOW,
      ),
    );
    expect(err.getStatus()).toBe(403);
  });
});

describe('order tracker retention (BE-PUB-08, D10)', () => {
  it('is 30 days', () => {
    expect(ORDER_TRACKING_TTL_DAYS).toBe(30);
  });

  it('serves the full view 29 days after the order ended', async () => {
    const { service } = setup(
      orderRow({ status: 'completed', actualCompletionTime: daysAgo(29) }),
    );
    const view = await service.getOrderByToken('tok', NOW);
    expect(view.order.status).toBe('completed');
    expect(view.order.pricing).toMatchObject({ total: 210 });
  });

  it('answers 410 TRACKING_EXPIRED with the business name and slug only at 31 days', async () => {
    const { service } = setup(
      orderRow({ status: 'completed', actualCompletionTime: daysAgo(31) }),
    );
    const err = await errorOf(service.getOrderByToken('tok', NOW));
    expect(err.getStatus()).toBe(410);
    expect(err.getResponse()).toEqual({
      code: 'TRACKING_EXPIRED',
      message: 'This order is closed.',
      details: { business: { name: 'Chai Point', slug: 'chai-point' } },
    });
    const json = JSON.stringify(err.getResponse());
    for (const leak of ['Asha', '+9198', 'ORD-', '210', 'o-1', '41']) {
      expect(json).not.toContain(leak);
    }
  });

  it('dates a cancelled order from its cancel stamp, not a later update', async () => {
    const cancelled = orderRow({
      status: 'cancelled',
      timestamps: { cancelledAt: daysAgo(31).toISOString() },
      updatedAt: daysAgo(1),
    });
    const err = await errorOf(
      setup(cancelled).service.getOrderByToken('tok', NOW),
    );
    expect(err.getStatus()).toBe(410);

    const recent = orderRow({
      status: 'cancelled',
      timestamps: { cancelledAt: daysAgo(29).toISOString() },
      updatedAt: daysAgo(29),
    });
    await expect(
      setup(recent).service.getOrderByToken('tok', NOW),
    ).resolves.toBeDefined();
  });

  it('never expires an open order, however old', async () => {
    for (const status of [
      'pending_approval',
      'preparing',
      'ready',
      'serving',
    ]) {
      const { service } = setup(
        orderRow({ status, createdAt: daysAgo(90), updatedAt: daysAgo(90) }),
      );
      await expect(service.getOrderByToken('tok', NOW)).resolves.toBeDefined();
    }
  });

  it('410s every token route once expired, before acting', async () => {
    jest.useFakeTimers({ now: NOW });
    try {
      const old = () =>
        orderRow({
          status: 'completed',
          paymentStatus: 'pending',
          balanceDue: 210,
          actualCompletionTime: daysAgo(31),
        });
      const cancel = setup(old());
      expect(
        (await errorOf(cancel.service.cancelByCustomer('tok'))).getStatus(),
      ).toBe(410);
      expect(cancel.orderService.cancelByCustomer).not.toHaveBeenCalled();

      const report = setup(old());
      expect(
        (
          await errorOf(
            report.service.createCustomerPayment('tok', {
              amount: 210,
              method: 'upi',
            }),
          )
        ).getStatus(),
      ).toBe(410);
      expect(report.prisma.payment.findFirst).not.toHaveBeenCalled();

      const feedback = setup(old());
      expect(
        (
          await errorOf(feedback.service.submitFeedback('tok', { rating: 5 }))
        ).getStatus(),
      ).toBe(410);

      const checkout = setup(old());
      expect(
        (
          await errorOf(
            checkout.service.createDodoPaymentSession(
              'tok',
              'http://localhost:5173/order/track/tok',
            ),
          )
        ).getStatus(),
      ).toBe(410);
    } finally {
      jest.useRealTimers();
    }
  });

  it('an expired link on a deleted or suspended business answers its blocked code, not its name', async () => {
    jest.useFakeTimers({ now: NOW });
    try {
      const old = orderRow({
        status: 'completed',
        actualCompletionTime: daysAgo(40),
      });
      for (const [status, code] of [
        ['deleted', 404],
        ['suspended', 403],
      ] as const) {
        const { service } = setup(old, business({ status }));
        const err = await errorOf(service.submitFeedback('tok', { rating: 5 }));
        expect(err.getStatus()).toBe(code);
        expect(JSON.stringify(err.getResponse())).not.toContain('chai-point');
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it("payment QR: another business's expired token is a 404 on this slug, not that business's name", async () => {
    jest.useFakeTimers({ now: NOW });
    try {
      const old = orderRow({
        restaurantId: 'r-other',
        status: 'completed',
        actualCompletionTime: daysAgo(40),
      });
      const { service, prisma } = setup(old);
      prisma.restaurant.findUnique.mockResolvedValue({
        id: 'r-1',
        status: 'active',
        name: 'Chai Point',
        slug: 'chai-point',
      });
      const err = await errorOf(
        service.generatePublicPaymentQr(
          'chai-point',
          undefined,
          undefined,
          'tok',
        ),
      );
      expect(err.getStatus()).toBe(404);
    } finally {
      jest.useRealTimers();
    }
  });

  it('still serves the token routes at 29 days (feedback goes through)', async () => {
    jest.useFakeTimers({ now: NOW });
    try {
      const { service, prisma } = setup(
        orderRow({ status: 'completed', actualCompletionTime: daysAgo(29) }),
      );
      (prisma.order as Record<string, unknown>).update = jest
        .fn()
        .mockResolvedValue({});
      (prisma.order as Record<string, unknown>).updateMany = jest
        .fn()
        .mockResolvedValue({ count: 1 });
      let status = 0;
      try {
        await service.submitFeedback('tok', { rating: 5 });
      } catch (e) {
        status = e instanceof HttpException ? e.getStatus() : -1;
      }
      // Whatever feedback does next, it isn't the retention refusal.
      expect(status).not.toBe(410);
    } finally {
      jest.useRealTimers();
    }
  });

  it('orderTrackingEndedAt: completion time first, null while open', () => {
    expect(
      orderTrackingEndedAt({
        status: 'completed',
        actualCompletionTime: daysAgo(10),
        timestamps: { cancelledAt: daysAgo(2).toISOString() },
        updatedAt: daysAgo(1),
      }),
    ).toEqual(daysAgo(10));
    expect(
      orderTrackingEndedAt({ status: 'refunded', updatedAt: daysAgo(3) }),
    ).toEqual(daysAgo(3));
    expect(
      orderTrackingEndedAt({ status: 'preparing', updatedAt: daysAgo(99) }),
    ).toBeNull();
    expect(
      orderTrackingExpired(
        {
          status: 'completed',
          actualCompletionTime: daysAgo(30.01),
          updatedAt: NOW,
        },
        NOW,
      ),
    ).toBe(true);
    expect(
      orderTrackingExpired(
        {
          status: 'completed',
          actualCompletionTime: daysAgo(29.99),
          updatedAt: NOW,
        },
        NOW,
      ),
    ).toBe(false);
  });
});
