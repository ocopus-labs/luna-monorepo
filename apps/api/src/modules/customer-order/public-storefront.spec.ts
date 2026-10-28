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
// Real OnlineOrderService / CustomerOrderService with plain mocks: M4 public
// status checks, CUS-04 server-side Stripe amount, 7c credentials removed
// mid-checkout, CUS-09 encrypted Customer PII on the QR self-order path.
// The daily call number has its own spec (daily-number.util.spec).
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
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  assertBusinessPubliclyUsable: jest.requireActual(
    'src/lib/common/utils/access-cache.util',
  ).assertBusinessPubliclyUsable,
  generateOrderNumber: () => 'ORD-TEST',
  generatePaymentNumber: () => 'PAY-TEST',
  normalizePhone: jest.requireActual('src/lib/common/utils/phone.util')
    .normalizePhone,
  phoneKey: (p: string) => p,
}));

import {
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { resolveBusinessPalette } from '@ocopus/domain';
import { OnlineOrderService } from './online-order.service';
import { CustomerOrderService } from './customer-order.service';
import { blindIndex } from 'src/lib/crypto';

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
import { loadGuestFeatureState } from 'src/lib/billing/guest-feature';
import {
  freeGuestAccess,
  grantedGuestAccess,
} from 'src/lib/billing/guest-feature.testing';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';

const none = {} as never;

/**
 * A `$transaction` whose tx takes the order lock and records what
 * `markPaymentStarted` writes (money-path review B1).
 */
function lockedTx(locked: Record<string, unknown> = {}) {
  const writes: any[] = [];
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ id: 'o-1' }]),
    order: {
      findFirst: jest.fn().mockResolvedValue({
        timestamps: {},
        status: 'pending_approval',
        paymentStatus: 'pending',
        balanceDue: 100,
        ...locked,
      }),
      updateMany: jest.fn(async (args: any) => {
        writes.push(args);
        return { count: 1 };
      }),
    },
  };
  return {
    writes,
    $transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
  };
}

const restaurantWith = (
  status: string,
  extra: Record<string, unknown> = {},
) => ({
  id: 'r-1',
  status,
  name: 'Cafe',
  currency: 'INR',
  settings: {
    ordering: { selfOrderEnabled: true, onlineOrdering: { enabled: true } },
  },
  ...extra,
});

function onlineService(
  prisma: Record<string, any>,
  extra: { stripe?: any; credentials?: any; razorpay?: any } = {},
) {
  return new OnlineOrderService(
    prisma as never,
    none,
    none,
    { isOrderPaymentConfigured: () => false } as never,
    none,
    none,
    (extra.credentials ?? {
      getCredential: jest
        .fn()
        .mockResolvedValue({ enabled: true, secretKey: 'sk' }),
    }) as never,
    (extra.stripe ?? {}) as never,
    (extra.razorpay ?? {}) as never,
    none,
    none,
    none,
  );
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('M4: public storefront refuses suspended / deleted businesses', () => {
  it('online menu: suspended → 403 BUSINESS_SUSPENDED, deleted → 404, missing → 404', async () => {
    const findUnique = jest.fn();
    const service = onlineService({ business: { findUnique } });

    findUnique.mockResolvedValueOnce(restaurantWith('suspended'));
    const suspended = await service.getOnlineMenu('cafe').catch((e) => e);
    expect(suspended).toBeInstanceOf(ForbiddenException);
    expect(suspended.getResponse()).toMatchObject({
      code: 'BUSINESS_SUSPENDED',
    });

    findUnique.mockResolvedValueOnce(restaurantWith('deleted'));
    await expect(service.getOnlineMenu('cafe')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    findUnique.mockResolvedValueOnce(null);
    await expect(service.getOnlineMenu('cafe')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    // The status is selected so the check can't pass by omission.
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ status: true }),
      }),
    );
  });

  it('online checkout payment endpoints refuse a suspended business before touching the order', async () => {
    const order = { findFirst: jest.fn() };
    const service = onlineService({
      business: {
        findUnique: jest.fn().mockResolvedValue(restaurantWith('suspended')),
      },
      order,
    });
    await expect(
      service.createOnlineStripeIntent('cafe', { orderId: 'o-1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.createOnlineRazorpayOrder('cafe', {
        orderId: 'o-1',
        amount: 10,
        currency: 'INR',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(order.findFirst).not.toHaveBeenCalled();
  });

  it('QR self-order menu refuses a suspended business', async () => {
    const service = new CustomerOrderService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('suspended')),
        },
      } as never,
      none,
      none,
      none,
      none,
      none,
    );
    await expect(service.getPublicMenu('cafe')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.getPublicBusinessInfo('cafe')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('an active business is served', async () => {
    const service = onlineService(
      withStaleCatalogReads({
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        catalogHead: { findFirst: jest.fn().mockResolvedValue(null) },
      }),
    );
    await expect(service.getOnlineMenu('cafe')).resolves.toEqual({
      categories: [],
    });
  });
});

