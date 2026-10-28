import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// CH-1 characterisation: pins what `OnlineOrderService` does today on the
// branches the CH-1 refactor moves (checkout totals with coupon and delivery
// fee, free-delivery rules, the order row and its in-transaction side
// effects, the replay response, the gateway preconditions of the Stripe
// intent and the Razorpay order, the quote's coupon and delivery lines).
// Written before the refactor and kept green through it. CH-1b changed
// some on purpose (each marked `CH-1b`): one payable-order rule and charge
// for both gateways, the quote's COD count on the checkout's record.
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
jest.mock('src/lib/common/utils/daily-number.util', () => ({
  assignDailyNumber: jest
    .fn()
    .mockResolvedValue({ dailyNumber: 7, businessDay: '2026-10-07' }),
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
  ...jest.requireActual('src/lib/crypto/contact-seal'),
  buildEncryptedCustomerPii: () => ({ phone: 'enc' }),
  customerPhoneIndex: () => 'idx',
  resolveCustomerPhone: (p: string | null) =>
    p ? { e164: p, index: `idx:${p}`, last4: p.slice(-4) } : null,
  customerPhoneWhere: (r: { index: string }) => ({ phoneIndex: r.index }),
  findOrCreateCustomerByPhone: jest.requireActual('src/lib/crypto/customer-pii')
    .findOrCreateCustomerByPhone,
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  assertBusinessPubliclyUsable: jest.requireActual(
    'src/lib/common/utils/access-cache.util',
  ).assertBusinessPubliclyUsable,
  generateOrderNumber: () => 'ORD-CH1',
  generatePaymentNumber: () => 'PAY-TEST',
  normalizePhone: (p: string) => p,
  phoneKey: (p: string) => p,
}));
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

import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  OnlineOrderService,
  assertOnlineOrderingConfig,
} from './online-order.service';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';
import { consumeOrderQuota } from 'src/lib/billing/order-quota';

const none = {} as never;
const MENU_ITEM = {
  id: 'm-1',
  name: 'Burger',
  price: 100,
  isAvailable: true,
  categoryId: 'c-1',
};

const charge = (over: Record<string, unknown> = {}) => ({
  fee: 40,
  minOrderAmount: 0,
  estimatedMinutes: 20,
  zoneId: null,
  zoneName: null,
  source: 'band',
  bandId: 'band-1',
  bandMaxKm: 5,
  distanceKm: 2.345,
  ...over,
});

const coupon = (over: Record<string, unknown> = {}) => ({
  coupon: {
    id: 'cp-1',
    code: 'SAVE20',
    description: 'Twenty off',
    discountType: 'fixed',
    firstOrderOnly: false,
    perCustomerLimit: null,
  },
  terms: { code: 'SAVE20', discountType: 'fixed', discountValue: 20 },
  discountAmount: 20,
  freeDelivery: false,
  ...over,
});

type WorldOpts = {
  delivery?: Record<string, unknown>;
  couponResult?: unknown;
  couponError?: unknown;
  charge?: Record<string, unknown>;
};

/** An open store taking takeaway and delivery, cash only. */
const businessRow = (delivery: Record<string, unknown> = {}) => ({
  id: 'r-1',
  name: 'Shop',
  status: 'active',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
  address: null,
  enabledFeatures: [],
  settings: {
    ordering: {
      onlineOrdering: {
        enabled: true,
        acceptsTakeaway: true,
        acceptsDelivery: true,
        acceptedPaymentMethods: ['cash'],
        estimatedPrepTime: 25,
        delivery: { codNeedsVerifiedPhone: false, ...delivery },
      },
    },
  },
});

/** The delivery pack port: one band fee for every pin. */
const fakeDelivery = (over?: Record<string, unknown>) => ({
  getZones: jest.fn().mockResolvedValue([]),
  resolveCharge: jest.fn().mockResolvedValue(charge(over)),
  createPending: jest.fn().mockResolvedValue({}),
  etaWindow: jest.fn(() => ({
    from: new Date('2026-10-07T10:00:00.000Z'),
    to: new Date('2026-10-07T10:15:00.000Z'),
  })),
});

const fakeCoupons = (opts: WorldOpts) => ({
  validateAndCompute: opts.couponError
    ? jest.fn().mockRejectedValue(opts.couponError)
    : jest.fn().mockResolvedValue(opts.couponResult ?? coupon()),
  recordRedemption: jest.fn().mockResolvedValue(undefined),
});

