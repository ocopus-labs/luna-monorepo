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
// CX5 (money path): the owner's delivery rules, end to end through the real
// OnlineOrderService checkout and quote on plain mocks (consumer-pages-plan
// v2 §4.7, §4.12, §4.13, §6.3):
//   - cash on delivery / pickup is refused by the rules in
//     `ordering.onlineOrdering.delivery`, before anything is written, and the
//     business's own gateway is never refused by them;
//   - "free delivery above ₹X" is judged on the items AFTER the coupon;
//   - GST on the delivery fee is charged at the restaurant rate and the quote
//     and the checkout agree to the paisa;
//   - delivery hours are read in the outlet's timezone, never the server's;
//   - the address sheet's `checkDelivery` never echoes the pin.
// The concrete totals below are worked out by hand, not read off the code.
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
jest.mock('src/modules/order/order.service', () => ({
  OrderService: class OrderService {},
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
  assertSameRequest: jest.fn(),
  generateOrderNumber: () => 'ORD-TEST',
  generatePaymentNumber: () => 'PAY-TEST',
  idempotencyKeyReused: jest.fn(),
  isUniqueViolation: () => false,
  normalizePhone: jest.requireActual('src/lib/common/utils/phone.util')
    .normalizePhone,
  phoneKey: (p: string) => p,
  requestFingerprint: () => 'fp',
}));

import { BadRequestException, Logger } from '@nestjs/common';
import { loadGuestFeatureState } from 'src/lib/billing/guest-feature';
import { grantedGuestAccess } from 'src/lib/billing/guest-feature.testing';
import {
  OnlineOrderService,
  hasVerifiedPhone,
  mergeDeliverySettings,
} from './online-order.service';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';
import { DeliveryGuestCheckout } from 'src/modules/delivery/delivery-guest-checkout';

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

const MENU = {
  categories: [{ id: 'c-1', name: 'Mains' }],
  items: [
    { id: 'm-thali', categoryId: 'c-1', name: 'Thali', price: 100 },
    { id: 'm-tea', categoryId: 'c-1', name: 'Masala tea', price: 45 },
  ],
  modifierGroups: [],
};

// A square around central Bengaluru, as [lat, lng].
const ZONE = {
  id: 'z-1',
  name: 'Indiranagar',
  polygon: [
    [12.9, 77.5],
    [12.9, 77.7],
    [13.1, 77.7],
    [13.1, 77.5],
  ],
  deliveryFee: 40,
  minOrderAmount: 0,
  estimatedMinutes: 30,
  isActive: true,
};
// Distinctive digits so a JSON scan for the pin can't match anything else.
const INSIDE = { lat: 12.97161, lng: 77.64123 };
const OUTSIDE = { lat: 19.07283, lng: 72.87731 };

const DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];
const week = (entry: object) =>
  Object.fromEntries(DAYS.map((d) => [d, { ...entry }]));
const OPEN_ALL_WEEK = week({ open: '00:00', close: '23:59', isClosed: false });
const CLOSED_ALL_WEEK = week({ open: '11:00', close: '22:00', isClosed: true });
const TEN_TO_TEN = week({ open: '10:00', close: '22:00', isClosed: false });

const VERIFIED = {
  id: 'ec-1',
  phoneNumber: '+919800000001',
  phoneNumberVerified: true,
};

/**
 * A business whose storefront is open all week (Asia/Kolkata). `delivery` is
 * `settings.ordering.onlineOrdering.delivery`; undefined = nothing stored, so
 * the CX5 defaults apply (COD needs a verified phone, cap ₹2,000).
 */
function business(
  delivery?: Record<string, unknown>,
  online: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  return {
    id: 'r-1',
    status: 'active',
    name: 'Cafe',
    slug: 'cafe',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    address: null,
    // Delivery rides the `delivery` feature (plan §4.21).
    enabledFeatures: ['delivery'],
    settings: {
      taxRate: '5',
      businessHours: OPEN_ALL_WEEK,
      ordering: {
        onlineOrdering: {
          enabled: true,
          acceptsDelivery: true,
          acceptsTakeaway: true,
          minOrderAmount: 0,
          // `card` = a card on delivery / pickup (pay at the door).
          acceptedPaymentMethods: ['cash', 'card', 'online'],
          ...(delivery !== undefined && { delivery }),
          ...online,
        },
      },
    },
    ...extra,
  };
}

const COUPONS: Record<string, unknown> = {
  SAVE50: {
    coupon: { id: 'cp-50', code: 'SAVE50', discountType: 'fixed' },
    discountAmount: 50,
    freeDelivery: false,
  },
  SAVE60: {
    coupon: { id: 'cp-60', code: 'SAVE60', discountType: 'fixed' },
    discountAmount: 60,
    freeDelivery: false,
  },
  FREEDEL: {
    coupon: { id: 'cp-fd', code: 'FREEDEL', discountType: 'free_delivery' },
    discountAmount: 0,
    freeDelivery: true,
  },
};

type Row = Record<string, unknown>;

/**
 * A Prisma `where` evaluated against a row: equality, `in`/`notIn`/`not`,
 * `OR`/`AND`/`NOT`. Enough for the order counts here, so the specs judge the
 * rows a count matches rather than the shape of the filter.
 */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (key === 'AND') {
      return ([] as Row[]).concat(cond as Row).every((w) => matches(row, w));
    }
    if (key === 'NOT') {
      return !([] as Row[]).concat(cond as Row).some((w) => matches(row, w));
    }
    const value = row[key] ?? null;
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as Row;
      if ('in' in c && !(c.in as unknown[]).includes(value)) return false;
      if ('notIn' in c && (c.notIn as unknown[]).includes(value)) return false;
      if ('not' in c && value === c.not) return false;
      if ('equals' in c && value !== c.equals) return false;
      return true;
    }
    return value === cond;
  });
}