describe('BE-43: public menus embed each item’s attached modifier groups', () => {
  const menu = {
    categories: [{ id: 'c1', name: 'Mains', isActive: true }],
    items: [
      {
        id: 'i1',
        categoryId: 'c1',
        name: 'Burger',
        price: 100,
        modifierGroupIds: ['g2', 'gone', 'g1'],
      },
      { id: 'i2', categoryId: 'c1', name: 'Fries', price: 50 },
    ],
    modifierGroups: [
      { id: 'g1', name: 'Sauces', options: [] },
      { id: 'g2', name: 'Cheese', options: [] },
    ],
  };
  const prisma = () =>
    withStaleCatalogReads({
      business: {
        findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
      },
      catalogHead: {
        findFirst: jest.fn().mockResolvedValue({ categories: menu }),
      },
      menuItemReview: { groupBy: jest.fn().mockResolvedValue([]) },
    });
  const groupNames = (res: { categories: { items: any[] }[] }) =>
    res.categories[0].items.map((i) =>
      (i.modifierGroups as { name: string }[]).map((g) => g.name),
    );

  it('online menu: in the item’s order, dangling ids skipped, [] when none', async () => {
    const db = prisma();
    const res = await onlineService(db).getOnlineMenu('cafe');
    expect(groupNames(res)).toEqual([['Cheese', 'Sauces'], []]);
    // The same (oldest) menu row staff edits.
    expect(db.catalogHead.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: 'asc' } }),
    );
  });

  it('QR self-order menu embeds them too', async () => {
    const service = new CustomerOrderService(
      prisma() as never,
      none,
      none,
      none,
      none,
      none,
    );
    const res = await service.getPublicMenu('cafe');
    expect(groupNames(res)).toEqual([['Cheese', 'Sauces'], []]);
  });
});

describe('pricing v3 §3.1: paying for an existing online order is never plan-gated', () => {
  it('a Free business (plan dropped after the order) still gets its Stripe intent', async () => {
    jest.mocked(loadGuestFeatureState).mockClear();
    jest.mocked(loadGuestFeatureState).mockResolvedValue(freeGuestAccess());
    try {
      const stripe = {
        createPaymentIntentForBusiness: jest
          .fn()
          .mockResolvedValue({ intentId: 'pi_1', clientSecret: 'cs_1' }),
      };
      const locked = lockedTx();
      const service = onlineService(
        {
          business: {
            findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
          },
          order: {
            findFirst: jest.fn().mockResolvedValue({
              id: 'o-1',
              status: 'pending_approval',
              paymentStatus: 'pending',
              balanceDue: 2000,
              currency: 'INR',
              pricing: { total: 2000 },
            }),
          },
          $transaction: locked.$transaction,
        },
        { stripe },
      );
      await expect(
        service.createOnlineStripeIntent('cafe', { orderId: 'o-1' }),
      ).resolves.toMatchObject({ amount: 2000 });
      expect(loadGuestFeatureState).not.toHaveBeenCalled();
    } finally {
      jest
        .mocked(loadGuestFeatureState)
        .mockImplementation(() => Promise.resolve(grantedGuestAccess()));
    }
  });
});