function world(opts: WorldOpts = {}) {
  const { store, insertOrder } = createFakeOrderStore(
    withStaleCatalogReads({
      business: {
        findUnique: jest.fn().mockResolvedValue(businessRow(opts.delivery)),
      },
      catalogHead: {
        findFirst: jest.fn().mockResolvedValue({
          categories: { items: [MENU_ITEM] },
        }),
      },
      customer: {
        findFirst: jest.fn().mockResolvedValue({ id: 'cust-1' }),
        findUnique: jest.fn().mockResolvedValue({ id: 'cust-1' }),
        create: jest.fn(),
      },
    }),
  );
  const gateway = { emitOrderCreated: jest.fn() };
  const tax = { getSettings: jest.fn().mockResolvedValue({ enabled: false }) };
  const delivery = fakeDelivery(opts.charge);
  const couponService = fakeCoupons(opts);
  const events = { emit: jest.fn() };
  const online = new OnlineOrderService(
    store.client,
    gateway as never,
    none,
    none,
    tax as never,
    delivery as never,
    { getCredential: jest.fn().mockResolvedValue(null) } as never,
    none,
    none,
    none,
    couponService as never,
    none,
    undefined,
    events as never,
  );
  return {
    store,
    insertOrder,
    online,
    delivery,
    couponService,
    events,
    gateway,
  };
}

const body = (over: Record<string, unknown> = {}) =>
  ({
    items: [{ menuItemId: 'm-1', name: 'Burger', quantity: 2, basePrice: 100 }],
    orderType: 'delivery',
    customerName: 'Asha',
    customerPhone: '+919800000001',
    paymentMethod: 'cash',
    deliveryAddress: '12 MG Road',
    deliveryNotes: 'Ring twice',
    deliveryLocation: { lat: 12.9, lng: 77.6 },
    couponCode: 'save20',
    idempotencyKey: 'chk-ch1-1',
    ...over,
  }) as never;

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  (consumeOrderQuota as jest.Mock).mockClear();
});
afterEach(() => jest.restoreAllMocks());

