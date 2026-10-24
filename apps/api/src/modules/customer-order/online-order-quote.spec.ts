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
// BE-02 public quote (online + QR) on the real services with plain mocks.
// The rule under test: the total a customer is quoted is the total the order
// is created for (PRD 06 G2), coupon, delivery fee and tax included, and the
// quote reports order-level blockers instead of failing (ONL-FR-09, -10, -14).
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

import {
  BadRequestException,
  ConflictException,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import { loadGuestFeatureState } from 'src/lib/billing/guest-feature';
import {
  freeGuestAccess,
  grantedGuestAccess,
} from 'src/lib/billing/guest-feature.testing';
import { OnlineOrderService } from './online-order.service';
import { CustomerOrderService } from './customer-order.service';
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
    {
      id: 'm-burger',
      categoryId: 'c-1',
      name: 'Burger',
      price: 150,
      modifiers: {
        sizes: [
          { id: 's-reg', name: 'Regular', price: 0 },
          { id: 's-lg', name: 'Large', price: 40 },
        ],
        addOns: [
          { id: 'a-cheese', name: 'Cheese', price: 20 },
          { id: 'a-bacon', name: 'Bacon', price: 35 },
        ],
      },
    },
    {
      id: 'm-tea',
      categoryId: 'c-1',
      name: 'Masala tea',
      price: 45,
      isVegetarian: true,
    },
    {
      id: 'm-cake',
      categoryId: 'c-1',
      name: 'Cake',
      price: 120,
      customTaxRate: 18,
    },
    {
      id: 'm-gone',
      categoryId: 'c-1',
      name: 'Sold out',
      price: 90,
      isAvailable: false,
    },
  ],
  modifierGroups: [],
};

// A square around central Bengaluru, as [lat, lng] (CUS-15 axes).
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
const INSIDE = { lat: 12.97, lng: 77.64 };
const OUTSIDE = { lat: 19.07, lng: 72.87 };

const OPEN_ALL_WEEK = Object.fromEntries(
  [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ].map((d) => [d, { open: '00:00', close: '23:59', isClosed: false }]),
);
const CLOSED_ALL_WEEK = Object.fromEntries(
  Object.keys(OPEN_ALL_WEEK).map((d) => [
    d,
    { open: '11:00', close: '22:00', isClosed: true },
  ]),
);

function business(extra: Record<string, unknown> = {}, online = {}) {
  return {
    id: 'r-1',
    status: 'active',
    name: 'Cafe',
    slug: 'cafe',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    enabledFeatures: ['qr-ordering', 'delivery'],
    settings: {
      taxRate: '5',
      businessHours: OPEN_ALL_WEEK,
      ordering: {
        selfOrderEnabled: true,
        onlineOrdering: {
          enabled: true,
          acceptsDelivery: true,
          acceptsTakeaway: true,
          minOrderAmount: 0,
          acceptedPaymentMethods: ['cash', 'razorpay'],
          // CX5: these guests pay cash on delivery without signing in.
          delivery: { codNeedsVerifiedPhone: false },
          ...online,
        },
      },
    },
    ...extra,
  };
}

const COUPONS: Record<string, unknown> = {
  SAVE50: {
    coupon: {
      id: 'cp-1',
      code: 'SAVE50',
      discountType: 'fixed',
      description: '₹50 off',
    },
    discountAmount: 50,
    freeDelivery: false,
  },
  FREEDEL: {
    coupon: {
      id: 'cp-2',
      code: 'FREEDEL',
      discountType: 'free_delivery',
      description: null,
    },
    discountAmount: 0,
    freeDelivery: true,
  },
};