describe('CUS-04: online Stripe intent is created for the server amount', () => {
  it('ignores the client currency and charges the order balance in the order currency', async () => {
    const stripe = {
      createPaymentIntentForBusiness: jest
        .fn()
        .mockResolvedValue({ intentId: 'pi_1', clientSecret: 'cs_1' }),
    };
    const locked = lockedTx();
    const service = onlineService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        order: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'o-1',
            status: 'pending_approval',
            paymentStatus: 'pending',
            balanceDue: 2000,
            currency: 'INR',
            pricing: { total: 2000 },
          }),
        },
        $transaction: locked.$transaction,
      },
      { stripe },
    );

    const result = await service.createOnlineStripeIntent('cafe', {
      orderId: 'o-1',
      amount: 2000,
      currency: 'USD',
    });

    expect(stripe.createPaymentIntentForBusiness).toHaveBeenCalledWith('r-1', {
      amount: 200000,
      currency: 'INR',
      orderId: 'o-1',
      customerEmail: undefined,
      metadata: { source: 'online_order', slug: 'cafe' },
    });
    expect(result).toMatchObject({ amount: 2000, currency: 'INR' });
    // B1: the started payment is on the order, so a cancel can't run under it.
    expect(locked.writes[0]).toMatchObject({
      where: { id: 'o-1', businessId: 'r-1' },
      data: { timestamps: { paymentStartedVia: 'stripe' } },
    });
  });

  it('CH-1b: a client amount that is not the balance is refused before any charge (was ignored)', async () => {
    const stripe = { createPaymentIntentForBusiness: jest.fn() };
    const locked = lockedTx();
    const service = onlineService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        order: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'o-1',
            status: 'pending_approval',
            paymentStatus: 'pending',
            balanceDue: 2000,
            currency: 'INR',
            pricing: { total: 2000 },
          }),
        },
        $transaction: locked.$transaction,
      },
      { stripe },
    );
    await expect(
      service.createOnlineStripeIntent('cafe', { orderId: 'o-1', amount: 1 }),
    ).rejects.toThrow('Amount mismatch');
    expect(stripe.createPaymentIntentForBusiness).not.toHaveBeenCalled();
    expect(locked.writes).toHaveLength(0);
  });

  it('7c: a business without its own Stripe keys gets PAYMENTS_UNAVAILABLE ("contact the restaurant")', async () => {
    const stripe = { createPaymentIntentForBusiness: jest.fn() };
    const service = onlineService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        order: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'o-1',
            status: 'pending_approval',
            balanceDue: 100,
            currency: 'INR',
          }),
        },
      },
      {
        stripe,
        credentials: { getCredential: jest.fn().mockResolvedValue(null) },
      },
    );
    const err = await service
      .createOnlineStripeIntent('cafe', { orderId: 'o-1' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.getResponse()).toMatchObject({ code: 'PAYMENTS_UNAVAILABLE' });
    expect(stripe.createPaymentIntentForBusiness).not.toHaveBeenCalled();
  });
});

describe('7c: Razorpay keys removed mid-checkout', () => {
  it('a verify that fails because the keys are gone raises a persisted alert and PAYMENT_NOT_APPLIED', async () => {
    const auditLog = {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    };
    const service = onlineService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        order: { findFirst: jest.fn().mockResolvedValue({ id: 'o-1' }) },
        auditLog,
      },
      {
        razorpay: {
          verifyPaymentSignatureForBusiness: jest.fn().mockResolvedValue(false),
        },
        credentials: { getCredential: jest.fn().mockResolvedValue(null) },
      },
    );

    const err = await service
      .verifyOnlineRazorpayPayment('cafe', {
        orderId: 'o-1',
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: 'sig',
      })
      .catch((e) => e);

    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ code: 'PAYMENT_NOT_APPLIED' });
    expect(auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        businessId: 'r-1',
        action: 'payment.capture_unapplied',
        resourceId: 'pay_1',
        details: expect.objectContaining({ reason: 'credentials_missing' }),
      }),
    });
  });
});