describe('CH-1 checkout: totals, order row and side effects', () => {
  /** The default delivery checkout with a ₹20 coupon and a ₹40 band fee. */
  async function placeDefault() {
    const w = world();
    const result = await w.online.checkout('shop', body());
    return { ...w, result, row: w.store.orders[0] };
  }

  it('prices the coupon on the server subtotal and the fee for the pin', async () => {
    const { store, delivery, couponService } = await placeDefault();
    // Coupon is computed on the server subtotal (2 × 100).
    expect(couponService.validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'save20',
      {
        subtotal: 200,
        orderType: 'delivery',
        endCustomerId: undefined,
        isFirstOrder: true,
        accountUnverified: false,
      },
    );
    expect(delivery.resolveCharge).toHaveBeenCalledWith(
      store.client,
      'r-1',
      { lat: 12.9, lng: 77.6 },
      200,
      null,
    );
    expect(store.orders).toHaveLength(1);
  });

  it('writes the order row with coupon, fee and trail', async () => {
    const { row, result } = await placeDefault();
    expect(row).toMatchObject({
      orderNumber: 'ORD-CH1',
      dailyNumber: 7,
      businessDay: '2026-10-07',
      businessId: 'r-1',
      currency: 'INR',
      idempotencyKey: 'chk-ch1-1',
      customerId: 'cust-1',
      endCustomerId: null,
      orderSource: 'online',
      orderType: 'delivery',
      orderChannel: 'online',
      deliveryNotes: 'Ring twice',
      paymentStatus: 'pending',
      status: 'pending_approval',
      priority: 'normal',
      tableId: null,
      staffId: null,
    });
    expect(row.pricing).toMatchObject({
      subtotal: 200,
      discountAmount: 20,
      deliveryFee: 40,
      total: 220,
      coupon: { code: 'SAVE20' },
    });
    expect(row.balanceDue).toBe(row.pricing.total);
    expect(row.discountsApplied).toEqual([
      {
        id: expect.any(String),
        code: 'SAVE20',
        couponId: 'cp-1',
        type: 'fixed',
        amount: 20,
        freeDelivery: false,
      },
    ]);
    expect(row.auditTrail[0]).toMatchObject({
      action: 'order.create',
      performedBy: 'customer',
      details: {
        orderType: 'delivery',
        orderSource: 'online',
        orderChannel: 'online',
        itemCount: 1,
        paymentMethod: 'cash',
        hasDeliveryAddress: true,
        couponCode: 'SAVE20',
        discountAmount: 20,
        deliveryFeeWaived: false,
      },
    });
    expect(row.auditTrail[0].details).not.toHaveProperty('freeDeliveryAbove');
    expect(row.trackingToken).toBe(result.trackingToken);
  });

  it('writes the delivery row, redemption, audit row and quota in the transaction', async () => {
    const { store, row, delivery, couponService, gateway } =
      await placeDefault();
    expect(delivery.createPending).toHaveBeenCalledWith(store.client, {
      businessId: 'r-1',
      orderId: row.id,
      customerName: 'Asha',
      customerPhone: '+919800000001',
      customerAddress: '12 MG Road',
      deliveryFee: 40,
      feeTax: row.pricing.deliveryFeeTax ?? 0,
      notes: 'Ring twice',
      zoneId: null,
      bandId: 'band-1',
      estimatedMinutes: 20,
      location: { lat: 12.9, lng: 77.6 },
      prepMinutes: 25,
    });
    expect(couponService.recordRedemption).toHaveBeenCalledWith(store.client, {
      couponId: 'cp-1',
      businessId: 'r-1',
      customerId: 'cust-1',
      channel: 'online',
      endCustomerId: null,
      orderId: row.id,
      discountAmount: 20,
    });
    const audit = store.sideEffects.filter((e) => e.table === 'auditLog');
    expect(audit).toHaveLength(1);
    expect(audit[0].data).toMatchObject({
      businessId: 'r-1',
      userId: null,
      action: 'order.create',
      resource: 'order',
      resourceId: row.id,
      details: {
        orderNumber: 'ORD-CH1',
        orderSource: 'online',
        orderChannel: 'online',
        orderType: 'delivery',
        customerId: 'cust-1',
        total: 220,
      },
    });
    expect(consumeOrderQuota).toHaveBeenCalledWith(store.client, 'r-1', {
      channel: 'online',
    });
    expect(gateway.emitOrderCreated).toHaveBeenCalledTimes(1);
  });

  it('answers with the public order, prep time and coupon', async () => {
    const { row, result } = await placeDefault();
    expect(result).toMatchObject({
      order: {
        id: row.id,
        orderNumber: 'ORD-CH1',
        dailyNumber: 7,
        status: 'pending_approval',
        paymentStatus: 'pending',
        orderType: 'delivery',
        orderChannel: 'online',
        deliveryAddress: '12 MG Road',
        deliveryNotes: 'Ring twice',
      },
      estimatedPrepTime: 25,
      coupon: { code: 'SAVE20', discountAmount: 20, freeDelivery: false },
    });
    expect(result).not.toHaveProperty('idempotentReplay');
  });

  it('a free-delivery coupon waives the fee and says so in the trail', async () => {
    const { store, online } = world({
      couponResult: coupon({ discountAmount: 0, freeDelivery: true }),
    });
    await online.checkout('shop', body());
    const row = store.orders[0];
    expect(row.pricing.deliveryFee ?? 0).toBe(0);
    expect(row.pricing.total).toBe(200);
    expect(row.discountsApplied[0]).toMatchObject({
      type: 'free_delivery',
      freeDelivery: true,
      amount: 0,
    });
    expect(row.auditTrail[0].details).toMatchObject({
      deliveryFeeWaived: true,
    });
  });

  it('"free delivery above" applies on the items after the coupon', async () => {
    const above = world({ delivery: { freeAbove: 150 } });
    await above.online.checkout('shop', body());
    expect(above.store.orders[0].pricing.deliveryFee ?? 0).toBe(0);
    expect(above.store.orders[0].pricing.total).toBe(180);
    expect(above.store.orders[0].auditTrail[0].details).toMatchObject({
      freeDeliveryAbove: true,
    });

    // 200 − 20 = 180 is below 190: the fee stays.
    const below = world({ delivery: { freeAbove: 190 } });
    await below.online.checkout('shop', body({ idempotencyKey: 'chk-ch1-2' }));
    expect(below.store.orders[0].pricing.deliveryFee).toBe(40);
  });

  it('takeaway without a coupon: no delivery row, no redemption, no coupon in the answer', async () => {
    const { store, online, delivery, couponService } = world();
    const result = await online.checkout(
      'shop',
      body({ orderType: 'takeaway', couponCode: undefined }),
    );
    expect(delivery.resolveCharge).not.toHaveBeenCalled();
    expect(delivery.createPending).not.toHaveBeenCalled();
    expect(couponService.validateAndCompute).not.toHaveBeenCalled();
    expect(couponService.recordRedemption).not.toHaveBeenCalled();
    expect(store.orders[0].pricing.total).toBe(200);
    expect(store.orders[0].discountsApplied).toEqual([]);
    expect(result).not.toHaveProperty('coupon');
  });

  it('a delivery order without an address is a 400 before anything is written', async () => {
    const { store, online } = world();
    const err = await online
      .checkout('shop', body({ deliveryAddress: undefined }))
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toBe(
      'Delivery address is required for delivery orders',
    );
    expect(store.orders).toHaveLength(0);
  });

  it('the discount line id is minted after (and differs from) the tracking token', async () => {
    const { store, online } = world();
    const result = await online.checkout('shop', body());
    expect(store.orders[0].discountsApplied[0].id).not.toBe(
      result.trackingToken,
    );
  });

  it('counts settled orders for first-order-prepaid only on a pay-at-door delivery', async () => {
    const settledWhere = expect.objectContaining({
      OR: [{ paymentStatus: 'paid' }, { status: 'completed' }],
    });
    const cod = world({ delivery: { firstOrderPrepaid: true } });
    // No settled order yet (the fake counts 0): the first one must be prepaid.
    await expect(
      cod.online.checkout('shop', body({ couponCode: undefined })),
    ).rejects.toThrow(
      'Your first delivery order here needs to be paid online.',
    );
    expect(cod.store.orders).toHaveLength(0);
    expect(cod.store.client.order.count).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        customerId: 'cust-1',
        deletedAt: null,
        OR: [{ paymentStatus: 'paid' }, { status: 'completed' }],
      },
    });

    const pickup = world({ delivery: { firstOrderPrepaid: true } });
    await pickup.online.checkout(
      'shop',
      body({ orderType: 'takeaway', couponCode: undefined }),
    );
    expect(pickup.store.client.order.count).not.toHaveBeenCalledWith({
      where: settledWhere,
    });
  });

  it('the coupon counts live (non-cancelled) orders of the guest record', async () => {
    const { store, online } = world();
    await online.checkout('shop', body());
    expect(store.client.order.count).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        customerId: 'cust-1',
        deletedAt: null,
        status: { notIn: ['cancelled'] },
      },
    });
  });

  it('a retry replays the coupon from the stored order', async () => {
    const { online } = world();
    const first = await online.checkout('shop', body());
    const retry = await online.checkout('shop', body());
    expect(retry).toMatchObject({
      idempotentReplay: true,
      trackingToken: first.trackingToken,
      order: { id: first.order.id },
      coupon: { code: 'SAVE20', discountAmount: 20, freeDelivery: false },
    });
  });

  it('a unique violation with no winning order to replay rethrows it', async () => {
    const { store, online } = world();
    const dup = Object.assign(new Error('unique'), { code: 'P2002' });
    store.client.$transaction = jest.fn().mockRejectedValue(dup);
    await expect(online.checkout('shop', body())).rejects.toBe(dup);
  });
});

