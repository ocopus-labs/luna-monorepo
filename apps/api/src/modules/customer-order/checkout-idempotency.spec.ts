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
import { consumeOrderQuota } from 'src/lib/billing/order-quota';
const quota = consumeOrderQuota as jest.Mock;
beforeEach(() => quota.mockClear());
// Real OnlineOrderService / CustomerOrderService with the idempotency key on
// checkout (BE-01): online (takeaway/delivery) and QR self-order.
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

import { BadRequestException, ConflictException } from '@nestjs/common';
import { OnlineOrderService } from './online-order.service';
import { CustomerOrderService } from './customer-order.service';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';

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
import { DeliveryGuestCheckout } from 'src/modules/delivery/delivery-guest-checkout';

const none = {} as never;
const MENU_ITEM = {
  id: 'm-1',
  name: 'Burger',
  price: 100,
  isAvailable: true,
  categoryId: 'c-1',
};

function world(
  opts: {
    accepted?: string[];
    razorpay?: { enabled: boolean; secretKey?: string } | null;
    stripe?: { enabled: boolean; secretKey?: string } | null;
    menuItems?: object[];
    currency?: string;
  } = {},
) {
  const { store, insertOrder } = createFakeOrderStore(
    withStaleCatalogReads({
      business: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'r-1',
          name: 'Shop',
          status: 'active',
          currency: opts.currency ?? 'INR',
          settings: {
            taxRate: '5',
            ordering: {
              selfOrderEnabled: true,
              onlineOrdering: {
                enabled: true,
                acceptsTakeaway: true,
                acceptsDelivery: true,
                acceptedPaymentMethods: opts.accepted ?? ['cash'],
                estimatedPrepTime: 25,
                // CX5: these guests pay cash on delivery without signing in.
                delivery: { codNeedsVerifiedPhone: false },
              },
            },
          },
        }),
      },
      catalogHead: {
        findFirst: jest.fn().mockResolvedValue({
          categories: { items: opts.menuItems ?? [MENU_ITEM] },
        }),
      },
      customer: {
        findFirst: jest.fn().mockResolvedValue({ id: 'cust-1' }),
        findUnique: jest.fn().mockResolvedValue({ id: 'cust-1' }),
        create: jest.fn(),
      },
      table: {
        // Seated (BE-OO-25).
        findUnique: jest.fn().mockResolvedValue({
          id: 't-1',
          tableNumber: '4',
          status: 'occupied',
        }),
      },
    }),
  );
  const usage = {
    checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    incrementOrderUsage: jest.fn(),
  };
  const gateway = { emitOrderCreated: jest.fn() };
  const tax = { getSettings: jest.fn().mockResolvedValue({ enabled: false }) };
  const credentials = {
    getCredential: jest
      .fn()
      .mockImplementation((_id: string, provider: string) =>
        Promise.resolve(
          provider === 'razorpay'
            ? (opts.razorpay ?? null)
            : provider === 'stripe'
              ? (opts.stripe ?? null)
              : null,
        ),
      ),
  };
  const events = { emit: jest.fn() };
  const online = new OnlineOrderService(
    store.client,
    gateway as never,
    usage as never,
    none,
    tax as never,
    // BND-3b: checkout's delivery port, as the delivery pack provides it.
    new DeliveryGuestCheckout(none),
    credentials as never,
    none,
    none,
    none,
    none,
    none,
    undefined,
    events as never,
  );
  const qr = new CustomerOrderService(
    store.client,
    gateway as never,
    none,
    usage as never,
    none,
    tax as never,
    undefined,
    undefined,
    events as never,
  );
  return {
    store,
    insertOrder,
    usage,
    gateway,
    online,
    qr,
    credentials,
    events,
  };
}

const onlineBody = (quantity = 1) =>
  ({
    items: [{ menuItemId: 'm-1', name: 'Burger', quantity, basePrice: 100 }],
    orderType: 'takeaway',
    customerName: 'Asha',
    customerPhone: '+919800000001',
    paymentMethod: 'cash',
    idempotencyKey: 'chk-0001',
  }) as never;

const qrBody = (quantity = 1) =>
  ({
    tableNumber: '4',
    customerName: 'Asha',
    customerPhone: '+919800000001',
    items: [{ menuItemId: 'm-1', name: 'Burger', quantity, basePrice: 100 }],
    idempotencyKey: 'qr-00001',
  }) as never;