describe('CUS-09: QR self-order writes encrypted Customer PII', () => {
  const ENV = { ...process.env };
  beforeAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = 'a'.repeat(64);
    process.env.BLIND_INDEX_KEY = 'b'.repeat(64);
  });
  afterAll(() => {
    process.env = ENV;
  });

  it('stores the phone as ciphertext with a blind index, and finds the customer by that index', async () => {
    const customer = {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn(),
      create: jest.fn(async ({ data }) => ({ id: 'c-1', ...data })),
    };
    const tx = {
      order: {
        create: jest.fn(async ({ data }) => ({ id: 'o-1', ...data })),
      },
      auditLog: { create: jest.fn() },
    };
    const prisma = withStaleCatalogReads({
      business: {
        findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
      },
      table: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 't-1', status: 'occupied' }),
      },
      catalogHead: {
        findFirst: jest.fn().mockResolvedValue({
          categories: { items: [{ id: 'm-1', name: 'Tea', price: 20 }] },
        }),
      },
      order: {
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      qrBlock: { findFirst: jest.fn().mockResolvedValue(null) },
      customer,
      $transaction: (cb: (t: typeof tx) => unknown) => cb(tx),
    });
    const service = new CustomerOrderService(
      prisma as never,
      { emitOrderCreated: jest.fn() } as never,
      none,
      {
        checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
        incrementOrderUsage: jest.fn(),
      } as never,
      none,
      { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    );

    await service.placeCustomerOrder('cafe', {
      tableNumber: '1',
      customerName: 'Asha',
      customerPhone: '+91 98765 43210',
      items: [{ menuItemId: 'm-1', name: 'Tea', quantity: 1, basePrice: 20 }],
    } as never);

    // Lookup by blind index, never by plaintext equality on `phone`.
    // The index is over the E.164 form, so the spaced input finds the same
    // row a POS-typed `9876543210` would (BE-CUS-12); live rows only.
    expect(customer.findFirst).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        phoneIndex: blindIndex('+919876543210'),
        status: { in: ['active', 'inactive'] },
      },
    });
    expect(customer.findUnique).not.toHaveBeenCalled();
    const written = customer.create.mock.calls[0][0].data;
    expect(written.phoneIndex).toEqual(expect.any(String));
    expect(written.phoneIndex).not.toHaveLength(0);
    expect(String(written.phone)).not.toContain('98765');
    expect(written.phone).not.toBe('+91 98765 43210');
  });
});

describe('firstOrderOnly coupon preview matches recordRedemption', () => {
  it('only counts the customer’s other non-cancelled, non-deleted orders', async () => {
    // A customer whose only previous order was cancelled is still "first".
    const count = jest.fn().mockResolvedValue(0);
    const validateAndCompute = jest.fn().mockResolvedValue({
      coupon: { code: 'FIRST', description: '', discountType: 'percentage' },
      discountAmount: 10,
      freeDelivery: false,
    });
    const service = new OnlineOrderService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        customer: { findFirst: jest.fn().mockResolvedValue({ id: 'c-1' }) },
        order: { count },
      } as never,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      { validateAndCompute } as never,
      none,
    );

    // A verified phone: the identity a first-order coupon is keyed on (QA-6).
    await service.previewCoupon(
      'cafe',
      { code: 'FIRST', subtotal: 100, orderType: 'takeaway' },
      {
        id: 'end-1',
        phoneNumber: '+919800000001',
        phoneNumberVerified: true,
      },
    );

    expect(count).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        customerId: 'c-1',
        deletedAt: null,
        status: { notIn: ['cancelled'] },
      },
    });
    expect(validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'FIRST',
      expect.objectContaining({ isFirstOrder: true }),
    );
  });

  it('QA-6: with sign-in at checkout on, an unverified account is the identity (as before)', async () => {
    const validateAndCompute = jest.fn().mockResolvedValue({
      coupon: { code: 'FIRST', description: '', discountType: 'percentage' },
      discountAmount: 10,
      freeDelivery: false,
    });
    const service = new OnlineOrderService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(
            restaurantWith('active', {
              settings: {
                ordering: {
                  onlineOrdering: { enabled: true, authEnabled: true },
                },
              },
            }),
          ),
        },
        customer: { findFirst: jest.fn().mockResolvedValue(null) },
        order: { count: jest.fn().mockResolvedValue(0) },
      } as never,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      { validateAndCompute } as never,
      none,
    );
    await service.previewCoupon(
      'cafe',
      { code: 'FIRST', subtotal: 100, orderType: 'takeaway' },
      { id: 'end-g', phoneNumber: null, phoneNumberVerified: false },
    );
    expect(validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'FIRST',
      expect.objectContaining({
        endCustomerId: 'end-g',
        accountUnverified: false,
      }),
    );
  });

  it('QA-6: an unverified account (sign-in at checkout off) is no coupon identity', async () => {
    const count = jest.fn().mockResolvedValue(0);
    const validateAndCompute = jest.fn().mockResolvedValue({
      coupon: { code: 'FIRST', description: '', discountType: 'percentage' },
      discountAmount: 10,
      freeDelivery: false,
    });
    const service = new OnlineOrderService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        customer: { findFirst: jest.fn().mockResolvedValue({ id: 'c-1' }) },
        order: { count },
      } as never,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      { validateAndCompute } as never,
      none,
    );

    await service.previewCoupon(
      'cafe',
      { code: 'FIRST', subtotal: 100, orderType: 'takeaway' },
      { id: 'end-g', phoneNumber: null, phoneNumberVerified: false },
    );

    expect(count).not.toHaveBeenCalled();
    expect(validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'FIRST',
      expect.objectContaining({
        endCustomerId: undefined,
        accountUnverified: true,
      }),
    );
  });
});