describe('CH-1 quote: coupon and delivery lines', () => {
  it('rounds the distance to 0.1 km and reports the fee, waiver and ETA', async () => {
    const { online } = world();
    const q = await online.quote('shop', body() as never);
    expect(q.delivery).toMatchObject({
      source: 'band',
      bandId: 'band-1',
      bandMaxKm: 5,
      distanceKm: 2.3,
      fee: 40,
      feeWaived: false,
      freeAboveApplied: false,
      estimatedMinutes: 20,
      etaFrom: '2026-10-07T10:00:00.000Z',
      etaTo: '2026-10-07T10:15:00.000Z',
    });
    expect(q.pricing.total).toBe(220);
    expect(q.coupon).toMatchObject({
      code: 'SAVE20',
      applied: true,
      discountAmount: 20,
      checkedAtPlace: false,
    });
    expect(q.cod).toMatchObject({ available: true, reason: null });
  });

  it('CH-1b: COD first-order counts settled orders of the record the checkout keys on (by the account phone)', async () => {
    const { store, online } = world({ delivery: { firstOrderPrepaid: true } });
    const q = await online.quote(
      'shop',
      body({ couponCode: undefined }) as never,
      {
        id: 'ec-1',
        phoneNumber: '+919800000001',
        phoneNumberVerified: true,
      },
    );
    // Was: the record linked to the session (`endCustomerId`), which the
    // checkout never uses; checkout keys on the phone.
    expect(store.client.customer.findFirst).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        phoneIndex: 'idx:+919800000001',
        status: { in: ['active', 'inactive'] },
      },
      select: { id: true },
    });
    expect(store.client.order.count).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        customerId: 'cust-1',
        deletedAt: null,
        OR: [{ paymentStatus: 'paid' }, { status: 'completed' }],
      },
    });
    // No settled order yet (the fake counts 0): a first order, so no COD.
    expect(q.cod.available).toBe(false);
  });

  it('CH-1b: an unverified account with sign-in off is a guest for COD: checked at place, as checkout does', async () => {
    const { store, online } = world({ delivery: { firstOrderPrepaid: true } });
    const q = await online.quote(
      'shop',
      body({ couponCode: undefined }) as never,
      { id: 'ec-1' },
    );
    // Was: counted the session's linked record and refused COD; checkout
    // (checkoutIdentity) would count the typed phone's record instead.
    expect(store.client.customer.findFirst).not.toHaveBeenCalled();
    expect(q.cod).toMatchObject({ available: true, reason: null });
  });

  it('CH-1b: with sign-in at checkout on, an account with an unverified phone is still keyed on that phone (as the linker does)', async () => {
    const { store, online } = world({ delivery: { firstOrderPrepaid: true } });
    const row = businessRow({ firstOrderPrepaid: true });
    (
      row.settings.ordering.onlineOrdering as Record<string, unknown>
    ).authEnabled = true;
    store.client.business.findUnique.mockResolvedValue(row);
    await online.quote('shop', body({ couponCode: undefined }) as never, {
      id: 'ec-1',
      phoneNumber: '+919800000002',
      phoneNumberVerified: false,
    });
    expect(store.client.customer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ phoneIndex: 'idx:+919800000002' }),
      }),
    );
  });

  it('CH-1b: an account with no record here yet is a first order', async () => {
    const { store, online } = world({ delivery: { firstOrderPrepaid: true } });
    store.client.customer.findFirst.mockResolvedValueOnce(null);
    const q = await online.quote(
      'shop',
      body({ couponCode: undefined }) as never,
      { id: 'ec-1', phoneNumber: '+919800000009', phoneNumberVerified: true },
    );
    expect(store.client.order.count).not.toHaveBeenCalled();
    expect(q.cod.available).toBe(false);
  });

  it('an unexpected coupon error fails the quote instead of becoming a line', async () => {
    const boom = new Error('db down');
    const { online } = world({ couponError: boom });
    await expect(online.quote('shop', body() as never)).rejects.toBe(boom);
  });

  it('a refused coupon becomes a line and the cart is priced without it', async () => {
    const { online } = world({
      couponError: new BadRequestException('Coupon expired'),
    });
    const q = await online.quote('shop', body() as never);
    expect(q.coupon).toEqual({
      code: 'SAVE20',
      applied: false,
      reason: 'Coupon expired',
    });
    expect(q.pricing.total).toBe(240);
  });
});