describe('online checkout — idempotency key (BE-01)', () => {
  it('a retry returns the same order and tracking token, with no second side-effect', async () => {
    const { store, online, usage, gateway } = world();

    const first = await online.checkout('shop', onlineBody());
    const retry = await online.checkout('shop', onlineBody());

    expect(store.orders).toHaveLength(1);
    expect(retry.order.id).toBe(first.order.id);
    expect(retry.trackingToken).toBe(first.trackingToken);
    expect(retry.order.pricing).toEqual(first.order.pricing);
    expect(retry).toMatchObject({ idempotentReplay: true });
    // Counted once, inside the order transaction (BE-PA-20).
    expect(quota).toHaveBeenCalledTimes(1);
    expect(gateway.emitOrderCreated).toHaveBeenCalledTimes(1);
    expect(
      store.sideEffects.filter((e) => e.table === 'auditLog'),
    ).toHaveLength(1);
  });

  it('a retry is not stopped by the per-phone cooldown the first attempt armed', async () => {
    const { online } = world();
    const first = await online.checkout('shop', onlineBody());
    // Five more retries of the same checkout: all replays, none refused.
    for (let i = 0; i < 5; i++) {
      const again = await online.checkout('shop', onlineBody());
      expect(again.order.id).toBe(first.order.id);
    }
  });

  it('the same key with a different cart is a 409', async () => {
    const { online, store } = world();
    await online.checkout('shop', onlineBody(1));
    await expect(online.checkout('shop', onlineBody(2))).rejects.toMatchObject({
      response: { code: 'IDEMPOTENCY_KEY_REUSED' },
    });
    expect(store.orders).toHaveLength(1);
  });

  it('a lost race returns the winner and rolls back its own audit row', async () => {
    const a = world();
    const winner = await a.online.checkout('shop', onlineBody());
    const winnerRow = a.store.orders[0];

    const b = world();
    b.store.beforeNextCreate(() => b.insertOrder({ ...winnerRow }));
    const result = await b.online.checkout('shop', onlineBody());

    expect(result.order.id).toBe(winner.order.id);
    expect(result.trackingToken).toBe(winner.trackingToken);
    expect(b.store.orders).toHaveLength(1);
    expect(b.store.sideEffects).toHaveLength(0);
    expect(quota).toHaveBeenCalledTimes(1); // only the winner (world a)
  });

  it('without a key two checkouts are two orders', async () => {
    const { online, store } = world();
    const body = { ...(onlineBody() as object), idempotencyKey: undefined };
    await online.checkout('shop', body as never);
    await online.checkout('shop', body as never);
    expect(store.orders).toHaveLength(2);
  });
});