/** An earlier order of this guest (Customer c-1) at this business. */
const prior = (over: Row = {}): Row => ({
  businessId: 'r-1',
  customerId: 'c-1',
  deletedAt: null,
  status: 'completed',
  paymentStatus: 'paid',
  ...over,
});

function harness(
  restaurant = business(),
  zones: unknown[] = [ZONE],
  priorOrders: Row[] = [],
) {
  const created: any[] = [];
  const tx = {
    order: {
      create: jest.fn(async ({ data }) => {
        created.push(data);
        return { id: `o-${created.length}`, createdAt: new Date(), ...data };
      }),
    },
    delivery: { create: jest.fn().mockResolvedValue({ id: 'd-1' }) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const transaction = jest.fn((cb: (t: typeof tx) => unknown) => cb(tx));
  const prisma = withStaleCatalogReads({
    business: { findUnique: jest.fn().mockResolvedValue(restaurant) },
    catalogHead: {
      findFirst: jest.fn().mockResolvedValue({ categories: MENU }),
    },
    deliveryZone: { findMany: jest.fn().mockResolvedValue(zones) },
    deliveryBand: { findMany: jest.fn().mockResolvedValue([]) },
    customer: {
      findFirst: jest.fn().mockResolvedValue({ id: 'c-1' }),
      findUnique: jest.fn().mockResolvedValue({ id: 'c-1' }),
      create: jest.fn().mockResolvedValue({ id: 'c-new' }),
    },
    order: {
      count: jest.fn(({ where }: { where: Row }) =>
        Promise.resolve(priorOrders.filter((o) => matches(o, where)).length),
      ),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: transaction,
  });
  const coupons = {
    validateAndCompute: jest.fn(async (_r: string, code: string) => {
      const hit = COUPONS[code.trim().toUpperCase()];
      if (!hit) throw new BadRequestException('Invalid coupon code');
      return hit;
    }),
    recordRedemption: jest.fn(),
  };
  const linker = {
    findOrLinkCustomer: jest.fn().mockResolvedValue({ id: 'c-1' }),
  };
  const credentials = {
    // The business's own Razorpay keys are connected.
    getCredential: jest
      .fn()
      .mockImplementation((_id: string, provider: string) =>
        Promise.resolve(
          provider === 'razorpay'
            ? { enabled: true, secretKey: 'rzp_secret' }
            : null,
        ),
      ),
  };
  const online = new OnlineOrderService(
    prisma as never,
    { emitOrderCreated: jest.fn() } as never,
    {
      checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    } as never,
    none,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    // BND-3b: checkout's delivery port, as the delivery pack provides it.
    new DeliveryGuestCheckout({
      getZones: jest.fn().mockResolvedValue(zones),
    } as never),
    credentials as never,
    none,
    none,
    linker as never,
    coupons as never,
    none,
  );
  return { online, prisma, tx, created, transaction, coupons, linker };
}

const thali = (quantity = 1) => ({
  menuItemId: 'm-thali',
  name: 'Thali',
  quantity,
  basePrice: 100,
});
const tea = (quantity = 1) => ({
  menuItemId: 'm-tea',
  name: 'Masala tea',
  quantity,
  basePrice: 45,
});

type Cart = {
  orderType?: 'delivery' | 'takeaway';
  items?: object[];
  couponCode?: string;
  deliveryLocation?: { lat: number; lng: number };
};
const quoteBody = (cart: Cart = {}) =>
  ({
    orderType: cart.orderType ?? 'delivery',
    items: cart.items ?? [thali()],
    ...((cart.orderType ?? 'delivery') === 'delivery' && {
      deliveryLocation: cart.deliveryLocation ?? INSIDE,
    }),
    ...(cart.couponCode && { couponCode: cart.couponCode }),
  }) as never;
const checkoutBody = (
  cart: Cart & { paymentMethod?: string; phone?: string } = {},
) =>
  ({
    ...(quoteBody(cart) as object),
    customerName: 'Asha',
    customerPhone: cart.phone ?? '+919800000001',
    paymentMethod: cart.paymentMethod ?? 'cash',
    ...((cart.orderType ?? 'delivery') === 'delivery' && {
      deliveryAddress: '12 100 Feet Rd, Indiranagar',
    }),
  }) as never;

const codeOf = (err: any) => err?.getResponse?.()?.code;
const fail = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: unknown) => e as any,
  );

/** Nothing was written: no transaction, no order, no delivery, no audit. */
function expectNothingWritten(h: ReturnType<typeof harness>) {
  expect(h.transaction).not.toHaveBeenCalled();
  expect(h.created).toHaveLength(0);
  expect(h.tx.delivery.create).not.toHaveBeenCalled();
  expect(h.tx.auditLog.create).not.toHaveBeenCalled();
  expect(h.prisma.customer.create).not.toHaveBeenCalled();
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// ── 1. COD rules on checkout ───────────────────────────────────────────

describe('CX5 COD on checkout (plan §4.12)', () => {
  it('defaults: a guest paying cash on delivery is refused COD_NEEDS_VERIFIED_PHONE before any customer lookup or write', async () => {
    const h = harness(business());
    const err = await fail(h.online.checkout('cafe', checkoutBody()));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(codeOf(err)).toBe('COD_NEEDS_VERIFIED_PHONE');
    expectNothingWritten(h);
    // Refused before the guest's Customer row is looked up or created.
    expect(h.prisma.customer.findFirst).not.toHaveBeenCalled();
    expect(h.linker.findOrLinkCustomer).not.toHaveBeenCalled();
  });

  it('defaults: a guest paying cash at pickup is not refused (only the on/off switch applies to takeaway)', async () => {
    const h = harness(business());
    await h.online.checkout('cafe', checkoutBody({ orderType: 'takeaway' }));
    expect(h.created).toHaveLength(1);
  });

  it('a signed-in account whose verified phone is the checkout phone, typed differently, may pay cash', async () => {
    const h = harness(business());
    await h.online.checkout(
      'cafe',
      checkoutBody({ phone: '98000 00001' }),
      VERIFIED,
    );
    expect(h.created).toHaveLength(1);
    expect(h.created[0].customerInfo).toMatchObject({ paymentMethod: 'cash' });
    expect(h.tx.delivery.create).toHaveBeenCalledTimes(1);
  });

  it('verified, but a different checkout phone: refused, nothing written', async () => {
    const h = harness(business());
    const err = await fail(
      h.online.checkout(
        'cafe',
        checkoutBody({ phone: '+919800000002' }),
        VERIFIED,
      ),
    );
    expect(codeOf(err)).toBe('COD_NEEDS_VERIFIED_PHONE');
    expectNothingWritten(h);
    expect(h.linker.findOrLinkCustomer).not.toHaveBeenCalled();
  });

  it('signed in with the same phone but not verified: refused', async () => {
    const h = harness(business());
    const err = await fail(
      h.online.checkout('cafe', checkoutBody(), {
        ...VERIFIED,
        phoneNumberVerified: false,
      }),
    );
    expect(codeOf(err)).toBe('COD_NEEDS_VERIFIED_PHONE');
    expectNothingWritten(h);
  });

  it('codFor.delivery false: COD_NOT_AVAILABLE (checked before the phone rule), even for a verified account', async () => {
    const guest = harness(business({ codFor: { delivery: false } }));
    expect(
      codeOf(await fail(guest.online.checkout('cafe', checkoutBody()))),
    ).toBe('COD_NOT_AVAILABLE');
    expectNothingWritten(guest);

    const signedIn = harness(business({ codFor: { delivery: false } }));
    expect(
      codeOf(
        await fail(signedIn.online.checkout('cafe', checkoutBody(), VERIFIED)),
      ),
    ).toBe('COD_NOT_AVAILABLE');
    expectNothingWritten(signedIn);
  });

  it('codFor.takeaway false refuses cash at pickup, but not a takeaway paid through the gateway', async () => {
    const settings = business({ codFor: { takeaway: false } });
    const cash = harness(settings);
    expect(
      codeOf(
        await fail(
          cash.online.checkout('cafe', checkoutBody({ orderType: 'takeaway' })),
        ),
      ),
    ).toBe('COD_NOT_AVAILABLE');
    expectNothingWritten(cash);

    const gateway = harness(settings);
    await gateway.online.checkout(
      'cafe',
      checkoutBody({ orderType: 'takeaway', paymentMethod: 'razorpay' }),
    );
    expect(gateway.created).toHaveLength(1);
    expect(gateway.created[0].customerInfo).toMatchObject({
      paymentMethod: 'razorpay',
    });
  });

  describe('the cash cap, on the server total (fee and its GST included)', () => {
    // 2 x tea = 90 + 5% 4.50 + fee 40 + 5% 2.00 = 136.50
    // 1 x tea = 45 + 5% 2.25 + fee 40 + 5% 2.00 = 89.25
    const open = { codNeedsVerifiedPhone: false };

    it('above the cap: 400 COD_ABOVE_CAP with details.codCap, nothing written', async () => {
      const h = harness(business({ ...open, codCap: 100 }));
      const err = await fail(
        h.online.checkout('cafe', checkoutBody({ items: [tea(2)] })),
      );
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({
        code: 'COD_ABOVE_CAP',
        details: { codCap: 100 },
      });
      expectNothingWritten(h);
    });

    it('exactly at the cap is allowed; a paisa under the total is refused', async () => {
      const at = harness(business({ ...open, codCap: 89.25 }));
      await at.online.checkout('cafe', checkoutBody({ items: [tea(1)] }));
      expect(at.created).toHaveLength(1);
      expect(at.created[0].pricing.total).toBe(89.25);

      const under = harness(business({ ...open, codCap: 89.24 }));
      expect(
        codeOf(
          await fail(
            under.online.checkout('cafe', checkoutBody({ items: [tea(1)] })),
          ),
        ),
      ).toBe('COD_ABOVE_CAP');
      expectNothingWritten(under);
    });

    it('the default cap is ₹2,000; codCap null means no cap', async () => {
      // 30 x thali = 3000 + 150 + 40 + 2 = 3192
      const big = { items: [thali(30)] };
      const capped = harness(business(open));
      const err = await fail(capped.online.checkout('cafe', checkoutBody(big)));
      expect(err.getResponse()).toMatchObject({
        code: 'COD_ABOVE_CAP',
        details: { codCap: 2000 },
      });

      const uncapped = harness(business({ ...open, codCap: null }));
      await uncapped.online.checkout('cafe', checkoutBody(big));
      expect(uncapped.created).toHaveLength(1);
      expect(uncapped.created[0].pricing.total).toBe(3192);
    });

    it('the cap is a delivery rule: cash at pickup above it is fine', async () => {
      const h = harness(business({ ...open, codCap: 100 }));
      await h.online.checkout(
        'cafe',
        checkoutBody({ orderType: 'takeaway', items: [tea(4)] }),
      );
      expect(h.created).toHaveLength(1);
    });
  });

  describe('card on delivery is pay-at-the-door too', () => {
    it('a guest paying by card on delivery is refused COD_NEEDS_VERIFIED_PHONE before any customer lookup', async () => {
      const h = harness(business());
      const err = await fail(
        h.online.checkout('cafe', checkoutBody({ paymentMethod: 'card' })),
      );
      expect(codeOf(err)).toBe('COD_NEEDS_VERIFIED_PHONE');
      expectNothingWritten(h);
      expect(h.prisma.customer.findFirst).not.toHaveBeenCalled();
    });

    it('card on delivery above the cap: COD_ABOVE_CAP with details.codCap', async () => {
      const h = harness(
        business({ codNeedsVerifiedPhone: false, codCap: 100 }),
      );
      const err = await fail(
        h.online.checkout(
          'cafe',
          checkoutBody({ items: [tea(2)], paymentMethod: 'card' }),
        ),
      );
      expect(err.getResponse()).toMatchObject({
        code: 'COD_ABOVE_CAP',
        details: { codCap: 100 },
      });
      expectNothingWritten(h);
    });

    it('codFor.delivery false: card on delivery is COD_NOT_AVAILABLE as well', async () => {
      const h = harness(business({ codFor: { delivery: false } }));
      expect(
        codeOf(
          await fail(
            h.online.checkout('cafe', checkoutBody({ paymentMethod: 'card' })),
          ),
        ),
      ).toBe('COD_NOT_AVAILABLE');
      expectNothingWritten(h);
    });

    it('card on delivery within every rule is placed', async () => {
      const h = harness(business({ codNeedsVerifiedPhone: false }));
      await h.online.checkout('cafe', checkoutBody({ paymentMethod: 'card' }));
      expect(h.created).toHaveLength(1);
      expect(h.created[0].customerInfo).toMatchObject({
        paymentMethod: 'card',
      });
    });
  });

  describe('first delivery order prepaid (counts only settled orders)', () => {
    const rules = { codNeedsVerifiedPhone: false, firstOrderPrepaid: true };
    const refused = async (priorOrders: Row[], paymentMethod = 'cash') => {
      const h = harness(business(rules), [ZONE], priorOrders);
      const err = await fail(
        h.online.checkout('cafe', checkoutBody({ paymentMethod })),
      );
      expect(codeOf(err)).toBe('COD_FIRST_ORDER_PREPAID');
      expect(h.transaction).not.toHaveBeenCalled();
      expect(h.created).toHaveLength(0);
      return h;
    };
    const placed = async (priorOrders: Row[]) => {
      const h = harness(business(rules), [ZONE], priorOrders);
      await h.online.checkout('cafe', checkoutBody());
      expect(h.created).toHaveLength(1);
      return h;
    };

    it('no prior orders: COD_FIRST_ORDER_PREPAID, cash and card alike, counted for this business and customer', async () => {
      const h = await refused([]);
      const where = h.prisma.order.count.mock.calls.at(-1)![0].where;
      expect(where).toMatchObject({
        businessId: 'r-1',
        customerId: 'c-1',
        deletedAt: null,
      });
      await refused([], 'card');
    });

    it('an earlier unpaid, pending order does not unlock COD', async () => {
      await refused([prior({ status: 'pending', paymentStatus: 'pending' })]);
      await refused([
        prior({ status: 'pending_approval', paymentStatus: 'pending' }),
        prior({ status: 'cancelled', paymentStatus: 'pending' }),
      ]);
    });

    it('an earlier PAID order unlocks it', async () => {
      await placed([prior({ status: 'confirmed', paymentStatus: 'paid' })]);
    });

    it('an earlier COMPLETED order unlocks it', async () => {
      await placed([prior({ status: 'completed', paymentStatus: 'pending' })]);
    });

    it('a paid order that was deleted, or one at another business or for another customer, does not count', async () => {
      await refused([
        prior({ deletedAt: new Date('2026-10-01T00:00:00Z') }),
        prior({ businessId: 'r-2' }),
        prior({ customerId: 'c-other' }),
      ]);
    });

    it('only delivery: a first takeaway in cash is fine', async () => {
      const h = harness(business(rules));
      await h.online.checkout('cafe', checkoutBody({ orderType: 'takeaway' }));
      expect(h.created).toHaveLength(1);
    });
  });

  it('the business’s own gateway is never refused by the COD rules, however strict', async () => {
    const strictest = business({
      codFor: { delivery: false, takeaway: false },
      codCap: 1,
      codNeedsVerifiedPhone: true,
      firstOrderPrepaid: true,
    });
    for (const orderType of ['delivery', 'takeaway'] as const) {
      const h = harness(strictest);
      await h.online.checkout(
        'cafe',
        checkoutBody({ orderType, paymentMethod: 'razorpay' }),
      );
      expect(h.created).toHaveLength(1);
    }
  });
});

// ── 2. Free delivery above ─────────────────────────────────────────────

describe('CX5 free delivery above ₹X (items after the coupon)', () => {
  it('a ₹200 cart with freeAbove 150: no fee, no fee GST; quote, order and delivery row agree', async () => {
    const h = harness(
      business({ freeAbove: 150, codNeedsVerifiedPhone: false }),
    );
    const cart = { items: [thali(2)] };
    const quote = await h.online.quote('cafe', quoteBody(cart));
    // 200 + 5% 10 = 210, no fee.
    expect(quote.pricing.total).toBe(210);
    expect(quote.pricing.deliveryFee ?? 0).toBe(0);
    expect(quote.pricing.deliveryFeeTax ?? 0).toBe(0);
    expect(quote.delivery).toMatchObject({
      fee: 40, // the matched fee, before the waiver
      freeAboveApplied: true,
      freeAbove: 150,
      feeWaived: false,
      feeTax: 0,
    });

    await h.online.checkout('cafe', checkoutBody(cart));
    const order = h.created[0];
    expect(order.pricing).toEqual(quote.pricing);
    expect(order.balanceDue).toBe(210);
    expect(order.auditTrail[0].details).toMatchObject({
      freeDeliveryAbove: true,
    });
    expect(h.tx.delivery.create.mock.calls[0][0].data).toMatchObject({
      deliveryFee: 0,
      feeTax: 0,
      zoneId: 'z-1',
    });
  });

  it('below the threshold the fee and its GST are charged, and the trail says nothing about free delivery', async () => {
    const h = harness(
      business({ freeAbove: 150, codNeedsVerifiedPhone: false }),
    );
    // 100 + 45 = 145 < 150: 145 + 7.25 + 40 + 2 = 194.25
    const cart = { items: [thali(1), tea(1)] };
    const quote = await h.online.quote('cafe', quoteBody(cart));
    expect(quote.pricing).toMatchObject({ deliveryFee: 40, total: 194.25 });
    expect(quote.delivery?.freeAboveApplied).toBe(false);
    await h.online.checkout('cafe', checkoutBody(cart));
    expect(h.created[0].pricing).toEqual(quote.pricing);
    expect(h.created[0].auditTrail[0].details).not.toHaveProperty(
      'freeDeliveryAbove',
    );
  });

  it('exactly at the threshold counts', async () => {
    const h = harness(business({ freeAbove: 145 }));
    const quote = await h.online.quote(
      'cafe',
      quoteBody({ items: [thali(1), tea(1)] }),
    );
    expect(quote.delivery?.freeAboveApplied).toBe(true);
    expect(quote.pricing.total).toBe(152.25); // 145 + 7.25
  });

  it('a coupon that takes the cart under the threshold loses free delivery (₹200 − ₹60 = ₹140 < ₹150)', async () => {
    const h = harness(
      business({ freeAbove: 150, codNeedsVerifiedPhone: false }),
    );
    const cart = { items: [thali(2)], couponCode: 'SAVE60' };
    const quote = await h.online.quote('cafe', quoteBody(cart));
    // 200 − 60 = 140, + 5% 7 + fee 40 + 5% 2 = 189
    expect(quote.coupon).toMatchObject({ applied: true, discountAmount: 60 });
    expect(quote.delivery?.freeAboveApplied).toBe(false);
    expect(quote.pricing).toMatchObject({
      discountAmount: 60,
      deliveryFee: 40,
      deliveryFeeTax: 2,
      total: 189,
    });
    await h.online.checkout('cafe', checkoutBody(cart));
    expect(h.created[0].pricing).toEqual(quote.pricing);
    expect(h.created[0].auditTrail[0].details).not.toHaveProperty(
      'freeDeliveryAbove',
    );
    expect(h.tx.delivery.create.mock.calls[0][0].data).toMatchObject({
      deliveryFee: 40,
      feeTax: 2,
    });
  });

  it('a coupon that leaves the cart at the threshold keeps it (₹200 − ₹50 = ₹150)', async () => {
    const h = harness(
      business({ freeAbove: 150, codNeedsVerifiedPhone: false }),
    );
    const cart = { items: [thali(2)], couponCode: 'SAVE50' };
    const quote = await h.online.quote('cafe', quoteBody(cart));
    // 150 + 5% 7.50, no fee
    expect(quote.delivery?.freeAboveApplied).toBe(true);
    expect(quote.pricing.total).toBe(157.5);
    await h.online.checkout('cafe', checkoutBody(cart));
    expect(h.created[0].pricing).toEqual(quote.pricing);
    expect(h.created[0].auditTrail[0].details).toMatchObject({
      freeDeliveryAbove: true,
    });
  });
});

// ── 3. GST on the delivery fee ─────────────────────────────────────────

describe('CX5 GST on the delivery fee (plan §4.13)', () => {
  it('5% of the ₹40 fee = ₹2, inside taxAmount; quote and checkout agree; the delivery row carries it', async () => {
    const h = harness(business({ codNeedsVerifiedPhone: false }));
    const quote = await h.online.quote('cafe', quoteBody());
    // 100 + 5% 5 + 40 + 5% 2 = 147
    expect(quote.pricing).toMatchObject({
      subtotal: 100,
      deliveryFee: 40,
      deliveryFeeTax: 2,
      deliveryFeeTaxRate: 5,
      taxAmount: 7,
      total: 147,
    });
    expect(quote.delivery).toMatchObject({ feeTax: 2, feeTaxRate: 5 });

    await h.online.checkout('cafe', checkoutBody());
    const order = h.created[0];
    expect(order.pricing.total).toBe(quote.pricing.total);
    expect(order.pricing.deliveryFeeTax).toBe(quote.pricing.deliveryFeeTax);
    expect(order.pricing).toEqual(quote.pricing);
    expect(order.balanceDue).toBe(147);
    expect(h.tx.delivery.create.mock.calls[0][0].data.feeTax).toBe(
      order.pricing.deliveryFeeTax,
    );
  });

  it('to the paisa on an odd fee: 5% of ₹37.50 = ₹1.875 → ₹1.88', async () => {
    const h = harness(business({ codNeedsVerifiedPhone: false }), [
      { ...ZONE, deliveryFee: 37.5 },
    ]);
    const cart = { items: [tea(1)] };
    const quote = await h.online.quote('cafe', quoteBody(cart));
    // 45 + 2.25 + 37.50 + 1.88 = 86.63
    expect(quote.pricing).toMatchObject({
      deliveryFee: 37.5,
      deliveryFeeTax: 1.88,
      taxAmount: 4.13,
      total: 86.63,
    });
    await h.online.checkout('cafe', checkoutBody(cart));
    expect(h.created[0].pricing.total).toBe(86.63);
    expect(h.created[0].pricing.deliveryFeeTax).toBe(1.88);
    expect(h.tx.delivery.create.mock.calls[0][0].data).toMatchObject({
      deliveryFee: 37.5,
      feeTax: 1.88,
    });
  });

  it('a free-delivery coupon: no fee and no fee GST, anywhere', async () => {
    const h = harness(business({ codNeedsVerifiedPhone: false }));
    const cart = { couponCode: 'FREEDEL' };
    const quote = await h.online.quote('cafe', quoteBody(cart));
    // 100 + 5% = 105
    expect(quote.pricing.total).toBe(105);
    expect(quote.pricing.taxAmount).toBe(5);
    expect(quote.pricing.deliveryFee ?? 0).toBe(0);
    expect(quote.pricing.deliveryFeeTax ?? 0).toBe(0);
    expect(quote.delivery).toMatchObject({ feeWaived: true, feeTax: 0 });

    await h.online.checkout('cafe', checkoutBody(cart));
    expect(h.created[0].pricing).toEqual(quote.pricing);
    expect(h.tx.delivery.create.mock.calls[0][0].data).toMatchObject({
      deliveryFee: 0,
      feeTax: 0,
    });
  });
});

// ── 4. Delivery hours ──────────────────────────────────────────────────

describe('CX5 delivery hours, in the outlet’s timezone (plan §6.3)', () => {
  // Fake only the clock: promises and timers keep running.
  const at = (iso: string) => {
    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'setImmediate',
        'clearImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
    jest.setSystemTime(new Date(iso));
  };
  const tenToTen = () =>
    business({ windows: TEN_TO_TEN, codNeedsVerifiedPhone: false });

  it('01:30 in Kolkata (20:00 UTC, inside 10–22 in UTC): delivery is closed; checkout refuses, quote blocks', async () => {
    at('2026-10-21T20:00:00.000Z');
    const h = harness(tenToTen());
    const err = await fail(h.online.checkout('cafe', checkoutBody()));
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'DELIVERY_CLOSED',
      details: {
        timezone: 'Asia/Kolkata',
        // Opens at 10:00 IST = 04:30 UTC the same (Kolkata) morning.
        nextOpenAt: '2026-10-22T04:30:00.000Z',
      },
    });
    expectNothingWritten(h);

    const quote = await h.online.quote('cafe', quoteBody());
    expect(quote.canPlace).toBe(false);
    expect(quote.blockers.map((b) => b.code)).toEqual(['DELIVERY_CLOSED']);
    // The store itself is open; it's only delivery that's shut.
    expect(quote.store.isOpen).toBe(true);
  });

  it('takeaway at the same moment is unaffected', async () => {
    at('2026-10-21T20:00:00.000Z');
    const h = harness(tenToTen());
    const quote = await h.online.quote(
      'cafe',
      quoteBody({ orderType: 'takeaway' }),
    );
    expect(quote.canPlace).toBe(true);
    expect(quote.blockers).toEqual([]);
    await h.online.checkout('cafe', checkoutBody({ orderType: 'takeaway' }));
    expect(h.created).toHaveLength(1);
  });

  it('11:30 in Kolkata (06:00 UTC, before 10:00 in UTC): delivery is open', async () => {
    at('2026-10-22T06:00:00.000Z');
    const h = harness(tenToTen());
    const quote = await h.online.quote('cafe', quoteBody());
    expect(quote.canPlace).toBe(true);
    await h.online.checkout('cafe', checkoutBody());
    expect(h.created).toHaveLength(1);
  });

  it('every day closed: DELIVERY_CLOSED with no next opening', async () => {
    const h = harness(
      business({ windows: CLOSED_ALL_WEEK, codNeedsVerifiedPhone: false }),
    );
    const err = await fail(h.online.checkout('cafe', checkoutBody()));
    expect(err.getResponse()).toMatchObject({
      code: 'DELIVERY_CLOSED',
      details: { nextOpenAt: null },
    });
    expectNothingWritten(h);
    const quote = await h.online.quote('cafe', quoteBody());
    expect(quote.blockers.map((b) => b.code)).toContain('DELIVERY_CLOSED');
    expect(quote.canPlace).toBe(false);
  });
});

