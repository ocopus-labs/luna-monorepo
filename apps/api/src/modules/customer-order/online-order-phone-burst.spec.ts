import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
// BND-3b: the services import these barrels; keep them to the names used.
jest.mock('src/modules/order', () =>
  require('../../../test/helpers/customer-order-barrels').orderBarrel(),
);
jest.mock('src/modules/tax', () =>
  require('../../../test/helpers/customer-order-barrels').taxBarrel(),
);
jest.mock('src/modules/subscription', () =>
  require('../../../test/helpers/customer-order-barrels').subscriptionBarrel(),
);
jest.mock('src/modules/inventory', () =>
  require('../../../test/helpers/customer-order-barrels').inventoryBarrel(),
);
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
// Online checkout's per-phone burst (QA P2-11): one phone places at most 3
// online orders at a business in 10 minutes; the 4th is 429 ORDER_PHONE_LIMIT
// (it used to be a bare 400), keyed on the canonical number; only placed
// orders count and an idempotent retry is never refused. Same harness as
// checkout-idempotency.spec.ts.
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 1, businessDay: '2026-10-07' }),
}));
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
jest.mock('src/modules/tax/utils/tax-calculator', () => ({
  calculateTaxForOrder: jest.fn(),
}));
jest.mock('src/modules/payment-credentials', () => ({
  PaymentCredentialsService: class PaymentCredentialsService {},
}));
jest.mock('src/modules/payment/gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/payment', () => ({
  ...require('../../../test/helpers/customer-order-barrels').paymentBarrel(),
  RazorpayService: class RazorpayService {},
  RazorpaySettlementService: class RazorpaySettlementService {},
}));
jest.mock('src/modules/customer-auth', () => ({
  CustomerLinkerService: class CustomerLinkerService {},
}));
jest.mock('src/modules/coupon', () => ({
  CouponService: class CouponService {},
}));
jest.mock('src/lib/crypto', () => ({
  // The real guest-contact sealing (compliance PR-2).
  ...jest.requireActual('src/lib/crypto/contact-seal'),
  buildEncryptedCustomerPii: () => ({ phone: 'enc' }),
  customerPhoneIndex: () => 'idx',
  // The real find-or-create (E.164 + index lookup, P2002 re-read): it only
  // touches `db.customer`, which these fakes provide.
  findOrCreateCustomerByPhone: jest.requireActual('src/lib/crypto/customer-pii')
    .findOrCreateCustomerByPhone,
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  assertBusinessPubliclyUsable: jest.requireActual(
    'src/lib/common/utils/access-cache.util',
  ).assertBusinessPubliclyUsable,
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => 'PAY-TEST',
  normalizePhone: (p: string) => p,
  phoneKey: (p: string) => p,
}));

import { HttpException } from '@nestjs/common';
import { OnlineOrderService } from './online-order.service';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';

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

const none = {} as never;

function world() {
  const { store } = createFakeOrderStore(
    withStaleCatalogReads({
      business: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r-1',
          name: 'Shop',
          status: 'active',
          currency: 'INR',
          settings: {
            taxRate: '5',
            ordering: {
              onlineOrdering: {
                enabled: true,
                acceptsTakeaway: true,
                acceptsDelivery: true,
                acceptedPaymentMethods: ['cash'],
                estimatedPrepTime: 25,
              },
            },
          },
        }),
      },
      catalogHead: {
        findFirst: jest.fn().mockResolvedValue({
          categories: {
            items: [
              {
                id: 'm-1',
                name: 'Burger',
                price: 100,
                isAvailable: true,
                categoryId: 'c-1',
              },
            ],
          },
        }),
      },
      customer: {
        findFirst: jest.fn().mockResolvedValue({ id: 'cust-1' }),
        findUnique: jest.fn().mockResolvedValue({ id: 'cust-1' }),
        create: jest.fn(),
      },
    }),
  );
  const online = new OnlineOrderService(
    store.client,
    { emitOrderCreated: jest.fn() } as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
      incrementOrderUsage: jest.fn(),
    } as never,
    none,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    none,
    { getCredential: jest.fn().mockResolvedValue(null) } as never,
    none,
    none,
    none,
    none,
    none,
    undefined,
    { emit: jest.fn() } as never,
  );
  return { store, online };
}

let keySeq = 0;
const body = (extra: Record<string, unknown> = {}) =>
  ({
    items: [{ menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 100 }],
    orderType: 'takeaway',
    customerName: 'Asha',
    customerPhone: '+919800000001',
    paymentMethod: 'cash',
    idempotencyKey: `chk-${String(keySeq++).padStart(6, '0')}`,
    ...extra,
  }) as never;

const codeOf = (err: any) => err?.getResponse?.()?.code;

describe('online checkout — per-phone burst (QA P2-11)', () => {
  it('the 4th order from one phone in 10 minutes, in any formatting: 429 ORDER_PHONE_LIMIT, nothing written', async () => {
    const { online, store } = world();
    for (const phone of ['+91 98000 00001', '09800000001', '9800000001']) {
      await online.checkout('shop', body({ customerPhone: phone }));
    }
    expect(store.orders).toHaveLength(3);
    const err = await online
      .checkout('shop', body({ customerPhone: '+919800000001' }))
      .catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(codeOf(err)).toBe('ORDER_PHONE_LIMIT');
    expect(err.getResponse().retryAfter).toBeGreaterThan(0);
    expect(store.orders).toHaveLength(3);
  });

  it('another phone still checks out', async () => {
    const { online, store } = world();
    for (let i = 0; i < 3; i++) await online.checkout('shop', body());
    await online.checkout('shop', body({ customerPhone: '+919800000002' }));
    expect(store.orders).toHaveLength(4);
  });

  it('a retry of a placed checkout (same key) replays even with the phone at its cap, and uses no budget', async () => {
    const { online, store } = world();
    const first = body();
    const placed = await online.checkout('shop', first);
    await online.checkout('shop', body());
    await online.checkout('shop', body());
    const replay = await online.checkout('shop', first);
    expect(replay.order.id).toBe(placed.order.id);
    expect(store.orders).toHaveLength(3);
  });

  it('refused attempts use no budget: 3 refused checkouts, then 3 placed', async () => {
    const { online, store } = world();
    for (let i = 0; i < 3; i++) {
      // Refused after the burst check: a menu item that doesn't exist.
      await expect(
        online.checkout(
          'shop',
          body({
            items: [
              { menuItemId: 'nope', name: 'X', quantity: 1, basePrice: 1 },
            ],
          }),
        ),
      ).rejects.toBeDefined();
    }
    for (let i = 0; i < 3; i++) await online.checkout('shop', body());
    expect(store.orders).toHaveLength(3);
  });
});