describe('CH-1b coupon first-order: the quote and the preview count the record checkout keys on', () => {
  const verified = {
    id: 'ec-1',
    phoneNumber: '+919800000001',
    phoneNumberVerified: true,
  };
  const byPhone = {
    where: {
      businessId: 'r-1',
      phoneIndex: 'idx:+919800000001',
      status: { in: ['active', 'inactive'] },
    },
    select: { id: true },
  };
  const liveOrdersOf = {
    where: {
      businessId: 'r-1',
      customerId: 'cust-1',
      deletedAt: null,
      status: { notIn: ['cancelled'] },
    },
  };

  it('quote: a verified account counts the live orders of its phone’s record (was the record linked to the session)', async () => {
    const { store, online, couponService } = world();
    store.client.order.count.mockResolvedValue(2);
    await online.quote('shop', body() as never, verified);
    expect(store.client.customer.findFirst).toHaveBeenCalledWith(byPhone);
    expect(store.client.order.count).toHaveBeenCalledWith(liveOrdersOf);
    expect(couponService.validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'save20',
      expect.objectContaining({ endCustomerId: 'ec-1', isFirstOrder: false }),
    );
  });

  it('quote: no record for the phone yet is a first order', async () => {
    const { store, online, couponService } = world();
    store.client.customer.findFirst.mockResolvedValueOnce(null);
    await online.quote('shop', body() as never, verified);
    expect(couponService.validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'save20',
      expect.objectContaining({ isFirstOrder: true }),
    );
  });

  it('quote: an account with no phone (sign-in on) is checked at place, as checkout keys on the typed phone', async () => {
    const { store, online, couponService } = world();
    const row = businessRow();
    (
      row.settings.ordering.onlineOrdering as Record<string, unknown>
    ).authEnabled = true;
    store.client.business.findUnique.mockResolvedValue(row);
    await online.quote('shop', body() as never, {
      id: 'ec-g',
      phoneNumber: null,
      phoneNumberVerified: false,
    });
    expect(store.client.customer.findFirst).not.toHaveBeenCalled();
    expect(couponService.validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'save20',
      expect.objectContaining({
        endCustomerId: 'ec-g',
        isFirstOrder: undefined,
      }),
    );
  });

  it('preview: the same phone-keyed record and count', async () => {
    const { store, online, couponService } = world();
    await online.previewCoupon(
      'shop',
      { code: 'SAVE20', subtotal: 200, orderType: 'delivery' },
      verified,
    );
    expect(store.client.customer.findFirst).toHaveBeenCalledWith(byPhone);
    expect(store.client.order.count).toHaveBeenCalledWith(liveOrdersOf);
    expect(couponService.validateAndCompute).toHaveBeenCalledWith(
      'r-1',
      'SAVE20',
      expect.objectContaining({ endCustomerId: 'ec-1', isFirstOrder: true }),
    );
  });
});

describe('CH-1b subtotal: exact money, one rounded value for every rule', () => {
  /** ₹0.10 + ₹0.70: a float sum is 0.7999999999999999. */
  function centsWorld() {
    const w = world();
    const row = businessRow();
    (
      row.settings.ordering.onlineOrdering as Record<string, unknown>
    ).minOrderAmount = 0.8;
    w.store.client.business.findUnique.mockResolvedValue(row);
    w.store.client.catalogHead.findFirst.mockResolvedValue({
      categories: {
        items: [
          { ...MENU_ITEM, id: 'm-1', name: 'Mint', price: 0.1 },
          { ...MENU_ITEM, id: 'm-2', name: 'Toffee', price: 0.7 },
        ],
      },
    });
    return w;
  }
  const centsCart = (over: Record<string, unknown> = {}) =>
    body({
      items: [
        { menuItemId: 'm-1', name: 'Mint', quantity: 1, basePrice: 0.1 },
        { menuItemId: 'm-2', name: 'Toffee', quantity: 1, basePrice: 0.7 },
      ],
      orderType: 'takeaway',
      deliveryAddress: undefined,
      deliveryLocation: undefined,
      couponCode: undefined,
      ...over,
    });

  it('the quote: ₹0.10 + ₹0.70 meets a ₹0.80 minimum (was BELOW_MINIMUM_ORDER on the float sum)', async () => {
    const { online } = centsWorld();
    const q = await online.quote('shop', centsCart() as never);
    expect(q.blockers.map((b) => b.code)).not.toContain('BELOW_MINIMUM_ORDER');
    expect(q.pricing.subtotal).toBe(0.8);
  });

  it('the checkout places the same cart (was a 400 below the minimum)', async () => {
    const { online, store } = centsWorld();
    const r = await online.checkout('shop', centsCart() as never);
    expect(r.order.pricing.subtotal).toBe(0.8);
    expect(store.orders).toHaveLength(1);
  });
});