describe('Dodo checkout charges the balance due (review 3)', () => {
  it('a partly paid order is charged its balance, with currency for settlement', async () => {
    const locked = lockedTx();
    const createOrderPaymentCheckout = jest
      .fn()
      .mockResolvedValue({ checkoutUrl: 'https://dodo', sessionId: 's-1' });
    const service = new CustomerOrderService(
      {
        order: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'o-1',
            orderNumber: 'ORD-1',
            businessId: 'r-1',
            status: 'active',
            paymentStatus: 'partial',
            balanceDue: 120.5,
            currency: 'INR',
            pricing: { total: 300 },
            customerInfo: { name: 'Asha', phone: '+919876543210' },
          }),
        },
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        $transaction: locked.$transaction,
      } as never,
      none,
      none,
      none,
      {
        isOrderPaymentConfigured: () => true,
        orderPaymentCurrency: () => 'INR',
        createOrderPaymentCheckout,
      } as never,
      none,
    );

    await service.createDodoPaymentSession(
      'tok',
      'http://localhost:5173/order/track/tok',
    );

    expect(createOrderPaymentCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: 'o-1',
        businessId: 'r-1',
        amountInSmallestUnit: 12050,
        currency: 'INR',
      }),
    );
    expect(locked.writes[0].data.timestamps.paymentStartedVia).toBe('dodo');
  });

  it('CUS-29: a return URL off our own frontend is refused before Dodo is called', async () => {
    const createOrderPaymentCheckout = jest.fn();
    const findUnique = jest.fn();
    const service = new CustomerOrderService(
      { order: { findUnique } } as never,
      none,
      none,
      none,
      {
        isOrderPaymentConfigured: () => true,
        orderPaymentCurrency: () => 'INR',
        createOrderPaymentCheckout,
      } as never,
      none,
    );
    const err = await service
      .createDodoPaymentSession('tok', 'https://evil.example/track')
      .catch((e) => e);
    expect(err.getResponse().code).toBe('INVALID_RETURN_URL');
    expect(createOrderPaymentCheckout).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });
});

describe('R1: a payment never starts on an order cancelled under it', () => {
  const pendingOrder = {
    id: 'o-1',
    orderNumber: 'ORD-1',
    businessId: 'r-1',
    status: 'pending_approval',
    paymentStatus: 'pending',
    balanceDue: 2000,
    currency: 'INR',
    pricing: { total: 2000 },
    customerInfo: { trackingToken: 'tok' },
  };
  // The caller's read says pending; the read under the lock says cancelled
  // (a customer cancel or the sweep committed in between).
  const cancelledUnderLock = () => lockedTx({ status: 'cancelled' });

  it('Stripe, Razorpay and Dodo all refuse before calling the gateway', async () => {
    const stripe = { createPaymentIntentForBusiness: jest.fn() };
    const razorpay = { createOrderForBusiness: jest.fn() };
    const online = onlineService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        order: { findFirst: jest.fn().mockResolvedValue(pendingOrder) },
        $transaction: cancelledUnderLock().$transaction,
      },
      { stripe, razorpay },
    );
    await expect(
      online.createOnlineStripeIntent('cafe', { orderId: 'o-1' }),
    ).rejects.toThrow('cancelled');
    await expect(
      online.createOnlineRazorpayOrder('cafe', {
        orderId: 'o-1',
        amount: 2000,
        currency: 'INR',
      }),
    ).rejects.toThrow('cancelled');
    expect(stripe.createPaymentIntentForBusiness).not.toHaveBeenCalled();
    expect(razorpay.createOrderForBusiness).not.toHaveBeenCalled();

    const createOrderPaymentCheckout = jest.fn();
    const qr = new CustomerOrderService(
      {
        order: { findUnique: jest.fn().mockResolvedValue(pendingOrder) },
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        $transaction: cancelledUnderLock().$transaction,
      } as never,
      none,
      none,
      none,
      {
        isOrderPaymentConfigured: () => true,
        orderPaymentCurrency: () => 'INR',
        createOrderPaymentCheckout,
      } as never,
      none,
    );
    await expect(
      qr.createDodoPaymentSession(
        'tok',
        'http://localhost:5173/order/track/tok',
      ),
    ).rejects.toThrow('cancelled');
    expect(createOrderPaymentCheckout).not.toHaveBeenCalled();
  });

  it('a settled order under the lock is refused too', async () => {
    const stripe = { createPaymentIntentForBusiness: jest.fn() };
    const online = onlineService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        order: { findFirst: jest.fn().mockResolvedValue(pendingOrder) },
        $transaction: lockedTx({ paymentStatus: 'paid', balanceDue: 0 })
          .$transaction,
      },
      { stripe },
    );
    await expect(
      online.createOnlineStripeIntent('cafe', { orderId: 'o-1' }),
    ).rejects.toThrow('Nothing is due');
    expect(stripe.createPaymentIntentForBusiness).not.toHaveBeenCalled();
  });
});