// ── 5. Quote `cod` block ───────────────────────────────────────────────

describe('CX5 quote `cod` block explains COD before Place', () => {
  it('guest, defaults: not available, needs a verified phone, cap 2000', async () => {
    const { online } = harness(business());
    const quote = await online.quote('cafe', quoteBody());
    expect(quote.cod).toEqual({
      available: false,
      reason: 'COD_NEEDS_VERIFIED_PHONE',
      codCap: 2000,
    });
    // COD is a payment choice, not a blocker: the order can still be paid online.
    expect(quote.canPlace).toBe(true);
  });

  it('verified signed-in account: available', async () => {
    const { online } = harness(business());
    const quote = await online.quote('cafe', quoteBody(), VERIFIED);
    expect(quote.cod).toEqual({ available: true, reason: null, codCap: 2000 });
  });

  it('above the cap: COD_ABOVE_CAP with the cap', async () => {
    const { online } = harness(
      business({ codNeedsVerifiedPhone: false, codCap: 100 }),
    );
    const quote = await online.quote('cafe', quoteBody({ items: [tea(2)] }));
    expect(quote.pricing.total).toBe(136.5);
    expect(quote.cod).toEqual({
      available: false,
      reason: 'COD_ABOVE_CAP',
      codCap: 100,
    });
  });

  it('takeaway: available to a guest, no cap; switched off → COD_NOT_AVAILABLE', async () => {
    const on = harness(business());
    expect(
      (await on.online.quote('cafe', quoteBody({ orderType: 'takeaway' }))).cod,
    ).toEqual({ available: true, reason: null, codCap: null });
    const off = harness(business({ codFor: { takeaway: false } }));
    expect(
      (await off.online.quote('cafe', quoteBody({ orderType: 'takeaway' })))
        .cod,
    ).toMatchObject({ available: false, reason: 'COD_NOT_AVAILABLE' });
  });

  it('first order prepaid: a signed-in first-timer is told; a guest is not known until checkout', async () => {
    const rules = business({ firstOrderPrepaid: true });
    const signedIn = harness(rules);
    expect(
      (await signedIn.online.quote('cafe', quoteBody(), VERIFIED)).cod,
    ).toMatchObject({ available: false, reason: 'COD_FIRST_ORDER_PREPAID' });

    const guest = harness(
      business({ firstOrderPrepaid: true, codNeedsVerifiedPhone: false }),
    );
    expect((await guest.online.quote('cafe', quoteBody())).cod).toMatchObject({
      available: true,
    });
  });

  it('first order prepaid: a signed-in guest with only an unpaid earlier order is still told; a paid one unlocks it', async () => {
    const rules = business({ firstOrderPrepaid: true });
    const unpaid = harness(
      rules,
      [ZONE],
      [prior({ status: 'pending', paymentStatus: 'pending' })],
    );
    expect(
      (await unpaid.online.quote('cafe', quoteBody(), VERIFIED)).cod,
    ).toMatchObject({ available: false, reason: 'COD_FIRST_ORDER_PREPAID' });

    const paid = harness(rules, [ZONE], [prior({ paymentStatus: 'paid' })]);
    expect(
      (await paid.online.quote('cafe', quoteBody(), VERIFIED)).cod,
    ).toEqual({ available: true, reason: null, codCap: 2000 });
  });
});