/** A `$transaction` that records `markPaymentStarted`'s write. */
function lockedTx() {
  const writes: any[] = [];
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ id: 'o-1' }]),
    order: {
      findFirst: jest.fn().mockResolvedValue({
        timestamps: {},
        status: 'pending_approval',
        paymentStatus: 'pending',
        balanceDue: 100,
      }),
      updateMany: jest.fn(async (args: any) => {
        writes.push(args);
        return { count: 1 };
      }),
    },
  };
  return { writes, $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
}

function gatewayService(
  order: Record<string, unknown> | null,
  extra: { credential?: unknown; business?: Record<string, unknown> } = {},
) {
  const locked = lockedTx();
  const findFirst = jest.fn().mockResolvedValue(order);
  const prisma = {
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue(
          extra.business ?? { id: 'r-1', status: 'active', currency: 'INR' },
        ),
    },
    order: { findFirst },
    $transaction: locked.$transaction,
  };
  const stripe = {
    createPaymentIntentForBusiness: jest
      .fn()
      .mockResolvedValue({ intentId: 'pi_1', clientSecret: 'cs_1' }),
  };
  const razorpay = {
    createOrderForBusiness: jest
      .fn()
      .mockResolvedValue({ id: 'order_rzp', amount: 25050, currency: 'INR' }),
  };
  const credentials = {
    getCredential: jest
      .fn()
      .mockResolvedValue(
        'credential' in extra
          ? extra.credential
          : { enabled: true, secretKey: 'sk' },
      ),
  };
  const service = new OnlineOrderService(
    prisma as never,
    none,
    none,
    none,
    none,
    none,
    credentials as never,
    stripe as never,
    razorpay as never,
    none,
    none,
    none,
  );
  return { service, findFirst, stripe, razorpay, locked };
}

const payable = (over: Record<string, unknown> = {}) => ({
  id: 'o-1',
  orderNumber: 'ORD-1',
  status: 'pending_approval',
  paymentStatus: 'pending',
  balanceDue: 250.5,
  currency: 'INR',
  pricing: { total: 250.5 },
  ...over,
});