describe('CUS-29: the UPI QR is for the placed order’s balance', () => {
  const order = (overrides: Record<string, unknown> = {}) => ({
    id: 'o-1',
    orderNumber: 'ORD-1',
    dailyNumber: 12,
    businessId: 'r-1',
    status: 'pending_approval',
    paymentStatus: 'pending',
    balanceDue: 120,
    customerInfo: { trackingToken: 'tok' },
    ...overrides,
  });
  const qrFor = (row: unknown) => {
    const generatePaymentQr = jest.fn().mockResolvedValue({ dataUrl: 'x' });
    const service = new CustomerOrderService(
      {
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        order: {
          findUnique: jest.fn().mockResolvedValue(row ?? null),
        },
      } as never,
      none,
      { generatePaymentQr } as never,
      none,
      none,
      none,
    );
    return { service, generatePaymentQr };
  };

  it('ignores the client amount and uses balanceDue', async () => {
    const { service, generatePaymentQr } = qrFor(order());
    await service.generatePublicPaymentQr('cafe', 1, undefined, 'tok');
    expect(generatePaymentQr).toHaveBeenCalledWith('r-1', 120, 'Order 12');
  });

  it('a token from another business is a 404', async () => {
    const { service, generatePaymentQr } = qrFor(order({ businessId: 'r-2' }));
    await expect(
      service.generatePublicPaymentQr('cafe', 120, undefined, 'tok'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(generatePaymentQr).not.toHaveBeenCalled();
  });

  it('a cancelled order, nothing due, or no amount at all is refused', async () => {
    for (const [row, token, amount] of [
      [order({ status: 'cancelled' }), 'tok', 120],
      [order({ balanceDue: 0 }), 'tok', 120],
      [null, undefined, undefined],
    ] as const) {
      const { service, generatePaymentQr } = qrFor(row);
      await expect(
        service.generatePublicPaymentQr('cafe', amount, undefined, token),
      ).rejects.toMatchObject({ status: 400 });
      expect(generatePaymentQr).not.toHaveBeenCalled();
    }
  });
});

describe('U01 tracker map: a delivery order shows its area and courier', () => {
  it('rounds the drop pin to ~110 m and names the assigned rider', async () => {
    const service = new CustomerOrderService(
      {
        order: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'o-1',
            orderNumber: 'ORD-1',
            businessId: 'r-1',
            status: 'serving',
            updatedAt: new Date('2026-10-11T08:00:00Z'),
            paymentStatus: 'paid',
            orderType: 'delivery',
            balanceDue: 0,
            pricing: { total: 300 },
            timestamps: {},
            customerInfo: { trackingToken: 'tok', name: 'Asha' },
            items: [],
          }),
        },
        business: {
          findUnique: jest.fn().mockResolvedValue({
            name: 'Cafe',
            slug: 'cafe',
            logo: null,
            status: 'active',
            settings: { palette: 'graphite' },
          }),
        },
        delivery: {
          findFirst: jest.fn().mockResolvedValue({
            trackingToken: 'd-tok',
            status: 'in_transit',
            latitude: 12.971598,
            longitude: 77.594566,
            estimatedMinutes: 25,
            driver: { name: 'Ravi', phone: '+919800000000' },
          }),
        },
      } as never,
      none,
      none,
      none,
      { isOrderPaymentConfigured: () => false } as never,
      none,
    );
    const { order, business } = await service.getOrderByToken('tok');
    // The restaurant's accent paints the tracker page.
    expect(business?.palette).toBe('graphite');
    expect(business?.palette).toBe(resolveBusinessPalette('graphite'));
    expect(order).not.toHaveProperty('prepayRequired');
    expect(order).toMatchObject({
      deliveryArea: { lat: 12.972, lng: 77.595 },
      deliveryStatus: 'in_transit',
      deliveryEstimatedMinutes: 25,
      courier: { name: 'Ravi', phone: '+919800000000' },
      deliveryTrackingToken: 'd-tok',
    });
    expect(JSON.stringify(order)).not.toContain('Asha');
  });
});