// ── 6. checkDelivery ───────────────────────────────────────────────────

describe('CX5 checkDelivery (address sheet live check)', () => {
  const noPin = (res: unknown) => {
    const json = JSON.stringify(res);
    for (const p of [INSIDE, OUTSIDE]) {
      expect(json).not.toContain(String(p.lat));
      expect(json).not.toContain(String(p.lng));
    }
  };

  it('delivery switched off: not serviceable, ORDER_TYPE_NOT_ACCEPTED, no zone read', async () => {
    const h = harness(business(undefined, { acceptsDelivery: false }));
    const res = await h.online.checkDelivery('cafe', {
      ...INSIDE,
      subtotal: 100,
    });
    expect(res).toMatchObject({
      serviceable: false,
      reason: 'ORDER_TYPE_NOT_ACCEPTED',
      fee: null,
    });
    expect(h.prisma.deliveryZone.findMany).not.toHaveBeenCalled();
    noPin(res);
  });

  it('without the `delivery` feature: not serviceable, ORDER_TYPE_NOT_ACCEPTED', async () => {
    const h = harness(business(undefined, {}, { enabledFeatures: [] }));
    // The plan gate reads the cached access state: no delivery toggle.
    jest
      .mocked(loadGuestFeatureState)
      .mockResolvedValueOnce(
        grantedGuestAccess({ enabledFeatures: ['menu', 'online-ordering'] }),
      );
    const res = await h.online.checkDelivery('cafe', {
      ...INSIDE,
      subtotal: 100,
    });
    expect(res).toMatchObject({
      serviceable: false,
      reason: 'ORDER_TYPE_NOT_ACCEPTED',
    });
    expect(h.prisma.deliveryZone.findMany).not.toHaveBeenCalled();
  });

  it('out of zone: not serviceable, DELIVERY_OUT_OF_ZONE', async () => {
    const h = harness(business());
    const res = await h.online.checkDelivery('cafe', {
      ...OUTSIDE,
      subtotal: 100,
    });
    expect(res).toMatchObject({
      serviceable: false,
      reason: 'DELIVERY_OUT_OF_ZONE',
      fee: null,
      etaFrom: null,
    });
    noPin(res);
  });

  it('in zone, below the minimum: serviceable with the fee, minimum, shortBy and an ETA window', async () => {
    const h = harness(business({ freeAbove: 300 }), [
      { ...ZONE, minOrderAmount: 150 },
    ]);
    const now = new Date('2026-10-22T06:00:00.000Z');
    const res = await h.online.checkDelivery(
      'cafe',
      { ...INSIDE, subtotal: 100 },
      now,
    );
    expect(res).toMatchObject({
      serviceable: true,
      reason: null,
      fee: 40,
      minOrder: 150,
      shortBy: 50,
      freeDelivery: false,
      freeAbove: 300,
      area: { kind: 'zone', id: 'z-1' },
    });
    const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
    expect(res.etaFrom).toMatch(iso);
    expect(res.etaTo).toMatch(iso);
    // After now: prep (30) + road (30) minutes out.
    expect(new Date(res.etaFrom!).getTime()).toBeGreaterThan(now.getTime());
    expect(new Date(res.etaTo!).getTime()).toBeGreaterThan(
      new Date(res.etaFrom!).getTime(),
    );
    noPin(res);
  });

  it('at or above freeAbove: free delivery, fee 0, no shortBy', async () => {
    const h = harness(business({ freeAbove: 150 }));
    const res = await h.online.checkDelivery('cafe', {
      ...INSIDE,
      subtotal: 150,
    });
    expect(res).toMatchObject({
      serviceable: true,
      fee: 0,
      freeDelivery: true,
      shortBy: null,
    });
    noPin(res);
  });

  it('a zone without minutes has no ETA', async () => {
    const h = harness(business(), [{ ...ZONE, estimatedMinutes: null }]);
    const res = await h.online.checkDelivery('cafe', { ...INSIDE });
    expect(res).toMatchObject({
      serviceable: true,
      etaFrom: null,
      etaTo: null,
    });
  });

  it('outside the delivery hours: not serviceable, DELIVERY_CLOSED, read in Kolkata time', async () => {
    const h = harness(business({ windows: TEN_TO_TEN }));
    const res = await h.online.checkDelivery(
      'cafe',
      { ...INSIDE, subtotal: 200 },
      new Date('2026-10-21T20:00:00.000Z'), // 01:30 IST
    );
    expect(res).toMatchObject({
      serviceable: false,
      reason: 'DELIVERY_CLOSED',
    });
    noPin(res);
    const open = await h.online.checkDelivery(
      'cafe',
      { ...INSIDE, subtotal: 200 },
      new Date('2026-10-22T06:00:00.000Z'), // 11:30 IST
    );
    expect(open.serviceable).toBe(true);
  });

  it('a suspended business throws and reads no zones', async () => {
    const h = harness(business(undefined, {}, { status: 'suspended' }));
    await expect(
      h.online.checkDelivery('cafe', { ...INSIDE, subtotal: 100 }),
    ).rejects.toThrow();
    expect(h.prisma.deliveryZone.findMany).not.toHaveBeenCalled();
  });
});