describe('CH-1 gateway preconditions: Stripe intent', () => {
  it('looks the order up by business, live and still owing', async () => {
    const { service, findFirst } = gatewayService(payable());
    await service.createOnlineStripeIntent('cafe', { orderId: 'o-1' });
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id: 'o-1',
        businessId: 'r-1',
        deletedAt: null,
        paymentStatus: { in: ['pending', 'partial'] },
      },
    });
  });

  it('404s a missing order, 400s a cancelled one or one with nothing due', async () => {
    const missing = gatewayService(null);
    await expect(
      missing.service.createOnlineStripeIntent('cafe', { orderId: 'o-1' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    const cancelled = gatewayService(payable({ status: 'cancelled' }));
    await expect(
      cancelled.service.createOnlineStripeIntent('cafe', { orderId: 'o-1' }),
    ).rejects.toThrow('This order was cancelled');

    const nothingDue = gatewayService(payable({ balanceDue: 0 }));
    await expect(
      nothingDue.service.createOnlineStripeIntent('cafe', { orderId: 'o-1' }),
    ).rejects.toThrow('Order has no payable amount');
    for (const w of [missing, cancelled, nothingDue]) {
      expect(w.stripe.createPaymentIntentForBusiness).not.toHaveBeenCalled();
      expect(w.locked.writes).toHaveLength(0);
    }
  });

  it('charges the rounded balance in INR when the order has no currency (what settlement checks)', async () => {
    const { service, stripe } = gatewayService(
      payable({ balanceDue: 99.999, currency: null }),
    );
    const result = await service.createOnlineStripeIntent('cafe', {
      orderId: 'o-1',
      customerEmail: 'a@example.in',
    });
    expect(stripe.createPaymentIntentForBusiness).toHaveBeenCalledWith('r-1', {
      amount: 10000,
      currency: 'INR',
      orderId: 'o-1',
      customerEmail: 'a@example.in',
      metadata: { source: 'online_order', slug: 'cafe' },
    });
    expect(result).toEqual({
      clientSecret: 'cs_1',
      intentId: 'pi_1',
      amount: 100,
      currency: 'INR',
    });
  });

  it.each([
    ['INR', 250.5, 25050],
    ['JPY', 1200, 1200],
    ['KWD', 3.25, 3250],
  ])(
    'CH-1c: a %s order of %s is charged %s minor units (the client sees major units)',
    async (currency, balanceDue, minor) => {
      const { service, stripe } = gatewayService(
        payable({ currency, balanceDue }),
      );
      const result = await service.createOnlineStripeIntent('cafe', {
        orderId: 'o-1',
      });
      expect(stripe.createPaymentIntentForBusiness).toHaveBeenCalledWith(
        'r-1',
        expect.objectContaining({ amount: minor, currency }),
      );
      expect(result).toMatchObject({ amount: balanceDue, currency });
    },
  );

  it.each([
    ['stripe', 'IQD'],
    ['stripe', 'LYD'],
    ['razorpay', 'LYD'],
    ['razorpay', 'CLF'],
  ])(
    'CH-1c: %s refuses a %s order up front: PAYMENTS_UNAVAILABLE, nothing started, no gateway call',
    async (gateway, currency) => {
      const w = gatewayService(payable({ currency, balanceDue: 10 }));
      const start =
        gateway === 'stripe'
          ? w.service.createOnlineStripeIntent('cafe', { orderId: 'o-1' })
          : w.service.createOnlineRazorpayOrder('cafe', {
              orderId: 'o-1',
              amount: 10,
              currency,
            });
      const err = await start.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect((err as ServiceUnavailableException).getResponse()).toMatchObject({
        code: 'PAYMENTS_UNAVAILABLE',
      });
      expect(w.locked.writes).toHaveLength(0);
      expect(w.stripe.createPaymentIntentForBusiness).not.toHaveBeenCalled();
      expect(w.razorpay.createOrderForBusiness).not.toHaveBeenCalled();
    },
  );

  it('CH-1b: the order currency wins over the business and the client (outlet changed currency since)', async () => {
    const { service, stripe } = gatewayService(payable({ currency: 'INR' }), {
      business: { id: 'r-1', status: 'active', currency: 'AED' },
    });
    await service.createOnlineStripeIntent('cafe', {
      orderId: 'o-1',
      currency: 'USD',
    });
    expect(stripe.createPaymentIntentForBusiness).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ currency: 'INR', amount: 25050 }),
    );
  });
});