function harness(
  restaurant = business(),
  zones: unknown[] = [ZONE],
  menu: unknown = MENU,
) {
  const created: any[] = [];
  const tx = {
    order: {
      create: jest.fn(async ({ data }) => {
        created.push(data);
        return { id: `o-${created.length}`, ...data };
      }),
    },
    delivery: { create: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  const transaction = jest.fn((cb: (t: typeof tx) => unknown) => cb(tx));
  const prisma = withStaleCatalogReads({
    business: { findUnique: jest.fn().mockResolvedValue(restaurant) },
    catalogHead: {
      findFirst: jest.fn().mockResolvedValue({ categories: menu }),
    },
    deliveryZone: { findMany: jest.fn().mockResolvedValue(zones) },
    deliveryBand: { findMany: jest.fn().mockResolvedValue([]) },
    // Seated (BE-OO-25).
    table: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 't-1', status: 'occupied' }),
    },
    customer: {
      findFirst: jest.fn().mockResolvedValue({ id: 'c-1' }),
      findUnique: jest.fn().mockResolvedValue({ id: 'c-1' }),
    },
    order: {
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    qrBlock: { findFirst: jest.fn().mockResolvedValue(null) },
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
  const usage = {
    checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    incrementOrderUsage: jest.fn(),
  };
  const tax = { getSettings: jest.fn().mockResolvedValue({ enabled: false }) };
  const online = new OnlineOrderService(
    prisma as never,
    { emitOrderCreated: jest.fn() } as never,
    usage as never,
    { isOrderPaymentConfigured: () => false } as never,
    tax as never,
    // BND-3b: checkout's delivery port, as the delivery pack provides it.
    new DeliveryGuestCheckout({
      getZones: jest.fn().mockResolvedValue([ZONE]),
    } as never),
    { getCredential: jest.fn().mockResolvedValue(null) } as never,
    none,
    none,
    none,
    coupons as never,
    none,
  );
  const qr = new CustomerOrderService(
    prisma as never,
    { emitOrderCreated: jest.fn() } as never,
    none,
    usage as never,
    { isOrderPaymentConfigured: () => false } as never,
    tax as never,
  );
  return { online, qr, prisma, created, transaction, coupons };
}

const burgerLargeCheese = {
  menuItemId: 'm-burger',
  name: 'Burger',
  quantity: 2,
  basePrice: 150,
  modifiers: {
    size: { id: 's-lg', name: 'Large', price: 40 },
    addOns: [{ id: 'a-cheese', name: 'Cheese', price: 20 }],
  },
};
const tea = {
  menuItemId: 'm-tea',
  name: 'Masala tea',
  quantity: 3,
  basePrice: 45,
};
const cake = {
  menuItemId: 'm-cake',
  name: 'Cake',
  quantity: 1,
  basePrice: 120,
};

const codeOf = (err: any) => err?.getResponse?.()?.code;

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('BE-02: the online quote is what checkout charges', () => {
  const carts: Array<[string, Record<string, unknown>]> = [
    [
      'takeaway, modifiers',
      { orderType: 'takeaway', items: [burgerLargeCheese] },
    ],
    [
      'takeaway, mixed tax rates',
      { orderType: 'takeaway', items: [tea, cake, burgerLargeCheese] },
    ],
    [
      'takeaway, fixed coupon',
      {
        orderType: 'takeaway',
        items: [burgerLargeCheese, tea],
        couponCode: 'save50',
      },
    ],
    [
      'delivery, zone fee',
      { orderType: 'delivery', items: [tea, cake], deliveryLocation: INSIDE },
    ],
    [
      'delivery, coupon and zone fee',
      {
        orderType: 'delivery',
        items: [burgerLargeCheese, cake],
        deliveryLocation: INSIDE,
        couponCode: 'SAVE50',
      },
    ],
    [
      'delivery, free-delivery coupon',
      {
        orderType: 'delivery',
        items: [tea],
        deliveryLocation: INSIDE,
        couponCode: 'FREEDEL',
      },
    ],
  ];

  it.each(carts)('%s', async (_name, cart) => {
    const { online, created } = harness();
    const quote = await online.quote('cafe', cart as never);
    expect(quote.canPlace).toBe(true);
    expect(quote.blockers).toEqual([]);

    await online.checkout('cafe', {
      ...cart,
      customerName: 'Asha',
      customerPhone: '+919876543210',
      paymentMethod: 'cash',
      ...(cart.orderType === 'delivery' && {
        deliveryAddress: '12 100 Feet Rd, Indiranagar',
      }),
    } as never);

    expect(created).toHaveLength(1);
    expect(created[0].pricing).toEqual(quote.pricing);
    expect(created[0].balanceDue).toBe(quote.pricing.total);
    // Per-line echo matches the stored lines.
    expect(quote.lines.map((l) => l.totalPrice)).toEqual(
      created[0].items.map((i: any) => i.totalPrice),
    );
  });

  it('prices options from the menu: Large + Cheese burger x2 = (150+40+20) x 2', async () => {
    const { online } = harness();
    const quote = await online.quote('cafe', {
      orderType: 'takeaway',
      items: [burgerLargeCheese],
    } as never);
    expect(quote.lines[0]).toMatchObject({
      unitPrice: 210,
      totalPrice: 420,
      quantity: 2,
    });
    expect(quote.pricing).toMatchObject({
      subtotal: 420,
      taxAmount: 21,
      total: 441,
    });
  });

  it('puts the zone fee in the quote and the delivery block', async () => {
    const { online } = harness();
    const quote = await online.quote('cafe', {
      orderType: 'delivery',
      items: [tea],
      deliveryLocation: INSIDE,
    } as never);
    expect(quote.pricing.deliveryFee).toBe(40);
    expect(quote.delivery).toMatchObject({
      zoneId: 'z-1',
      fee: 40,
      feeWaived: false,
    });
  });
});

describe('BE-02: quote blockers (the order, not a line)', () => {
  it('closed store: STORE_CLOSED with nextOpenAt null when closed all week, still priced', async () => {
    const { online } = harness(
      business({
        settings: {
          ...business().settings,
          businessHours: CLOSED_ALL_WEEK,
        },
      }),
    );
    const quote = await online.quote('cafe', {
      orderType: 'takeaway',
      items: [tea],
    } as never);
    expect(quote.canPlace).toBe(false);
    expect(quote.blockers[0]).toMatchObject({ code: 'STORE_CLOSED' });
    expect(quote.store.isOpen).toBe(false);
    expect(quote.pricing.total).toBeGreaterThan(0);
  });

  it('pin outside every zone: DELIVERY_OUT_OF_ZONE and no fee', async () => {
    const { online } = harness();
    const quote = await online.quote('cafe', {
      orderType: 'delivery',
      items: [tea],
      deliveryLocation: OUTSIDE,
    } as never);
    expect(quote.blockers.map((b) => b.code)).toEqual(['DELIVERY_OUT_OF_ZONE']);
    expect(quote.pricing.deliveryFee).toBeUndefined();
    expect(quote.delivery).toBeNull();
  });

  it('no pin with zones configured: DELIVERY_LOCATION_REQUIRED', async () => {
    const { online } = harness();
    const quote = await online.quote('cafe', {
      orderType: 'delivery',
      items: [tea],
    } as never);
    expect(quote.blockers.map((b) => b.code)).toEqual([
      'DELIVERY_LOCATION_REQUIRED',
    ]);
  });

  it('below the zone minimum keeps the fee and says by how much', async () => {
    const { online } = harness(business(), [{ ...ZONE, minOrderAmount: 500 }]);
    const quote = await online.quote('cafe', {
      orderType: 'delivery',
      items: [tea],
      deliveryLocation: INSIDE,
    } as never);
    expect(quote.blockers[0]).toMatchObject({
      code: 'DELIVERY_BELOW_MINIMUM',
      details: { minOrderAmount: 500 },
    });
    expect(quote.pricing.deliveryFee).toBe(40);
  });

  it('below the business minimum: BELOW_MINIMUM_ORDER with shortBy', async () => {
    const { online } = harness(business({}, { minOrderAmount: 200 }));
    const quote = await online.quote('cafe', {
      orderType: 'takeaway',
      items: [tea],
    } as never);
    expect(quote.blockers[0]).toMatchObject({
      code: 'BELOW_MINIMUM_ORDER',
      details: { minOrderAmount: 200, shortBy: 65 },
    });
  });

  it('order type switched off: ORDER_TYPE_NOT_ACCEPTED', async () => {
    const { online } = harness(business({}, { acceptsDelivery: false }));
    const quote = await online.quote('cafe', {
      orderType: 'delivery',
      items: [tea],
      deliveryLocation: INSIDE,
    } as never);
    expect(quote.blockers.map((b) => b.code)).toContain(
      'ORDER_TYPE_NOT_ACCEPTED',
    );
  });

  it('a coupon that does not apply is reported and the rest is priced without it', async () => {
    const { online } = harness();
    const quote = await online.quote('cafe', {
      orderType: 'takeaway',
      items: [tea],
      couponCode: 'nope',
    } as never);
    expect(quote.coupon).toEqual({
      code: 'NOPE',
      applied: false,
      reason: 'Invalid coupon code',
    });
    expect(quote.pricing.discountAmount).toBe(0);
    expect(quote.canPlace).toBe(true);
  });
});

describe('BE-02: line errors are attached to their line', () => {
  it('a changed base price is a 400 ORDER_ITEM_INVALID at that line', async () => {
    const { online } = harness();
    const err = await online
      .quote('cafe', {
        orderType: 'takeaway',
        items: [tea, { ...cake, basePrice: 100 }],
      } as never)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_ITEM_INVALID');
    expect(err.getResponse().details).toMatchObject({
      lineIndex: 1,
      reason: 'item_price_changed',
    });
  });

  it('an unavailable item is refused at its line', async () => {
    const { online } = harness();
    const err = await online
      .quote('cafe', {
        orderType: 'takeaway',
        items: [
          {
            menuItemId: 'm-gone',
            name: 'Sold out',
            quantity: 1,
            basePrice: 90,
          },
        ],
      } as never)
      .catch((e) => e);
    expect(err.getResponse().details).toMatchObject({
      lineIndex: 0,
      reason: 'item_unavailable',
    });
  });

  it('an option that is not on the item is refused', async () => {
    const { online } = harness();
    const err = await online
      .quote('cafe', {
        orderType: 'takeaway',
        items: [
          {
            ...burgerLargeCheese,
            modifiers: {
              addOns: [{ id: 'a-made-up', name: 'Gold', price: 0 }],
            },
          },
        ],
      } as never)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_ITEM_INVALID');
  });
});

describe('BE-24: checkout refuses a closed store before writing anything', () => {
  it('STORE_CLOSED, no transaction', async () => {
    const { online, transaction } = harness(
      business({
        settings: { ...business().settings, businessHours: CLOSED_ALL_WEEK },
      }),
    );
    const err = await online
      .checkout('cafe', {
        orderType: 'takeaway',
        items: [tea],
        customerName: 'Asha',
        customerPhone: '+919876543210',
        paymentMethod: 'cash',
      } as never)
      .catch((e) => e);
    expect(codeOf(err)).toBe('STORE_CLOSED');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('config carries the server open state and the zone', async () => {
    const { online } = harness(
      business({
        settings: { ...business().settings, businessHours: CLOSED_ALL_WEEK },
      }),
    );
    const config = await online.getOnlineConfig('cafe');
    expect(config.store).toMatchObject({ isOpen: false, nextOpenAt: null });
    expect(config.business.timezone).toBe('Asia/Kolkata');
  });
});

describe('BE-OO-16/17: storefront brand and sold-out items', () => {
  it('config carries the business palette (default when unset)', async () => {
    const { online } = harness(
      business({ settings: { ...business().settings, palette: 'stone' } }),
    );
    expect((await online.getOnlineConfig('cafe')).business.palette).toBe(
      'stone',
    );
    const plain = harness();
    expect((await plain.online.getOnlineConfig('cafe')).business.palette).toBe(
      'luna',
    );
  });

  it('sold-out items stay on the menu, flagged and listed last', async () => {
    const { online, prisma } = harness();
    (prisma as Record<string, unknown>).menuItemReview = {
      groupBy: jest.fn().mockResolvedValue([]),
    };
    const menu = await online.getOnlineMenu('cafe');
    const items = menu.categories[0].items;
    expect(items.at(-1)).toMatchObject({ id: 'm-gone', isAvailable: false });
    expect(items.filter((i: any) => i.isAvailable)).toHaveLength(3);
    // The catalog's `isVegetarian` reaches the storefront as `isVeg`.
    expect(items.find((i: any) => i.id === 'm-tea')).toMatchObject({
      isVeg: true,
    });
  });
});

describe('BE-OO-18: the QR page checks its table on load', () => {
  it('ok; a missing table and a rotated token are both just invalid', async () => {
    const { qr, prisma } = harness();
    prisma.table.findUnique = jest
      .fn()
      .mockResolvedValueOnce({
        id: 't-4',
        qrToken: 'tok-1',
        status: 'occupied',
      })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 't-4',
        qrToken: 'tok-2',
        status: 'occupied',
      });
    (qr as any).upi = {
      getUpiSettings: jest.fn().mockResolvedValue({ enabled: false }),
    };
    const ok = await qr.getPublicBusinessInfo('cafe', '4', 'tok-1');
    expect(ok.table).toEqual({
      tableNumber: '4',
      status: 'ok',
      seated: true,
      pinRequired: false,
      paused: false,
    });
    const missing = await qr.getPublicBusinessInfo('cafe', '99', 'tok-1');
    const rotated = await qr.getPublicBusinessInfo('cafe', '4', 'tok-1');
    // An invalid QR says nothing else about the table (BE-OO-25).
    for (const r of [missing, rotated]) {
      expect(r.table).toEqual({
        tableNumber: r === missing ? '99' : '4',
        status: 'invalid',
        seated: false,
        pinRequired: false,
        paused: false,
      });
    }
  });
});

describe('BE-02: the QR quote is what place charges', () => {
  it('same pricing for the same cart', async () => {
    const { qr, created } = harness();
    const items = [burgerLargeCheese, tea, cake];
    const quote = await qr.quoteCustomerOrder('cafe', { items } as never);
    await qr.placeCustomerOrder('cafe', {
      tableNumber: '4',
      customerName: 'Asha',
      customerPhone: '+919876543211',
      items,
    } as never);
    expect(created[0].pricing).toEqual(quote.pricing);
    expect(quote.currency).toBe('INR');
  });

  it('CUS-34: a business without the qr-ordering feature refuses the QR menu and place', async () => {
    const { qr, transaction } = harness(business({ enabledFeatures: [] }));
    // The plan gate reads the cached access state: no qr-ordering toggle.
    const noQr = grantedGuestAccess({ enabledFeatures: [] });
    jest
      .mocked(loadGuestFeatureState)
      .mockResolvedValueOnce(noQr)
      .mockResolvedValueOnce(noQr);
    const quoteErr = await qr
      .quoteCustomerOrder('cafe', { items: [tea] } as never)
      .catch((e) => e);
    expect(codeOf(quoteErr)).toBe('SELF_ORDER_DISABLED');
    const placeErr = await qr
      .placeCustomerOrder('cafe', {
        tableNumber: '4',
        customerName: 'Asha',
        customerPhone: '+919876543211',
        items: [tea],
      } as never)
      .catch((e) => e);
    expect(codeOf(placeErr)).toBe('SELF_ORDER_DISABLED');
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('i18n PR 4: the guest menus carry the names in Hindi and Marathi', () => {
  const translated = {
    ...(MENU as Record<string, any>),
    categories: (MENU as Record<string, any>).categories.map((c: any) => ({
      ...c,
      translations: { mr: { name: 'मुख्य' }, fr: { name: 'x' } },
    })),
    items: (MENU as Record<string, any>).items.map((i: any) =>
      i.id === 'm-tea'
        ? {
            ...i,
            translations: {
              hi: { name: 'मसाला चाय', description: 'अदरक वाली' },
              mr: { name: '‮मसाला चहा' },
            },
          }
        : i,
    ),
  };

  it('online and QR: item and category translations, cleaned; prices unchanged', async () => {
    const { online, qr, prisma } = harness(business(), [ZONE], translated);
    (prisma as Record<string, unknown>).menuItemReview = {
      groupBy: jest.fn().mockResolvedValue([]),
    };
    for (const menu of [
      await online.getOnlineMenu('cafe'),
      await qr.getPublicMenu('cafe'),
    ]) {
      const cat = menu.categories[0] as any;
      expect(cat.translations).toEqual({ mr: { name: 'मुख्य' } });
      const tea = cat.items.find((i: any) => i.id === 'm-tea');
      expect(tea).toMatchObject({ name: 'Masala tea', price: 45 });
      expect(tea.translations).toEqual({
        hi: { name: 'मसाला चाय', description: 'अदरक वाली' },
        mr: { name: 'मसाला चहा' },
      });
      // An item without translations has no key at all.
      expect(cat.items.find((i: any) => i.id !== 'm-tea')).not.toHaveProperty(
        'translations',
      );
    }
  });
});

describe('QA-6: the quote keys a coupon on the same identity checkout will', () => {
  const unverified = {
    id: 'ec-g',
    phoneNumber: null,
    phoneNumberVerified: false,
  };
  const verified = {
    id: 'ec-p',
    phoneNumber: '+919800000057',
    phoneNumberVerified: true,
  };
  const cases: Array<[boolean, string, Record<string, unknown>, boolean]> = [
    [false, 'unverified', unverified, false],
    [false, 'verified', verified, true],
    [true, 'unverified', unverified, true],
    [true, 'verified', verified, true],
  ];
  it.each(cases)(
    'sign-in at checkout %s · %s account → identity %s',
    async (authEnabled, _label, account, isIdentity) => {
      const { online, coupons } = harness(business({}, { authEnabled }));
      await online.quote(
        'cafe',
        { orderType: 'takeaway', items: [tea], couponCode: 'SAVE50' } as never,
        account,
      );
      const ctx = (
        coupons.validateAndCompute.mock.calls[0] as unknown[]
      )[2] as {
        endCustomerId?: string;
        accountUnverified?: boolean;
      };
      expect(ctx.endCustomerId).toBe(isIdentity ? account.id : undefined);
      expect(ctx.accountUnverified).toBe(!isIdentity);
    },
  );

  it('a refusal for an unverified account is a quote line with the verify-phone reason', async () => {
    const { online, coupons } = harness();
    coupons.validateAndCompute.mockRejectedValueOnce(
      new UnprocessableEntityException({
        code: 'COUPON_PHONE_VERIFICATION_REQUIRED',
        message: 'Verify your phone number to use this coupon.',
      }),
    );
    const quote = await online.quote(
      'cafe',
      { orderType: 'takeaway', items: [tea], couponCode: 'FIRST50' } as never,
      unverified,
    );
    expect(quote.coupon).toEqual({
      code: 'FIRST50',
      applied: false,
      reason: 'Verify your phone number to use this coupon.',
    });
    expect(quote.pricing.discountAmount).toBe(0);
  });
});

/**
 * Pricing v3 §3.1–3.2 (money path): the guest plan gates. The access state
 * (tier, grants, toggles, grace) is the cached `biz-features` entry, mocked
 * per test; the business row in the fixture says nothing about the plan, so
 * nothing the client sends can change the answer.
 */
describe('pricing v3 P4: online ordering and QR plan gates', () => {
  const mockedAccess = jest.mocked(loadGuestFeatureState);
  const FREE = freeGuestAccess({
    enabledFeatures: [
      'menu',
      'tables',
      'online-ordering',
      'reviews',
      'qr-ordering',
      'delivery',
    ],
  });
  const IN_GRACE = new Date(Date.now() + 3 * 86_400_000);
  const checkoutDto = {
    orderType: 'takeaway',
    items: [tea],
    customerName: 'Asha',
    customerPhone: '+919876543210',
    paymentMethod: 'cash',
  };
  const plan = (state: ReturnType<typeof grantedGuestAccess>) =>
    mockedAccess.mockResolvedValue(state);
  afterEach(() => {
    mockedAccess.mockReset();
    mockedAccess.mockImplementation(() =>
      Promise.resolve(grantedGuestAccess()),
    );
  });

  it('Free: checkout is refused with the guest-safe code before any pricing, stock or order work', async () => {
    plan(FREE);
    const { online, prisma, created, transaction } = harness();
    const err = await online
      .checkout('cafe', checkoutDto as never)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(codeOf(err)).toBe('ONLINE_ORDERING_UNAVAILABLE');
    // Never plan language for a guest.
    expect(JSON.stringify(err.getResponse())).not.toMatch(
      /FEATURE_NOT_IN_PLAN|plan|tier|upgrade/i,
    );
    expect(prisma.catalogHead.findFirst).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(created).toHaveLength(0);
    // Keyed on the business resolved from the slug.
    expect(mockedAccess).toHaveBeenCalledWith(undefined, prisma, 'r-1');
  });

  it('Free: quote and coupon preview refuse whatever the body says', async () => {
    plan(FREE);
    const { online, prisma, coupons } = harness();
    for (const body of [
      { orderType: 'takeaway', items: [tea] },
      {
        orderType: 'delivery',
        items: [tea],
        deliveryLocation: INSIDE,
        couponCode: 'FREEDEL',
      },
    ]) {
      const err = await online.quote('cafe', body as never).catch((e) => e);
      expect(codeOf(err)).toBe('ONLINE_ORDERING_UNAVAILABLE');
    }
    const preview = await online
      .previewCoupon('cafe', {
        code: 'FREEDEL',
        subtotal: 500,
        orderType: 'takeaway',
      })
      .catch((e) => e);
    expect(codeOf(preview)).toBe('ONLINE_ORDERING_UNAVAILABLE');
    expect(coupons.validateAndCompute).not.toHaveBeenCalled();
    expect(prisma.catalogHead.findFirst).not.toHaveBeenCalled();
  });

  it('Free: the config answers view-only (acceptsOrders false, no delivery) instead of failing', async () => {
    plan(FREE);
    const { online } = harness();
    const config = await online.getOnlineConfig('cafe');
    expect(config.onlineOrdering).toMatchObject({
      enabled: true,
      acceptsOrders: false,
      acceptsDelivery: false,
      acceptsTakeaway: false,
    });
  });

  it('a grandfather grant for online-ordering keeps a Free business checking out', async () => {
    plan({ ...FREE, grants: ['online-ordering'] });
    const { online, created } = harness();
    const quote = await online.quote('cafe', {
      orderType: 'takeaway',
      items: [tea],
    } as never);
    expect(quote.canPlace).toBe(true);
    await online.checkout('cafe', checkoutDto as never);
    expect(created).toHaveLength(1);
    expect(created[0].pricing).toEqual(quote.pricing);
  });

  it('a tier:STARTER comp opens it too; the toggle must still be on', async () => {
    plan({ ...FREE, grants: ['tier:STARTER'] });
    const ok = harness();
    await ok.online.checkout('cafe', checkoutDto as never);
    expect(ok.created).toHaveLength(1);

    plan({ ...FREE, grants: ['tier:STARTER'], enabledFeatures: ['menu'] });
    const off = harness();
    const err = await off.online
      .checkout('cafe', checkoutDto as never)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ONLINE_ORDERING_UNAVAILABLE');
    expect(off.created).toHaveLength(0);
  });

  it('grace (downgraded, window open): a new order is refused, the config still answers', async () => {
    plan({ ...FREE, featureGraceExpiresAt: IN_GRACE });
    const { online, created } = harness();
    const err = await online
      .checkout('cafe', checkoutDto as never)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ONLINE_ORDERING_UNAVAILABLE');
    expect(created).toHaveLength(0);
    await expect(online.getOnlineConfig('cafe')).resolves.toBeDefined();
  });

  it('Starter (granted): checkout charges the server price', async () => {
    plan(
      freeGuestAccess({
        tier: 'STARTER',
        enabledFeatures: ['menu', 'online-ordering'],
      }),
    );
    const { online, created } = harness();
    await online.checkout('cafe', checkoutDto as never);
    expect(created).toHaveLength(1);
    expect(created[0].balanceDue).toBeGreaterThan(0);
  });

  it('QR (qr-ordering is STARTER): Free refuses the menu, quote and place with SELF_ORDER_DISABLED', async () => {
    plan(FREE);
    const { qr, transaction } = harness();
    for (const call of [
      () => qr.getPublicMenu('cafe'),
      () => qr.quoteCustomerOrder('cafe', { items: [tea] } as never),
      () =>
        qr.placeCustomerOrder('cafe', {
          tableNumber: '4',
          customerName: 'Asha',
          customerPhone: '+919876543211',
          items: [tea],
        } as never),
    ]) {
      expect(codeOf(await call().catch((e) => e))).toBe('SELF_ORDER_DISABLED');
    }
    expect(transaction).not.toHaveBeenCalled();
  });

  it('QR in grace: reads (menu, quote) still answer; placing an order is refused', async () => {
    plan({ ...FREE, featureGraceExpiresAt: IN_GRACE });
    const { qr, transaction } = harness();
    await expect(
      qr.quoteCustomerOrder('cafe', { items: [tea] } as never),
    ).resolves.toBeDefined();
    const err = await qr
      .placeCustomerOrder('cafe', {
        tableNumber: '4',
        customerName: 'Asha',
        customerPhone: '+919876543211',
        items: [tea],
      } as never)
      .catch((e) => e);
    expect(codeOf(err)).toBe('SELF_ORDER_DISABLED');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('delivery rides the plan check too: a Free business with the toggle on takes no delivery', async () => {
    plan({ ...FREE, grants: ['online-ordering'] });
    const { online } = harness();
    const config = await online.getOnlineConfig('cafe');
    expect(config.onlineOrdering.acceptsDelivery).toBe(false);
  });
});