// ── 7. mergeDeliverySettings ───────────────────────────────────────────

describe('CX5 mergeDeliverySettings (partial save)', () => {
  const stored = {
    freeAbove: 150,
    codCap: 500,
    codFor: { delivery: false, takeaway: true },
    windows: { Monday: { open: '10:00', close: '22:00', isClosed: false } },
  };

  it('a partial patch keeps every stored key it does not name', () => {
    expect(mergeDeliverySettings(stored, { codCap: 300 })).toEqual({
      ...stored,
      codCap: 300,
    });
    // undefined is "not sent", never a clear.
    expect(
      mergeDeliverySettings(stored, { freeAbove: undefined, codCap: 300 }),
    ).toMatchObject({ freeAbove: 150 });
  });

  it('codFor merges key by key', () => {
    expect(
      mergeDeliverySettings(stored, {
        codFor: { delivery: undefined, takeaway: false },
      }).codFor,
    ).toEqual({ delivery: false, takeaway: false });
    expect(mergeDeliverySettings(null, { codFor: { delivery: true } })).toEqual(
      { codFor: { delivery: true } },
    );
  });

  it('windows null clears the delivery hours', () => {
    expect(mergeDeliverySettings(stored, { windows: null }).windows).toBeNull();
  });

  it('invalid windows: 400 ONLINE_ORDERING_INVALID, reason delivery_hours', () => {
    let err: any;
    try {
      mergeDeliverySettings(stored, {
        windows: { monday: { open: '25:00', close: '22:00' } },
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'ONLINE_ORDERING_INVALID',
      details: { reason: 'delivery_hours', day: 'Monday' },
    });
  });

  it('valid windows are stored normalised (day keys capitalised, isClosed filled)', () => {
    expect(
      mergeDeliverySettings(stored, {
        windows: {
          monday: { open: '10:00', close: '22:00' },
          SUNDAY: { isClosed: true },
        },
      }).windows,
    ).toEqual({
      Monday: { open: '10:00', close: '22:00', isClosed: false },
      Sunday: { open: '', close: '', isClosed: true },
    });
  });
});

describe('CX5 updateOnlineOrderingSettings merges delivery over what is stored', () => {
  function settingsHarness(storedDelivery: Record<string, unknown>) {
    const tx = {
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
      business: {
        findUnique: jest.fn().mockResolvedValue({
          settings: {
            ordering: {
              onlineOrdering: {
                enabled: true,
                acceptsTakeaway: true,
                acceptsDelivery: true,
                acceptedPaymentMethods: ['cash'],
                delivery: storedDelivery,
              },
            },
          },
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const online = new OnlineOrderService(
      prisma as never,
      none,
      none,
      none,
      none,
      none,
      { getReadiness: jest.fn() } as never,
      none,
      none,
      none,
      none,
      none,
    );
    return { online, tx };
  }

  it('writes the merged rules and returns them over the defaults', async () => {
    const { online, tx } = settingsHarness({
      freeAbove: 150,
      codFor: { delivery: false },
    });
    const saved = await online.updateOnlineOrderingSettings(
      'r-1',
      { delivery: { codCap: 500, codFor: { takeaway: false } } } as never,
      'u-1',
    );
    const written = tx.business.update.mock.calls[0][0];
    expect(written.where).toEqual({ id: 'r-1' });
    expect(written.data.settings.ordering.onlineOrdering.delivery).toEqual({
      freeAbove: 150,
      codCap: 500,
      codFor: { delivery: false, takeaway: false },
    });
    expect(saved.delivery).toMatchObject({
      freeAbove: 150,
      codCap: 500,
      codNeedsVerifiedPhone: true,
      firstOrderPrepaid: false,
      codFor: { delivery: false, takeaway: false },
      windows: null,
    });
  });

  it('invalid delivery hours write nothing', async () => {
    const { online, tx } = settingsHarness({ freeAbove: 150 });
    await expect(
      online.updateOnlineOrderingSettings(
        'r-1',
        {
          delivery: { windows: { funday: { open: '10:00', close: '11:00' } } },
        } as never,
        'u-1',
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'ONLINE_ORDERING_INVALID',
        details: { reason: 'delivery_hours' },
      },
    });
    expect(tx.business.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});

// ── 8. hasVerifiedPhone ────────────────────────────────────────────────

describe('CX5 hasVerifiedPhone', () => {
  it('no account, or an unverified one, never counts', () => {
    expect(hasVerifiedPhone(undefined, '+919800000001')).toBe(false);
    expect(
      hasVerifiedPhone(
        { ...VERIFIED, phoneNumberVerified: false },
        '+919800000001',
      ),
    ).toBe(false);
    // Truthy but not `true` is not verified.
    expect(
      hasVerifiedPhone({ ...VERIFIED, phoneNumberVerified: 'yes' }, null),
    ).toBe(false);
  });

  it('a verified flag without a (valid) phone never counts', () => {
    expect(
      hasVerifiedPhone({ id: 'ec-1', phoneNumberVerified: true }, null),
    ).toBe(false);
    expect(
      hasVerifiedPhone(
        { id: 'ec-1', phoneNumberVerified: true, phoneNumber: '123' },
        null,
      ),
    ).toBe(false);
  });

  it('no checkout phone (the quote): verified is enough', () => {
    expect(hasVerifiedPhone(VERIFIED, null)).toBe(true);
  });

  it('matches the checkout phone whatever its format, and only that phone', () => {
    for (const typed of ['98000 00001', '+91 98000-00001', '9800000001']) {
      expect(hasVerifiedPhone(VERIFIED, typed)).toBe(true);
    }
    expect(hasVerifiedPhone(VERIFIED, '+919800000002')).toBe(false);
    expect(hasVerifiedPhone(VERIFIED, 'not a phone')).toBe(false);
  });
});