describe('Q3: the tracker cancel wrapper', () => {
  const order = (overrides: Record<string, unknown> = {}) => ({
    id: 'o-1',
    orderNumber: 'ORD-1',
    businessId: 'r-1',
    status: 'pending_approval',
    paymentStatus: 'pending',
    balanceDue: 210,
    pricing: { total: 210 },
    timestamps: {},
    customerInfo: { trackingToken: 'tok' },
    items: [],
    ...overrides,
  });
  const cancelFor = (row: unknown, status = 'active') => {
    const cancelByCustomer = jest.fn().mockResolvedValue(undefined);
    const service = new CustomerOrderService(
      {
        business: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ status, name: 'Cafe', slug: 'cafe' }),
        },
        order: { findUnique: jest.fn().mockResolvedValue(row ?? null) },
        payment: { findFirst: jest.fn().mockResolvedValue(null) },
      } as never,
      none,
      none,
      none,
      { isOrderPaymentConfigured: () => false } as never,
      none,
      { cancelByCustomer } as never,
    );
    return { service, cancelByCustomer };
  };

  it('an unknown token is a 404', async () => {
    const { service, cancelByCustomer } = cancelFor(null);
    await expect(service.cancelByCustomer('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(cancelByCustomer).not.toHaveBeenCalled();
  });

  it('a suspended business is refused', async () => {
    const { service, cancelByCustomer } = cancelFor(order(), 'suspended');
    await expect(service.cancelByCustomer('tok')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(cancelByCustomer).not.toHaveBeenCalled();
  });

  it('409 before OrderService for an accepted order or a Stripe payment in flight', async () => {
    for (const row of [
      order({ status: 'active' }),
      order({
        timestamps: {
          paymentStartedAt: new Date().toISOString(),
          paymentStartedVia: 'stripe',
        },
      }),
    ]) {
      const { service, cancelByCustomer } = cancelFor(row);
      const err = await service.cancelByCustomer('tok').catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.getResponse().code).toBe('ORDER_NOT_CANCELLABLE');
      expect(cancelByCustomer).not.toHaveBeenCalled();
    }
  });

  it('cancels through OrderService with the order’s own business', async () => {
    const { service, cancelByCustomer } = cancelFor(order());
    await service.cancelByCustomer('tok');
    expect(cancelByCustomer).toHaveBeenCalledWith('r-1', 'o-1');
  });
});