describe('online checkout — payment method (BE-RZP-20)', () => {
  const withMethod = (paymentMethod: string, key = `chk-${paymentMethod}-1`) =>
    ({
      ...(onlineBody() as object),
      paymentMethod,
      idempotencyKey: key,
    }) as never;
  const ownKeys = { enabled: true, secretKey: 'rzp_secret' };

  it('Pay online (`razorpay`) is accepted when the owner accepts `online` and has their own keys', async () => {
    const { online, store, credentials } = world({
      accepted: ['cash', 'online'],
      razorpay: ownKeys,
    });
    await online.checkout('shop', withMethod('razorpay'));
    expect(store.orders).toHaveLength(1);
    expect(store.orders[0].customerInfo).toMatchObject({
      paymentMethod: 'razorpay',
    });
    expect(credentials.getCredential).toHaveBeenCalledWith('r-1', 'razorpay');
  });

  it('refuses `razorpay` when the store does not accept online payment', async () => {
    const { online, store } = world({ accepted: ['cash'], razorpay: ownKeys });
    await expect(
      online.checkout('shop', withMethod('razorpay')),
    ).rejects.toMatchObject({
      response: { code: 'PAYMENT_METHOD_NOT_ACCEPTED' },
    });
    expect(store.orders).toHaveLength(0);
  });

  it.each([
    ['no keys', null],
    ['disabled keys', { enabled: false, secretKey: 'rzp_secret' }],
    ['no secret', { enabled: true }],
  ])(
    'refuses `razorpay` with %s, before an unpayable order exists',
    async (_label, razorpay) => {
      const { online, store } = world({
        accepted: ['cash', 'online'],
        razorpay,
      });
      await expect(
        online.checkout('shop', withMethod('razorpay')),
      ).rejects.toMatchObject({ response: { code: 'PAYMENTS_UNAVAILABLE' } });
      expect(store.orders).toHaveLength(0);
      expect(store.sideEffects).toHaveLength(0);
    },
  );

  it.each([
    [
      'razorpay',
      'LYD',
      { razorpay: { enabled: true, secretKey: 'rzp_secret' } },
    ],
    ['stripe', 'IQD', { stripe: { enabled: true, secretKey: 'sk_test_x' } }],
  ] as const)(
    'CH-1c: refuses `%s` in %s (a currency it cannot charge), before an unpayable order exists',
    async (method, currency, keys) => {
      const { online, store, credentials } = world({
        accepted: ['cash', 'online'],
        currency,
        ...keys,
      });
      await expect(
        online.checkout('shop', withMethod(method)),
      ).rejects.toMatchObject({ response: { code: 'PAYMENTS_UNAVAILABLE' } });
      expect(store.orders).toHaveLength(0);
      expect(store.sideEffects).toHaveLength(0);
      // Refused on the currency alone: the keys are not even read.
      expect(credentials.getCredential).not.toHaveBeenCalled();
    },
  );

  it('CH-1c: JPY and KWD businesses still take `razorpay` and `stripe` online', async () => {
    for (const currency of ['JPY', 'KWD']) {
      const w = world({
        accepted: ['online'],
        currency,
        razorpay: ownKeys,
        stripe: { enabled: true, secretKey: 'sk_test_x' },
      });
      await w.online.checkout('shop', withMethod('razorpay'));
      expect(w.store.orders).toHaveLength(1);
    }
  });

  it('a replay returns the placed order even after the keys are removed', async () => {
    const w = world({ accepted: ['cash', 'online'], razorpay: ownKeys });
    const first = await w.online.checkout('shop', withMethod('razorpay'));
    w.credentials.getCredential.mockResolvedValue(null);
    const retry = await w.online.checkout('shop', withMethod('razorpay'));
    expect(retry.order.id).toBe(first.order.id);
    expect(retry).toMatchObject({ idempotentReplay: true });
    expect(w.store.orders).toHaveLength(1);
  });

  it('`online` also covers the business’s own Stripe, with its keys', async () => {
    const withKeys = world({
      accepted: ['online'],
      stripe: { enabled: true, secretKey: 'sk_test_x' },
    });
    await withKeys.online.checkout('shop', withMethod('stripe'));
    expect(withKeys.store.orders).toHaveLength(1);

    const without = world({ accepted: ['online'], stripe: null });
    await expect(
      without.online.checkout('shop', withMethod('stripe')),
    ).rejects.toMatchObject({ response: { code: 'PAYMENTS_UNAVAILABLE' } });
    expect(without.store.orders).toHaveLength(0);
  });

  it('cash needs no gateway', async () => {
    const { online, store, credentials } = world({
      accepted: ['cash', 'online'],
      razorpay: null,
    });
    await online.checkout('shop', withMethod('cash'));
    expect(store.orders).toHaveLength(1);
    expect(credentials.getCredential).not.toHaveBeenCalled();
  });
});

