import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// BE-PUB-07 (tracker fields, suspended check) and BE-PUB-08 (30-day
// retention) on the real CustomerOrderService with plain mocks.
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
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
import { publicOrderDiscounts } from './customer-cart-pricing';

// Pricing v3 P4: the guest plan gates read the cached access state; these
// fixtures have no subscription tables, so every feature is granted here.
jest.mock('src/lib/billing/guest-feature', () => {
  const testing = jest.requireActual<typeof GuestFeatureTesting>(
    'src/lib/billing/guest-feature.testing',
  );
  return {
    ...jest.requireActual<object>('src/lib/billing/guest-feature'),
    loadGuestFeatureState: jest.fn(() =>
      Promise.resolve(testing.grantedGuestAccess()),
    ),
  };
});

const NOW = new Date('2026-10-11T12:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const none = {} as never;

const orderRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  orderNumber: 'ORD-AB12-9F21',
  dailyNumber: 41,
  businessId: 'r-1',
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
    business: { findUnique: jest.fn().mockResolvedValue(biz) },
    payment: { findFirst: jest.fn().mockResolvedValue(null) },
    delivery: { findFirst: jest.fn().mockResolvedValue(null) },
    refund: { findMany: jest.fn().mockResolvedValue([]) },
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

describe('order tracker guest page slice (GC1)', () => {
  it('carries only the theme, social links and guest languages, from the same business read', async () => {
    const { service, prisma } = setup(
      orderRow(),
      business({
        settings: {
          palette: 'graphite',
          storefront: {
            theme: { accent: '#ffd400', mode: 'light', font: 'rounded' },
            social: { instagram: '@chaipoint', whatsapp: '98765 43210' },
            announcement: { text: 'Closed Monday', surfaces: ['online'] },
            cover: {
              url: 'https://res.cloudinary.com/luna/image/upload/v1/storefront-covers/r-1/c.jpg',
              alt: '',
            },
          },
        },
      }),
    );
    const res = await service.getOrderByToken('tok', NOW);
    expect(Object.keys(res.storefront).sort()).toEqual([
      'languages',
      'social',
      'theme',
    ]);
    expect(res.storefront.theme).toMatchObject({
      mode: 'light',
      font: 'rounded',
      basePalette: 'graphite',
    });
    expect(res.storefront.theme.accent).not.toBeNull();
    expect(res.storefront.social).toEqual([
      { platform: 'instagram', url: 'https://www.instagram.com/chaipoint/' },
      { platform: 'whatsapp', url: 'https://wa.me/919876543210' },
    ]);
    // No extra query: one business read, as before.
    expect(prisma.business.findUnique).toHaveBeenCalledTimes(1);
  });

  it('a business with no Guest pages settings gets the plain defaults, and the business block is unchanged', async () => {
    const { service } = setup(orderRow());
    const res = await service.getOrderByToken('tok', NOW);
    expect(res.storefront).toEqual({
      theme: {
        mode: 'auto',
        font: 'default',
        basePalette: 'graphite',
        accent: null,
      },
      social: [],
      languages: { offered: ['en'], default: 'en' },
    });
    expect(res.business).toEqual({
      name: 'Chai Point',
      slug: 'chai-point',
      logo: null,
      palette: 'graphite',
      timezone: 'Asia/Kolkata',
      hasPublicBoard: true,
    });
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
        // (The review routes, CX8, are covered in business-review-tracker.spec.)
        const err = await errorOf(service.cancelByCustomer('tok'));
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
        businessId: 'r-other',
        status: 'completed',
        actualCompletionTime: daysAgo(40),
      });
      const { service, prisma } = setup(old);
      prisma.business.findUnique.mockResolvedValue({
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

describe('order tracker bill: an allowlist, not a denylist (phase B hardening)', () => {
  const storedLine = {
    id: 'line-1',
    menuItemId: 'mi-1',
    name: 'Masala chai',
    quantity: 2,
    basePrice: 40,
    totalPrice: 100,
    status: 'preparing',
    categoryId: 'cat-1',
    taxCode: '996331',
    taxCategory: 'food',
    taxRate: 5,
    cancellationNote: 'staff-only note',
    cancelledBy: 'staff-1',
    stock: { ingredients: [{ id: 'ing-1', qty: 0.2 }] },
    stockOverride: true,
    cancelledAfterPrep: false,
    prepStartedAt: '2026-10-11T11:59:00.000Z',
    futureInternalField: 'secret',
    modifiers: {
      size: { id: 'opt-1', name: 'Large', price: 10, costPrice: 4 },
      addOns: [{ id: 'opt-2', name: 'Ginger', price: 0, sku: 'X' }],
      removals: ['sugar'],
      preparation: ['strong'],
      specialInstructions: 'extra hot',
      internal: 'nope',
    },
  };
  const storedPricing = {
    subtotal: 200,
    taxRate: 5,
    taxAmount: 10,
    discountAmount: 20,
    pointsDiscount: 5,
    serviceCharge: 8,
    serviceChargeRate: 4,
    total: 203,
    taxContext: { mode: 'regime', regime: 'gst', regionCode: 'KA' },
    taxBreakdown: { regime: 'gst', items: [], componentTotals: {} },
    coupon: {
      couponId: 'cpn-1',
      code: 'CHAI10',
      type: 'percent',
      value: 10,
      maxDiscount: 50,
      minOrderValue: 100,
    },
    loyaltyRedemption: { customerId: 'cus-1', points: 50 },
    futureInternalField: 'secret',
  };

  it('returns only the receipt fields of each line and of the bill', async () => {
    const { service } = setup(
      orderRow({ items: [storedLine], pricing: storedPricing }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.items).toEqual([
      {
        id: 'line-1',
        name: 'Masala chai',
        quantity: 2,
        basePrice: 40,
        totalPrice: 100,
        status: 'preparing',
        modifiers: {
          size: { name: 'Large', price: 10 },
          addOns: [{ name: 'Ginger', price: 0 }],
          removals: ['sugar'],
          preparation: ['strong'],
          specialInstructions: 'extra hot',
        },
      },
    ]);
    expect(order.pricing).toEqual({
      subtotal: 200,
      discountAmount: 20,
      pointsDiscount: 5,
      serviceCharge: 8,
      serviceChargeRate: 4,
      taxRate: 5,
      taxAmount: 10,
      total: 203,
      coupon: { code: 'CHAI10' },
    });
    const json = JSON.stringify(order);
    for (const leak of [
      'secret',
      'cus-1',
      'cpn-1',
      'ing-1',
      'staff-only note',
      'menuItemId',
      'costPrice',
      'taxContext',
    ]) {
      expect(json).not.toContain(leak);
    }
  });

  it('drops malformed values instead of passing them through', async () => {
    const { service } = setup(
      orderRow({
        items: [null, 'x', { name: 'Tea', quantity: 'two', totalPrice: 50 }],
        pricing: { total: '210', subtotal: { evil: true } },
      }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.items).toEqual([{ name: 'Tea', totalPrice: 50 }]);
    expect(order.pricing).toEqual({ total: 210 });
  });
});

describe('order tracker write routes refuse suspended / deleted businesses (phase B hardening)', () => {
  const unpaid = () =>
    orderRow({
      status: 'pending_approval',
      paymentStatus: 'pending',
      balanceDue: 210,
    });

  it.each([
    ['suspended', 403, 'BUSINESS_SUSPENDED'],
    ['deleted', 404, 'BUSINESS_NOT_FOUND'],
  ] as const)(
    'a %s business: self-report, checkout and cancel answer %i before acting (reviews: business-review-tracker.spec)',
    async (status, http, code) => {
      const report = setup(unpaid(), business({ status }));
      const r = await errorOf(
        report.service.createCustomerPayment('tok', {
          amount: 210,
          method: 'upi',
        }),
      );
      expect([
        r.getStatus(),
        (r.getResponse() as { code?: string }).code,
      ]).toEqual([http, code]);
      expect(report.prisma.payment.findFirst).not.toHaveBeenCalled();

      const checkout = setup(unpaid(), business({ status }));
      const c = await errorOf(
        checkout.service.createDodoPaymentSession(
          'tok',
          'http://localhost:5173/order/track/tok',
        ),
      );
      expect(c.getStatus()).toBe(http);

      const cancel = setup(unpaid(), business({ status }));
      const x = await errorOf(cancel.service.cancelByCustomer('tok'));
      expect(x.getStatus()).toBe(http);
      expect(cancel.orderService.cancelByCustomer).not.toHaveBeenCalled();
    },
  );

  it('a missing business row reads as deleted', async () => {
    const { service } = setup(unpaid(), null);
    const err = await errorOf(service.cancelByCustomer('tok'));
    expect(err.getStatus()).toBe(404);
  });
});

describe('place responses: discounts as an allowlist', () => {
  it('keeps code, kind and amount; drops the coupon id and a staff approver', () => {
    expect(
      publicOrderDiscounts([
        {
          id: 'd-1',
          code: 'CHAI10',
          couponId: 'cpn-1',
          type: 'percent',
          amount: 20,
          freeDelivery: false,
        },
        {
          id: 'd-2',
          type: 'fixed',
          value: 50,
          amount: 50,
          reason: 'regular',
          approvedBy: 'user-mgr-1',
        },
        null,
      ]),
    ).toEqual([
      { code: 'CHAI10', type: 'percent', amount: 20, freeDelivery: false },
      { type: 'fixed', amount: 50 },
    ]);
    expect(publicOrderDiscounts(undefined)).toEqual([]);
  });
});

describe('OFF-05a: a till order’s link (printed on a provisional bill)', () => {
  it('shows the tax invoice once synced: number, invoice date, the offline capture (date of supply), seller GSTIN', async () => {
    const { service } = setup(
      orderRow({
        orderSource: 'pos',
        paymentStatus: 'paid',
        invoiceNumber: 'INV2728/000001',
        invoicedAt: new Date('2027-03-31T18:40:00Z'),
        suppliedAt: new Date('2027-03-31T18:00:00Z'),
      }),
      business({
        businessInfo: { taxId: 'ABCDE1234F' },
        settings: {
          palette: 'graphite',
          tax: {
            registrationNumber: '29AAPFU0939F1ZR',
            legalName: 'Chai Point LLP',
          },
        },
        address: { street: '1 MG Road', city: 'Bengaluru' },
      }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.invoice).toEqual({
      number: 'INV2728/000001',
      invoicedAt: '2027-03-31T18:40:00.000Z',
      suppliedAt: '2027-03-31T18:00:00.000Z',
      legalName: 'Chai Point LLP',
      gstin: '29AAPFU0939F1ZR',
      address: '1 MG Road, Bengaluru',
    });
  });

  it('a PAN in the business info never reaches the public page (only a valid GSTIN)', async () => {
    const { service } = setup(
      orderRow({
        orderSource: 'pos',
        invoiceNumber: 'INV2728/000002',
        invoicedAt: new Date('2027-04-01T06:00:00Z'),
        suppliedAt: null,
      }),
      business({ businessInfo: { taxId: 'ABCDE1234F' } }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.invoice).toMatchObject({ gstin: null, suppliedAt: null });
  });

  it('no invoice before it is issued; never offers online payment, a payment report or cancel', async () => {
    const { service } = setup(
      orderRow({
        orderSource: 'pos',
        paymentStatus: 'pending',
        balanceDue: 210,
        invoiceNumber: null,
        invoicedAt: null,
      }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.invoice).toBeNull();
    expect(order.canPayOnline).toBe(false);
    expect(order.canSelfReport).toBe(false);
    expect(order.canCancel).toBe(false);
  });

  it('the server refuses a payment report on a till order', async () => {
    const { service } = setup(
      orderRow({
        orderSource: 'pos',
        paymentStatus: 'pending',
        balanceDue: 210,
      }),
    );
    const err = await errorOf(
      service.createCustomerPayment('tok', { amount: 210, method: 'upi' }),
    );
    expect(err.getStatus()).toBe(409);
  });
});

describe('the table bill on a table-QR tracker (QA P2-6)', () => {
  const qrRow = (overrides: Record<string, unknown> = {}) =>
    orderRow({
      orderSource: 'customer_qr',
      orderType: 'dine_in',
      tableId: 't-1',
      tableNumber: '4',
      status: 'serving',
      paymentStatus: 'pending',
      balanceDue: 210,
      createdAt: new Date('2026-10-11T11:30:00.000Z'),
      ...overrides,
    });
  const withTable = (
    order: Record<string, unknown>,
    session: Record<string, unknown> | null,
    rows: { balanceDue: number }[],
  ) => {
    const t = setup(order);
    const prisma = t.prisma as unknown as Record<string, unknown>;
    prisma.table = {
      findFirst: jest.fn().mockResolvedValue({ currentSession: session }),
    };
    (prisma.order as Record<string, unknown>).findMany = jest
      .fn()
      .mockResolvedValue(rows);
    return t;
  };

  it("sums this party's open bills, tenant- and session-scoped", async () => {
    const t = withTable(
      qrRow(),
      { startedAt: '2026-10-11T11:00:00.000Z', orderId: 'o-0' },
      [{ balanceDue: 210 }, { balanceDue: 450.5 }],
    );
    const { order } = await t.service.getOrderByToken('tok', NOW);
    expect(order.tableBill).toEqual({ balanceDue: 660.5, orders: 2 });
    const where = (
      (t.prisma as unknown as { order: { findMany: jest.Mock } }).order.findMany
        .mock.calls[0] as [{ where: Record<string, unknown> }]
    )[0].where;
    expect(where.businessId).toBe('r-1');
    expect(where.tableId).toBe('t-1');
    expect(where.AND).toBeDefined();
  });

  it('CH-2b: sums in exact decimals (a float reduce rounded 1.005 down)', async () => {
    const session = { startedAt: '2026-10-11T11:00:00.000Z', orderId: 'o-0' };
    const t = withTable(qrRow(), session, [
      { balanceDue: '1.005' as unknown as number },
    ]);
    const { order } = await t.service.getOrderByToken('tok', NOW);
    expect(order.tableBill).toEqual({ balanceDue: 1.01, orders: 1 });
    const dust = withTable(qrRow(), session, [
      { balanceDue: 0.1 },
      { balanceDue: 0.2 },
    ]);
    const res = await dust.service.getOrderByToken('tok', NOW);
    expect(res.order.tableBill).toEqual({ balanceDue: 0.3, orders: 2 });
  });

  it("is null once the guest's party has left (their order predates the session)", async () => {
    const t = withTable(
      qrRow({ createdAt: new Date('2026-10-11T09:00:00.000Z') }),
      { startedAt: '2026-10-11T11:00:00.000Z', orderId: 'o-other' },
      [{ balanceDue: 999 }],
    );
    const { order } = await t.service.getOrderByToken('tok', NOW);
    expect(order.tableBill).toBeNull();
  });

  it('is null on takeaway and online orders', async () => {
    const t = withTable(
      orderRow(),
      { startedAt: '2026-10-11T11:00:00.000Z' },
      [],
    );
    const { order } = await t.service.getOrderByToken('tok', NOW);
    expect(order.tableBill).toBeNull();
  });
});

describe('CX7: the delivery tracker map (plan §6.1, §12.2)', () => {
  const EXACT = { latitude: 18.5312345, longitude: 73.8512345 };
  const outlet = { street: '1 FC Road', city: 'Pune', lat: 18.52, lng: 73.84 };
  const deliveryRow = (overrides: Record<string, unknown> = {}) => ({
    trackingToken: 'dtok',
    status: 'in_transit',
    ...EXACT,
    estimatedMinutes: 20,
    pickedUpAt: daysAgo(0.004),
    deliveredAt: null,
    endedAt: null,
    updatedAt: daysAgo(0.004),
    riderLat: 18.5255,
    riderLng: 73.8455,
    riderLocatedAt: new Date(NOW.getTime() - 30_000),
    driver: { name: 'Ravi', phone: '+919811111111' },
    ...overrides,
  });
  const deliveryOrder = () =>
    orderRow({
      orderType: 'delivery',
      status: 'ready',
      paymentStatus: 'pending',
      balanceDue: 540,
    });

  it('never carries the exact guest pin: only the ~110 m drop area', async () => {
    const { service, prisma } = setup(
      deliveryOrder(),
      business({ address: outlet }),
    );
    prisma.delivery.findFirst.mockResolvedValue(deliveryRow());
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.deliveryArea).toEqual({ lat: 18.531, lng: 73.851 });
    const json = JSON.stringify(order);
    expect(json).not.toContain('18.5312345');
    expect(json).not.toContain('73.8512345');
    expect(json).not.toContain('18.53123');
    expect(json).not.toContain('73.85123');
    expect(json).not.toMatch(/"latitude"|"longitude"/);
  });

  it('carries the outlet pin and the fresh rider point while on the way', async () => {
    const { service, prisma } = setup(
      deliveryOrder(),
      business({ address: outlet }),
    );
    prisma.delivery.findFirst.mockResolvedValue(deliveryRow());
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.outlet).toEqual({ lat: 18.52, lng: 73.84 });
    // CX8: rounded to 3 decimals (~100 m), never the rider's ~1 m fix.
    expect(order.riderLocation).toMatchObject({ lat: 18.526, lng: 73.846 });
    expect(order.riderArriving).toBe(false);
    expect(JSON.stringify(order)).not.toContain('18.5255');
    expect(JSON.stringify(order)).not.toContain('73.8455');
    expect(order.deliveryStatus).toBe('in_transit');
  });

  it('CX8: no rider point within ~150 m of the drop pin; says arriving instead', async () => {
    const { service, prisma } = setup(
      deliveryOrder(),
      business({ address: outlet }),
    );
    // ~100 m north of the exact drop pin (18.5312345, 73.8512345).
    prisma.delivery.findFirst.mockResolvedValue(
      deliveryRow({ riderLat: 18.5321345, riderLng: 73.8512345 }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.riderLocation).toBeNull();
    expect(order.riderArriving).toBe(true);
    const json = JSON.stringify(order);
    expect(json).not.toContain('18.532');
    expect(json).not.toContain('18.5312345');
  });

  it('CX8: a rider ~200 m out still shows, rounded', async () => {
    const { service, prisma } = setup(
      deliveryOrder(),
      business({ address: outlet }),
    );
    prisma.delivery.findFirst.mockResolvedValue(
      deliveryRow({ riderLat: 18.5330345, riderLng: 73.8512345 }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.riderArriving).toBe(false);
    expect(order.riderLocation).toMatchObject({ lat: 18.533, lng: 73.851 });
  });

  it('no outlet pin when the owner hides the map on their guest pages', async () => {
    const { service, prisma } = setup(
      deliveryOrder(),
      business({
        address: outlet,
        settings: { storefront: { contactVisibility: { map: false } } },
      }),
    );
    prisma.delivery.findFirst.mockResolvedValue(deliveryRow());
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.outlet).toBeNull();
  });

  it('no outlet pin on a counter order', async () => {
    const { service } = setup(orderRow(), business({ address: outlet }));
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.outlet).toBeNull();
  });

  it.each([
    ['picked up', { status: 'picked_up' }],
    ['a stale point', { riderLocatedAt: new Date(NOW.getTime() - 3 * 60_000) }],
    [
      'delivered (the columns are cleared then; even a leftover is never shown)',
      { status: 'delivered', deliveredAt: NOW, endedAt: NOW },
    ],
  ])('no rider point when %s', async (_, overrides) => {
    const { service, prisma } = setup(
      deliveryOrder(),
      business({ address: outlet }),
    );
    prisma.delivery.findFirst.mockResolvedValue(deliveryRow(overrides));
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.riderLocation).toBeNull();
  });
});

describe('QA-5: the tracker payment block and review after delivery', () => {
  const codOrder = (over: Record<string, unknown> = {}) =>
    orderRow({
      orderType: 'delivery',
      status: 'serving',
      paymentStatus: 'pending',
      balanceDue: 586.96,
      customerInfo: { trackingToken: 'tok', paymentMethod: 'cash' },
      ...over,
    });
  const del = (status: string, extra: Record<string, unknown> = {}) => ({
    trackingToken: 'dtok',
    status,
    latitude: null,
    longitude: null,
    estimatedMinutes: 20,
    pickedUpAt: null,
    deliveredAt: null,
    endedAt: null,
    updatedAt: NOW,
    riderLat: null,
    riderLng: null,
    riderLocatedAt: null,
    resolution: null,
    driver: { name: 'Ravi', phone: '+919811111111' },
    ...extra,
  });

  it('COD on the way: "Pay the rider", never "I’ve already paid"', async () => {
    const { service, prisma } = setup(codOrder());
    prisma.delivery.findFirst.mockResolvedValue(del('in_transit'));
    const { order } = await service.getOrderByToken('tok', NOW);
    // Never online on top of paying the rider (the bill twice).
    expect(order).toMatchObject({
      payRider: true,
      canSelfReport: false,
      canPayOnline: false,
    });
  });

  it('delivered + collected: paid, no rider prompt, reviewable', async () => {
    const { service, prisma } = setup(
      codOrder({ status: 'completed', paymentStatus: 'paid', balanceDue: 0 }),
    );
    prisma.delivery.findFirst.mockResolvedValue(
      del('delivered', { deliveredAt: NOW, endedAt: NOW }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order).toMatchObject({
      paymentStatus: 'paid',
      payRider: false,
      canSelfReport: false,
      canReview: true,
    });
  });

  it('delivered while the order is still open is reviewable (P1-4)', async () => {
    const { service, prisma } = setup(codOrder({ status: 'active' }));
    prisma.delivery.findFirst.mockResolvedValue(
      del('delivered', { deliveredAt: NOW, endedAt: NOW }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.canReview).toBe(true);
  });

  it('failed: no payment prompts; says what happens next', async () => {
    const online = codOrder({
      customerInfo: { trackingToken: 'tok', paymentMethod: 'online' },
    });
    const { service, prisma } = setup(online);
    prisma.delivery.findFirst.mockResolvedValue(
      del('failed', { endedAt: NOW }),
    );
    let { order } = await service.getOrderByToken('tok', NOW);
    expect(order).toMatchObject({
      payRider: false,
      canSelfReport: false,
      deliveryResolution: null,
    });
    prisma.delivery.findFirst.mockResolvedValue(
      del('failed', { endedAt: NOW, resolution: 'pickup' }),
    );
    ({ order } = await service.getOrderByToken('tok', NOW));
    expect(order.deliveryResolution).toBe('pickup');
  });

  it('pay at pickup waiting for acceptance: no "I’ve already paid"', async () => {
    const { service } = setup(
      codOrder({ orderType: 'takeaway', status: 'pending_approval' }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order).toMatchObject({ canSelfReport: false, payRider: false });
  });
});