describe('CH-1 gateway preconditions: Razorpay order', () => {
  const dto = (amount = 250.5, currency = 'INR') => ({
    orderId: 'o-1',
    amount,
    currency,
  });

  it('CH-1b: looks the order up like Stripe: by business, live and still owing (was pending only, deleted included)', async () => {
    const { service, findFirst } = gatewayService(payable());
    await service.createOnlineRazorpayOrder('cafe', dto());
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        id: 'o-1',
        businessId: 'r-1',
        deletedAt: null,
        paymentStatus: { in: ['pending', 'partial'] },
      },
    });
  });

  it('CH-1b: a partly paid order is charged the balance due, not the order total', async () => {
    const { service, razorpay } = gatewayService(
      payable({ paymentStatus: 'partial', balanceDue: 100.25 }),
    );
    await service.createOnlineRazorpayOrder('cafe', dto(100.25));
    expect(razorpay.createOrderForBusiness).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ amount: 100.25, currency: 'INR' }),
    );
  });

  it('CH-1b: a client still showing the order total for a partly paid order gets Amount mismatch', async () => {
    const w = gatewayService(
      payable({ paymentStatus: 'partial', balanceDue: 100.25 }),
    );
    await expect(
      w.service.createOnlineRazorpayOrder('cafe', dto(250.5)),
    ).rejects.toThrow('Amount mismatch');
    expect(w.razorpay.createOrderForBusiness).not.toHaveBeenCalled();
    expect(w.locked.writes).toHaveLength(0);
  });

  it('creates the Razorpay order for the server total and marks the payment started', async () => {
    const { service, razorpay, locked } = gatewayService(payable());
    const result = await service.createOnlineRazorpayOrder(
      'cafe',
      dto(250.505, 'USD'),
    );
    expect(razorpay.createOrderForBusiness).toHaveBeenCalledWith('r-1', {
      amount: 250.5,
      currency: 'INR',
      receipt: 'ORD-1',
      notes: { source: 'online_order', slug: 'cafe', orderId: 'o-1' },
    });
    expect(result).toEqual({
      orderId: 'order_rzp',
      amount: 25050,
      currency: 'INR',
    });
    expect(locked.writes[0]).toMatchObject({
      where: { id: 'o-1', businessId: 'r-1' },
      data: { timestamps: { paymentStartedVia: 'razorpay' } },
    });
  });

  it('CH-1b: never the client currency: INR (what settlement checks) when the order has none (was the client one)', async () => {
    const { service, razorpay } = gatewayService(payable({ currency: '' }), {
      business: { id: 'r-1', status: 'active', currency: 'AED' },
    });
    await service.createOnlineRazorpayOrder('cafe', dto(250.5, 'USD'));
    expect(razorpay.createOrderForBusiness).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ currency: 'INR' }),
    );
  });

  it('CH-1b: the order currency wins over the business and the client', async () => {
    const { service, razorpay } = gatewayService(payable({ currency: 'INR' }), {
      business: { id: 'r-1', status: 'active', currency: 'AED' },
    });
    await service.createOnlineRazorpayOrder('cafe', dto(250.5, 'USD'));
    expect(razorpay.createOrderForBusiness).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ currency: 'INR', amount: 250.5 }),
    );
  });

  it('CH-1b: a client amount sent as a string is still checked (and a non-number is a mismatch)', async () => {
    for (const amount of ['250.0', 'abc']) {
      const w = gatewayService(payable());
      await expect(
        w.service.createOnlineRazorpayOrder('cafe', {
          orderId: 'o-1',
          amount: amount as unknown as number,
          currency: 'INR',
        }),
      ).rejects.toThrow('Amount mismatch');
      expect(w.razorpay.createOrderForBusiness).not.toHaveBeenCalled();
    }
    const ok = gatewayService(payable());
    await ok.service.createOnlineRazorpayOrder('cafe', {
      orderId: 'o-1',
      amount: '250.50' as unknown as number,
      currency: 'INR',
    });
    expect(ok.razorpay.createOrderForBusiness).toHaveBeenCalled();
  });

  it('refuses a cancelled order, nothing due and a stale amount, before any gateway call', async () => {
    // CH-1b: "nothing due" is the balance (was `pricing.total`).
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ status: 'cancelled' }, 250.5, 'This order was cancelled'],
      [{ balanceDue: 0 }, 0, 'Order has no payable amount'],
      [{ balanceDue: null }, 0, 'Order has no payable amount'],
      [{}, 250.0, 'Amount mismatch'],
    ];
    for (const [over, amount, message] of cases) {
      const w = gatewayService(payable(over));
      const err = await w.service
        .createOnlineRazorpayOrder('cafe', dto(amount))
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.message).toBe(message);
      expect(w.razorpay.createOrderForBusiness).not.toHaveBeenCalled();
      expect(w.locked.writes).toHaveLength(0);
    }
  });

  it('a business without its own Razorpay keys gets PAYMENTS_UNAVAILABLE and nothing is marked', async () => {
    const w = gatewayService(payable(), { credential: { enabled: true } });
    const err = await w.service
      .createOnlineRazorpayOrder('cafe', dto())
      .catch((e) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(err.getResponse()).toMatchObject({ code: 'PAYMENTS_UNAVAILABLE' });
    expect(w.locked.writes).toHaveLength(0);
    expect(w.razorpay.createOrderForBusiness).not.toHaveBeenCalled();
  });

  it('CH-1c: gets the major-unit charge and its currency (RazorpayService converts)', async () => {
    const { service, razorpay } = gatewayService(
      payable({ currency: 'KWD', balanceDue: 3.25 }),
    );
    await service.createOnlineRazorpayOrder('cafe', dto(3.25, 'KWD'));
    expect(razorpay.createOrderForBusiness).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ amount: 3.25, currency: 'KWD' }),
    );
  });

  it('404s an order that is not this business’s payable order (a soft-deleted one never matches the lookup)', async () => {
    const w = gatewayService(null);
    await expect(
      w.service.createOnlineRazorpayOrder('cafe', dto()),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('CH-1 assertOnlineOrderingConfig: gateway readiness message', () => {
  const config = (over: Record<string, unknown> = {}) =>
    ({
      enabled: true,
      acceptsTakeaway: true,
      acceptsDelivery: false,
      acceptedPaymentMethods: ['online'],
      ...over,
    }) as never;

  it('names the missing webhook secret when that is why the gateway is not ready', () => {
    const err = (() => {
      try {
        assertOnlineOrderingConfig(config(), {
          ready: false,
          status: 'webhook_secret_missing',
        });
      } catch (e) {
        return e as ConflictException;
      }
    })();
    expect(err).toBeInstanceOf(ConflictException);
    expect(err!.getResponse()).toMatchObject({
      code: 'PAYMENT_GATEWAY_NOT_READY',
      details: { status: 'webhook_secret_missing' },
    });
    expect(err!.message).toMatch(/webhook secret/);
  });

  it('a disabled store saves whatever its methods and readiness', () => {
    expect(() =>
      assertOnlineOrderingConfig(
        config({
          enabled: false,
          acceptsTakeaway: false,
          acceptedPaymentMethods: [],
        }),
        { ready: false, status: 'not_connected' },
      ),
    ).not.toThrow();
  });
});