describe('QR self-order — idempotency key (BE-01)', () => {
  it('a retry returns the same order and tracking token', async () => {
    const { store, qr, usage, gateway } = world();

    const first = await qr.placeCustomerOrder('shop', qrBody());
    const retry = await qr.placeCustomerOrder('shop', qrBody());

    expect(store.orders).toHaveLength(1);
    expect(retry.order.id).toBe(first.order.id);
    expect(retry.trackingToken).toBe(first.trackingToken);
    expect(retry).toMatchObject({ idempotentReplay: true });
    // Counted once, inside the order transaction (BE-PA-20).
    expect(quota).toHaveBeenCalledTimes(1);
    expect(gateway.emitOrderCreated).toHaveBeenCalledTimes(1);
  });

  it('the same key with a different cart is a 409', async () => {
    const { qr } = world();
    await qr.placeCustomerOrder('shop', qrBody(1));
    await expect(
      qr.placeCustomerOrder('shop', qrBody(3)),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a key that belongs to an online order never replays it on the QR route', async () => {
    const { online, qr } = world();
    await online.checkout('shop', {
      ...(onlineBody() as object),
      idempotencyKey: 'shared-key',
    } as never);
    await expect(
      qr.placeCustomerOrder('shop', {
        ...(qrBody() as object),
        idempotencyKey: 'shared-key',
      } as never),
    ).rejects.toMatchObject({
      response: { code: 'IDEMPOTENCY_KEY_REUSED' },
    });
  });

  it('still re-validates prices on a fresh (non-replay) request', async () => {
    const { qr } = world();
    await expect(
      qr.placeCustomerOrder('shop', {
        ...(qrBody() as object),
        items: [
          { menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 1 },
        ],
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('online and QR modifier validation (CUS-17)', () => {
  const withBadModifier = (body: object) => ({
    ...body,
    idempotencyKey: undefined,
    items: [
      {
        menuItemId: 'm-1',
        name: 'Burger',
        quantity: 1,
        basePrice: 100,
        modifiers: { addOns: [{ id: 'made-up', name: 'Cheese', price: 0 }] },
      },
    ],
  });

  it('online checkout rejects an unknown modifier id even when the item has no modifiers', async () => {
    const { online, store } = world();
    await expect(
      online.checkout('shop', withBadModifier(onlineBody() as object) as never),
    ).rejects.toThrow('Unknown add-on "Cheese" for "Burger"');
    expect(store.orders).toHaveLength(0);
  });

  it('QR self-order rejects it too', async () => {
    const { qr, store } = world();
    await expect(
      qr.placeCustomerOrder(
        'shop',
        withBadModifier(qrBody() as object) as never,
      ),
    ).rejects.toThrow('Unknown add-on "Cheese" for "Burger"');
    expect(store.orders).toHaveLength(0);
  });
});

describe('online delivery checkout creates the pending delivery (BE-DLV-01)', () => {
  it('one row with the customer, address and notes, in the order transaction', async () => {
    const { online, store } = world();
    const body = {
      ...(onlineBody() as object),
      orderType: 'delivery',
      deliveryAddress: '12 MG Road, Pune 411001',
      deliveryNotes: 'Ring twice',
    } as never;
    const first = await online.checkout('shop', body);
    await online.checkout('shop', body);

    const deliveries = store.sideEffects.filter((e) => e.table === 'delivery');
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].data).toMatchObject({
      orderId: first.order.id,
      status: 'pending',
      customerName: 'Asha',
      customerPhone: '+919800000001',
      customerAddress: '12 MG Road, Pune 411001',
      notes: 'Ring twice',
    });
  });
});

describe('online delivery fee from the zone (BE-24)', () => {
  const ZONE = {
    id: 'z-1',
    name: 'Kothrud',
    polygon: [
      [18.0, 73.8],
      [19.0, 73.8],
      [19.0, 73.9],
      [18.0, 73.9],
    ],
    deliveryFee: '40.00',
    minOrderAmount: '0',
    estimatedMinutes: 35,
  };
  const body = (location?: { lat: number; lng: number }) =>
    ({
      ...(onlineBody() as object),
      idempotencyKey: undefined,
      orderType: 'delivery',
      deliveryAddress: '12 MG Road, Pune 411001',
      ...(location && { deliveryLocation: location }),
    }) as never;

  it('charges the zone fee in pricing and stores it on the delivery', async () => {
    const { online, store } = world();
    store.client.deliveryZone.findMany.mockResolvedValue([ZONE]);

    const res = await online.checkout('shop', body({ lat: 18.5, lng: 73.85 }));

    // CX5 (plan §4.13): 100 + 5% on the food + 40 delivery + 5% on the fee.
    expect(res.order.pricing).toMatchObject({
      subtotal: 100,
      taxAmount: 7,
      deliveryFee: 40,
      deliveryFeeTax: 2,
      deliveryFeeTaxRate: 5,
      total: 147,
    });
    expect(Number(store.orders[0].balanceDue)).toBe(147);
    expect(
      store.sideEffects.find((e) => e.table === 'delivery')!.data,
    ).toMatchObject({
      deliveryFee: 40,
      feeTax: 2,
      zoneId: 'z-1',
      latitude: 18.5,
    });
  });

  it('refuses an out-of-zone pin before writing anything', async () => {
    const { online, store } = world();
    store.client.deliveryZone.findMany.mockResolvedValue([ZONE]);
    await expect(
      online.checkout('shop', body({ lat: 18.5, lng: 80 })),
    ).rejects.toMatchObject({ response: { code: 'DELIVERY_OUT_OF_ZONE' } });
    expect(store.orders).toHaveLength(0);
  });
});

describe('online and QR price options from the menu (BE-43 linked groups)', () => {
  const menu = {
    categories: {
      items: [
        { ...MENU_ITEM, modifierGroupIds: ['g-sauce'] },
        {
          id: 'm-2',
          name: 'Fries',
          price: 50,
          isAvailable: true,
          categoryId: 'c-1',
        },
      ],
      modifierGroups: [
        {
          id: 'g-sauce',
          name: 'Sauce',
          multiSelect: true,
          options: [{ id: 'o-bbq', name: 'BBQ', price: 15 }],
        },
      ],
    },
  };
  const lines = (menuItemId: string, basePrice: number) => [
    {
      menuItemId,
      name: 'X',
      quantity: 2,
      basePrice,
      modifiers: { addOns: [{ id: 'o-bbq', name: 'Gold', price: 15 }] },
    },
  ];

  it('stores the menu option name and charges (item + option) × qty', async () => {
    const { online, qr, store } = world();
    (store.client as any).catalogHead.findFirst.mockResolvedValue(menu);
    await online.checkout('shop', {
      ...(onlineBody() as object),
      idempotencyKey: undefined,
      items: lines('m-1', 100),
    } as never);
    await qr.placeCustomerOrder('shop', {
      ...(qrBody() as object),
      idempotencyKey: undefined,
      items: lines('m-1', 100),
    } as never);
    for (const order of store.orders) {
      expect((order.items as any[])[0]).toMatchObject({
        totalPrice: 230,
        modifiers: { addOns: [{ id: 'o-bbq', name: 'BBQ', price: 15 }] },
      });
    }
    expect(store.orders).toHaveLength(2);
  });

  it('refuses an option of a group the item does not carry', async () => {
    const { online, qr, store } = world();
    (store.client as any).catalogHead.findFirst.mockResolvedValue(menu);
    await expect(
      online.checkout('shop', {
        ...(onlineBody() as object),
        idempotencyKey: undefined,
        items: lines('m-2', 50),
      } as never),
    ).rejects.toThrow('Unknown add-on "Gold" for "Fries"');
    await expect(
      qr.placeCustomerOrder('shop', {
        ...(qrBody() as object),
        idempotencyKey: undefined,
        items: lines('m-2', 50),
      } as never),
    ).rejects.toThrow('Unknown add-on "Gold" for "Fries"');
    expect(store.orders).toHaveLength(0);
  });
});

describe('tracking token column (indexed guest lookup)', () => {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('QR place asks for an E1 push to whoever can accept it (order.awaiting_approval)', async () => {
    const { qr, events } = world();
    const placed = await qr.placeCustomerOrder('shop', qrBody());
    expect(events.emit).toHaveBeenCalledWith(
      'order.awaiting_approval',
      expect.objectContaining({ orderId: placed.order.id }),
    );
    // Ids only: the push path never receives the cart, customer or total.
    const payload = events.emit.mock.calls.find(
      (c) => c[0] === 'order.awaiting_approval',
    )?.[1];
    expect(Object.keys(payload).sort()).toEqual(['businessId', 'orderId']);
  });

  it('QR place writes the token to the column and keeps the JSON copy', async () => {
    const { store, qr } = world();
    const placed = await qr.placeCustomerOrder('shop', qrBody());
    const row = store.orders[0];
    expect(placed.trackingToken).toMatch(uuid);
    expect(row.trackingToken).toBe(placed.trackingToken);
    expect(row.customerInfo.trackingToken).toBe(placed.trackingToken);
  });

  it('online checkout writes the token to the column and keeps the JSON copy', async () => {
    const { store, online } = world();
    const placed = await online.checkout('shop', onlineBody());
    const row = store.orders[0];
    expect(placed.trackingToken).toMatch(uuid);
    expect(row.trackingToken).toBe(placed.trackingToken);
    expect(row.customerInfo.trackingToken).toBe(placed.trackingToken);
  });

  it('a QR replay returns the token the column holds, which the lookup resolves', async () => {
    const { store, qr } = world();
    const first = await qr.placeCustomerOrder('shop', qrBody());
    const retry = await qr.placeCustomerOrder('shop', qrBody());
    expect(retry).toMatchObject({ idempotentReplay: true });
    expect(retry.trackingToken).toBe(first.trackingToken);
    expect(retry.trackingToken).toBe(store.orders[0].trackingToken);
    const found = await store.client.order.findUnique({
      where: { trackingToken: retry.trackingToken },
    });
    expect(found.id).toBe(first.order.id);
  });

  it('a replay of an order placed before the column existed falls back to the JSON token', async () => {
    const { store, qr, online } = world();
    const qrFirst = await qr.placeCustomerOrder('shop', qrBody());
    const onlineFirst = await online.checkout('shop', onlineBody());
    for (const o of store.orders) o.trackingToken = null;

    const qrRetry = await qr.placeCustomerOrder('shop', qrBody());
    const onlineRetry = await online.checkout('shop', onlineBody());
    expect(qrRetry.trackingToken).toBe(qrFirst.trackingToken);
    expect(onlineRetry.trackingToken).toBe(onlineFirst.trackingToken);
  });
});

describe('push: order.awaiting_approval (NAT-02 review)', () => {
  const awaiting = (events: { emit: jest.Mock }) =>
    events.emit.mock.calls.filter((c) => c[0] === 'order.awaiting_approval');

  it('online placement emits it once with exactly {businessId, orderId}', async () => {
    const { online, events } = world();
    const placed = await online.checkout('shop', onlineBody());
    const calls = awaiting(events);
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0][1]).sort()).toEqual(['businessId', 'orderId']);
    expect(calls[0][1].orderId).toBe(placed.order.id);
  });

  it('a replayed checkout (early key) emits no second event, QR and online', async () => {
    const a = world();
    await a.online.checkout('shop', onlineBody());
    await a.online.checkout('shop', onlineBody());
    expect(awaiting(a.events)).toHaveLength(1);
    const b = world();
    await b.qr.placeCustomerOrder('shop', qrBody());
    await b.qr.placeCustomerOrder('shop', qrBody());
    expect(awaiting(b.events)).toHaveLength(1);
  });

  it('a lost race (P2002 → the winner) emits nothing for the loser, QR and online', async () => {
    const a = world();
    await a.online.checkout('shop', onlineBody());
    const b = world();
    b.store.beforeNextCreate(() => b.insertOrder({ ...a.store.orders[0] }));
    await b.online.checkout('shop', onlineBody());
    expect(awaiting(b.events)).toHaveLength(0);

    const c = world();
    await c.qr.placeCustomerOrder('shop', qrBody());
    const d = world();
    d.store.beforeNextCreate(() => d.insertOrder({ ...c.store.orders[0] }));
    await d.qr.placeCustomerOrder('shop', qrBody());
    expect(awaiting(d.events)).toHaveLength(0);
  });

  it('a throwing emit still returns the placed order', async () => {
    const { qr, online, events } = world();
    events.emit.mockImplementation(() => {
      throw new Error('listener blew up');
    });
    await expect(
      qr.placeCustomerOrder('shop', qrBody()),
    ).resolves.toMatchObject({
      order: expect.objectContaining({ status: 'pending_approval' }),
    });
    await expect(online.checkout('shop', onlineBody())).resolves.toMatchObject({
      order: expect.anything(),
    });
  });
});

describe('guest contact details stay out of audit records (compliance PR-1)', () => {
  it('QR order create: the audit row and the order trail carry the customer id, never the guest name', async () => {
    const { store, qr } = world();
    const placed = await qr.placeCustomerOrder('shop', qrBody());

    const audits = store.sideEffects.filter((e) => e.table === 'auditLog');
    expect(audits).toHaveLength(1);
    const details = audits[0].data.details as Record<string, unknown>;
    expect(details).not.toHaveProperty('customerName');
    expect(typeof details.customerId).toBe('string');
    expect(JSON.stringify(audits[0].data)).not.toContain('Asha');

    const order = store.orders.find((o) => o.id === placed.order.id);
    expect(JSON.stringify(order?.auditTrail)).not.toContain('Asha');
  });

  it('online delivery create: no guest name or address in the audit row or the trail', async () => {
    const { store, online } = world();
    const placed = await online.checkout('shop', {
      ...(onlineBody() as object),
      orderType: 'delivery',
      deliveryAddress: '12 MG Road, Pune 411001',
    } as never);

    const audits = store.sideEffects.filter((e) => e.table === 'auditLog');
    expect(audits).toHaveLength(1);
    const details = audits[0].data.details as Record<string, unknown>;
    expect(details).not.toHaveProperty('customerName');
    expect(typeof details.customerId).toBe('string');

    const order = store.orders.find((o) => o.id === placed.order.id);
    const trail = JSON.stringify(order?.auditTrail);
    expect(trail).not.toMatch(/Asha|MG Road/);
    expect(trail).toContain('"hasDeliveryAddress":true');
  });
});

describe('guest checkout language and translated names (i18n PR 4)', () => {
  const translated = {
    ...MENU_ITEM,
    translations: { mr: { name: 'बर्गर', description: 'not on the line' } },
  };

  it('keeps the checkout language on the order and the names on the line, prices unchanged', async () => {
    const { online, qr, store } = world({ menuItems: [translated] });
    await online.checkout('shop', {
      ...(onlineBody() as object),
      locale: 'mr',
    } as never);
    await qr.placeCustomerOrder('shop', {
      ...(qrBody() as object),
      locale: 'hi',
    } as never);
    const [onlineRow, qrRow] = store.orders as any[];
    expect(onlineRow.customerInfo).toMatchObject({ locale: 'mr' });
    expect(qrRow.customerInfo).toMatchObject({ locale: 'hi' });
    for (const row of [onlineRow, qrRow]) {
      expect(row.items[0]).toMatchObject({
        name: 'Burger',
        basePrice: 100,
        totalPrice: 100,
        translations: { mr: { name: 'बर्गर' } },
      });
      expect(row.items[0].translations.mr).not.toHaveProperty('description');
    }
  });

  it('a retry in another language replays the same order (the language is not fingerprinted)', async () => {
    const { online, qr, store } = world();
    const first = await online.checkout('shop', {
      ...(onlineBody() as object),
      locale: 'en',
    } as never);
    const retry = await online.checkout('shop', {
      ...(onlineBody() as object),
      locale: 'mr',
    } as never);
    expect(retry.order.id).toBe(first.order.id);
    const q1 = await qr.placeCustomerOrder('shop', {
      ...(qrBody() as object),
      locale: 'hi',
    } as never);
    const q2 = await qr.placeCustomerOrder('shop', qrBody());
    expect(q2.order.id).toBe(q1.order.id);
    expect(store.orders).toHaveLength(2);
  });

  it('older clients send no language: nothing is stored', async () => {
    const { online, store } = world();
    await online.checkout('shop', onlineBody());
    expect((store.orders[0] as any).customerInfo).not.toHaveProperty('locale');
    expect((store.orders[0] as any).items[0]).not.toHaveProperty(
      'translations',
    );
  });
});

/**
 * Pricing v3 §3.1–3.2 (money path): a retry of an order placed before a
 * downgrade replays it; a new order after the downgrade is refused.
 */
describe('pricing v3 P4: replay before the plan gate', () => {
  const mockedAccess = jest.mocked(loadGuestFeatureState);
  afterEach(() => {
    mockedAccess.mockReset();
    mockedAccess.mockImplementation(() =>
      Promise.resolve(grantedGuestAccess()),
    );
  });

  it('online: the same key after the plan dropped returns the order; a new key is refused', async () => {
    const { online, store } = world();
    const first = await online.checkout('shop', onlineBody());
    mockedAccess.mockResolvedValue(freeGuestAccess());
    const retry = await online.checkout('shop', onlineBody());
    expect(retry.order.id).toBe(first.order.id);
    expect(retry).toMatchObject({ idempotentReplay: true });
    await expect(
      online.checkout('shop', {
        ...(onlineBody() as object),
        idempotencyKey: 'chk-new-1',
      } as never),
    ).rejects.toMatchObject({
      response: { code: 'ONLINE_ORDERING_UNAVAILABLE' },
    });
    expect(store.orders).toHaveLength(1);
  });

  it('QR: the same key after the plan dropped returns the order; a new key is refused', async () => {
    const { qr, store } = world();
    const first = await qr.placeCustomerOrder('shop', qrBody());
    mockedAccess.mockResolvedValue(freeGuestAccess());
    const retry = await qr.placeCustomerOrder('shop', qrBody());
    expect(retry.order.id).toBe(first.order.id);
    await expect(
      qr.placeCustomerOrder('shop', {
        ...(qrBody() as object),
        idempotencyKey: 'qr-new-01',
      } as never),
    ).rejects.toMatchObject({ response: { code: 'SELF_ORDER_DISABLED' } });
    expect(store.orders).toHaveLength(1);
  });
});