describe('online and QR use the POS tax rate source (round 2, item 6)', () => {
  const flatRateBusiness = {
    ...restaurantWith('active'),
    settings: {
      taxRate: '5',
      ordering: { selfOrderEnabled: true, onlineOrdering: { enabled: true } },
    },
  };
  const menu = {
    categories: { items: [{ id: 'm-1', name: 'Tea', price: 100 }] },
  };

  it('online checkout with a flat 5% business (no regime) charges 5%, not 0%', async () => {
    const created: any[] = [];
    const tx = {
      order: {
        create: jest.fn(async ({ data }) => {
          created.push(data);
          return { id: 'o-1', ...data };
        }),
      },
      auditLog: { create: jest.fn() },
    };
    const service = new OnlineOrderService(
      withStaleCatalogReads({
        business: {
          findUnique: jest.fn().mockResolvedValue(flatRateBusiness),
        },
        catalogHead: { findFirst: jest.fn().mockResolvedValue(menu) },
        customer: {
          findFirst: jest.fn().mockResolvedValue({ id: 'c-1' }),
          findUnique: jest.fn().mockResolvedValue({ id: 'c-1' }),
        },
        $transaction: (cb: (t: typeof tx) => unknown) => cb(tx),
      }) as never,
      { emitOrderCreated: jest.fn() } as never,
      {
        checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
        incrementOrderUsage: jest.fn(),
      } as never,
      none,
      { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
    );

    await service.checkout('cafe', {
      orderType: 'takeaway',
      paymentMethod: 'cash',
      customerName: 'Asha',
      customerPhone: '+919876543210',
      items: [{ menuItemId: 'm-1', name: 'Tea', quantity: 2, basePrice: 100 }],
    } as never);

    expect(created[0].pricing).toMatchObject({
      subtotal: 200,
      taxAmount: 10,
      total: 210,
    });
    expect(created[0].items[0]).toMatchObject({ taxRate: 5 });
  });

  it('QR self-order with a flat 5% business charges 5%', async () => {
    const created: any[] = [];
    const tx = {
      order: {
        create: jest.fn(async ({ data }) => {
          created.push(data);
          return { id: 'o-1', ...data };
        }),
      },
      auditLog: { create: jest.fn() },
    };
    const service = new CustomerOrderService(
      withStaleCatalogReads({
        business: {
          findUnique: jest.fn().mockResolvedValue(flatRateBusiness),
        },
        table: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ id: 't-1', status: 'occupied' }),
        },
        order: {
          count: jest.fn().mockResolvedValue(0),
          findFirst: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([]),
        },
        qrBlock: { findFirst: jest.fn().mockResolvedValue(null) },
        catalogHead: { findFirst: jest.fn().mockResolvedValue(menu) },
        customer: {
          findFirst: jest.fn().mockResolvedValue({ id: 'c-1' }),
          findUnique: jest.fn().mockResolvedValue({ id: 'c-1' }),
        },
        $transaction: (cb: (t: typeof tx) => unknown) => cb(tx),
      }) as never,
      { emitOrderCreated: jest.fn() } as never,
      none,
      {
        checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
        incrementOrderUsage: jest.fn(),
      } as never,
      none,
      { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    );

    await service.placeCustomerOrder('cafe', {
      tableNumber: '1',
      customerName: 'Asha',
      customerPhone: '+919876543211',
      items: [{ menuItemId: 'm-1', name: 'Tea', quantity: 1, basePrice: 100 }],
    } as never);

    expect(created[0].pricing).toMatchObject({ taxAmount: 5, total: 105 });
  });
});

describe('guest routes resolve the tracking token on its unique column', () => {
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'o-1',
    orderNumber: 'ORD-1',
    businessId: 'r-1',
    status: 'pending_approval',
    paymentStatus: 'pending',
    orderType: 'dine_in',
    balanceDue: 210,
    pricing: { total: 210 },
    timestamps: {},
    trackingToken: 'tok',
    deletedAt: null,
    customerInfo: { trackingToken: 'tok' },
    items: [],
    table: null,
    ...overrides,
  });
  const serviceFor = (found: unknown) => {
    const order = {
      findUnique: jest.fn().mockResolvedValue(found),
      findMany: jest.fn(),
      findFirst: jest.fn(),
    };
    const service = new CustomerOrderService(
      {
        order,
        business: {
          findUnique: jest.fn().mockResolvedValue(restaurantWith('active')),
        },
        payment: { findFirst: jest.fn().mockResolvedValue(null) },
      } as never,
      none,
      none,
      none,
      // Configured, so the Dodo route reaches the token lookup.
      { isOrderPaymentConfigured: () => true } as never,
      none,
      { cancelByCustomer: jest.fn() } as never,
    );
    return { service, order };
  };

  it('looks the order up by `trackingToken` (an index hit), never a JSON-path scan', async () => {
    const { service, order } = serviceFor(row());
    const view = await service.getOrderByToken('tok');
    expect(view.order.id).toBe('o-1');
    expect(order.findUnique).toHaveBeenCalledTimes(1);
    expect(order.findUnique).toHaveBeenCalledWith({
      where: { trackingToken: 'tok' },
      // Display columns only: never the QR token or the session PIN.
      include: {
        table: {
          select: {
            id: true,
            tableNumber: true,
            displayName: true,
            capacity: true,
            status: true,
          },
        },
        // CX8: whether the guest reviewed it (the review's id only).
        businessReview: { select: { id: true } },
      },
    });
    // No tenant-wide scan, and nothing filters `customerInfo`.
    expect(order.findMany).not.toHaveBeenCalled();
    expect(order.findFirst).not.toHaveBeenCalled();
  });

  it('an unknown token is a 404', async () => {
    const { service } = serviceFor(null);
    await expect(service.getOrderByToken('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('a deleted order is a 404, on the read and on every guest action', async () => {
    const deleted = row({ deletedAt: new Date('2026-10-01T00:00:00Z') });
    const { service } = serviceFor(deleted);
    await expect(service.getOrderByToken('tok')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.cancelByCustomer('tok')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.createDodoPaymentSession(
        'tok',
        'http://localhost:5173/order/track/tok',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
