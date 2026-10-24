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

import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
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

/**
 * CX4 follow-up: a signed-in guest's online order joins their account
 * whether or not the business has "sign-in at checkout" (`authEnabled`) on.
 * CheckoutAuthGuard attaches a present session either way (spec beside it);
 * here the real checkout: the session's account is linked and stamped on the
 * order inside the order-creation transaction, an anonymous checkout is
 * untouched, and with sign-in off an account that can't be linked orders as
 * a guest instead of being refused.
 */

const none = {} as never;
const MENU_ITEM = {
  id: 'm-1',
  name: 'Burger',
  price: 100,
  isAvailable: true,
  categoryId: 'c-1',
};

function world(
  authEnabled: boolean,
  coupons: Record<string, jest.Mock> | undefined = undefined,
) {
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
                authEnabled,
                acceptsTakeaway: true,
                acceptedPaymentMethods: ['cash'],
                estimatedPrepTime: 25,
              },
            },
          },
        }),
      },
      catalogHead: {
        findFirst: jest.fn().mockResolvedValue({
          categories: { items: [MENU_ITEM] },
        }),
      },
      customer: {
        // The anonymous path's find-or-create by phone.
        findFirst: jest.fn().mockResolvedValue({ id: 'cust-phone' }),
        findUnique: jest.fn().mockResolvedValue({ id: 'cust-phone' }),
        create: jest.fn(),
        update: jest.fn(),
      },
    }),
  );
  const linker = { findOrLinkCustomer: jest.fn() };
  const usage = {
    checkOrderLimit: jest.fn().mockResolvedValue({ allowed: true }),
    incrementOrderUsage: jest.fn(),
  };
  const online = new OnlineOrderService(
    store.client,
    { emitOrderCreated: jest.fn() } as never,
    usage as never,
    none,
    { getSettings: jest.fn().mockResolvedValue({ enabled: false }) } as never,
    none,
    { getCredential: jest.fn().mockResolvedValue(null) } as never,
    none,
    none,
    linker as never,
    (coupons ?? none) as never,
    none,
    undefined,
    { emit: jest.fn() } as never,
  );
  return { store, linker, online };
}

let seq = 0;
const body = () =>
  ({
    items: [{ menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 100 }],
    orderType: 'takeaway',
    customerName: 'Asha',
    customerPhone: `+9198000000${String(++seq).padStart(2, '0')}`,
    paymentMethod: 'cash',
    idempotencyKey: `chk-opt-${seq}`,
  }) as never;

// A phone sign-in: a verified number (Better Auth's session user).
const session = {
  id: 'ec-1',
  name: 'Asha',
  email: null,
  phoneNumber: '+919800000099',
  phoneNumberVerified: true,
};

/** The `customerInfo` JSON written on the one order (phone sealed; ids readable). */
const placed = (store: { orders: Record<string, any>[] }) => {
  expect(store.orders).toHaveLength(1);
  return store.orders[0];
};

describe('online checkout — signed-in order joins the account (CX4)', () => {
  for (const authEnabled of [false, true]) {
    describe(`authEnabled ${authEnabled ? 'on' : 'off'}`, () => {
      it('with a session: links the account and stamps it on the order in the transaction', async () => {
        const { store, linker, online } = world(authEnabled);
        linker.findOrLinkCustomer.mockResolvedValue({ id: 'cust-linked' });
        let createdInTx = false;
        const create = store.client.order.create;
        store.client.order.create = jest.fn((args: unknown) => {
          createdInTx = store.client.$transaction.mock.calls.length > 0;
          return create(args);
        });

        await online.checkout('shop', body(), session, {
          optionalSession: !authEnabled,
          signInOptional: !authEnabled,
        });

        expect(linker.findOrLinkCustomer).toHaveBeenCalledWith(
          expect.objectContaining({
            businessId: 'r-1',
            endCustomer: session,
          }),
        );
        const order = placed(store);
        expect(order.customerId).toBe('cust-linked');
        expect(order.customerInfo.endCustomerId).toBe('ec-1');
        expect(createdInTx).toBe(true);
        expect(store.client.$transaction).toHaveBeenCalledTimes(1);
      });

      it('without a session: a guest order, the linker never runs', async () => {
        const { store, linker, online } = world(authEnabled);

        await online.checkout('shop', body(), undefined, {});

        expect(linker.findOrLinkCustomer).not.toHaveBeenCalled();
        const order = placed(store);
        expect(order.customerId).toBe('cust-phone');
        expect(order.customerInfo.endCustomerId).toBeNull();
      });
    });
  }

  it('sign-in off: an account that cannot be linked orders as a guest, never refused', async () => {
    const { store, linker, online } = world(false);
    linker.findOrLinkCustomer.mockRejectedValue(
      new ConflictException(
        'Customer record already linked to another end-customer',
      ),
    );

    const result = await online.checkout('shop', body(), session, {
      optionalSession: true,
      signInOptional: true,
    });

    expect(result).toBeTruthy();
    const order = placed(store);
    // The guest record isn't linked (it belongs to another account)…
    expect(order.customerId).toBe('cust-phone');
    expect(store.client.customer.update).not.toHaveBeenCalled();
    // …but the order is this account's (QA-6 P1-3): it placed it.
    expect(order.endCustomerId).toBe('ec-1');
    expect(order.customerInfo.endCustomerId).toBe('ec-1');
  });

  it('sign-in on: the same conflict still refuses the checkout', async () => {
    const { store, linker, online } = world(true);
    linker.findOrLinkCustomer.mockRejectedValue(
      new ConflictException(
        'Customer record already linked to another end-customer',
      ),
    );

    await expect(
      online.checkout('shop', body(), session, { optionalSession: false }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(store.orders).toHaveLength(0);
  });

  it('sign-in off: any other linker failure is not swallowed', async () => {
    const { store, linker, online } = world(false);
    linker.findOrLinkCustomer.mockRejectedValue(new Error('db down'));

    await expect(
      online.checkout('shop', body(), session, {
        optionalSession: true,
        signInOptional: true,
      }),
    ).rejects.toThrow('db down');
    expect(store.orders).toHaveLength(0);
  });

  describe('a retry whose session changed replays, never forks a second order (sign-in off)', () => {
    const fixed = () =>
      ({
        items: [
          { menuItemId: 'm-1', name: 'Burger', quantity: 1, basePrice: 100 },
        ],
        orderType: 'takeaway',
        customerName: 'Asha',
        customerPhone: '+919800000077',
        paymentMethod: 'cash',
        idempotencyKey: 'chk-retry-1',
      }) as never;

    it('signed in first, signed out on the retry: the same order comes back', async () => {
      const { store, linker, online } = world(false);
      linker.findOrLinkCustomer.mockResolvedValue({ id: 'cust-linked' });
      const first = (await online.checkout('shop', fixed(), session, {
        optionalSession: true,
        signInOptional: true,
      })) as { order?: { id: string } };
      const retry = (await online.checkout('shop', fixed(), undefined, {
        signInOptional: true,
      })) as { order?: { id: string } };
      expect(store.orders).toHaveLength(1);
      expect(JSON.stringify(retry)).toContain(store.orders[0].id);
      expect(JSON.stringify(first)).toContain(store.orders[0].id);
    });

    it('signed out first, signed in on the retry: the same order comes back', async () => {
      const { store, linker, online } = world(false);
      linker.findOrLinkCustomer.mockResolvedValue({ id: 'cust-linked' });
      await online.checkout('shop', fixed(), undefined, {
        signInOptional: true,
      });
      const retry = await online.checkout('shop', fixed(), session, {
        optionalSession: true,
        signInOptional: true,
      });
      expect(store.orders).toHaveLength(1);
      expect(JSON.stringify(retry)).toContain(store.orders[0].id);
    });

    it('sign-in on keeps the account in the fingerprint (another account = another request)', async () => {
      const { store, linker, online } = world(true);
      linker.findOrLinkCustomer.mockResolvedValue({ id: 'cust-linked' });
      await online.checkout('shop', fixed(), session, {});
      await expect(
        online.checkout('shop', fixed(), { ...session, id: 'ec-2' }, {}),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REUSED' }),
      });
      expect(store.orders).toHaveLength(1);
    });
  });
});

/**
 * QA-6 P1-3: every signed-in checkout is stored for its account
 * (`orders.end_customer_id`), whatever the sign-in and the phone. With
 * sign-in at checkout off, only a verified phone links the per-business
 * guest record and counts for customer-limited coupons (the CX4 rule); with
 * it on, the session is linked as before.
 */
describe('QA-6: signed-in orders join the account by id', () => {
  const accounts = {
    // A Google sign-in: no phone on the account.
    'Google, no phone': {
      id: 'ec-g',
      name: 'Gita',
      email: 'gita@example.com',
      emailVerified: true,
      phoneNumber: null,
      phoneNumberVerified: false,
    },
    // A Google account whose number is on it but never verified.
    'Google, unverified phone': {
      id: 'ec-gu',
      name: 'Gita',
      email: 'gita@example.com',
      emailVerified: true,
      phoneNumber: '+919800000055',
      phoneNumberVerified: false,
    },
    // A Google account that verified a phone (OTP) later.
    'Google, verified phone': {
      id: 'ec-gv',
      name: 'Gita',
      email: 'gita@example.com',
      emailVerified: true,
      phoneNumber: '+919800000056',
      phoneNumberVerified: true,
    },
    // A phone sign-in: verified by the OTP it signed in with.
    'phone sign-in': {
      id: 'ec-p',
      name: 'Pia',
      email: null,
      phoneNumber: '+919800000057',
      phoneNumberVerified: true,
    },
  } as const;
  const verified = (a: { phoneNumberVerified: boolean }) =>
    a.phoneNumberVerified;

  for (const authEnabled of [false, true]) {
    for (const [label, account] of Object.entries(accounts)) {
      const links = authEnabled || verified(account);
      it(`sign-in ${authEnabled ? 'on' : 'off'} · ${label}: order for the account; guest record ${links ? 'linked' : 'never linked'}`, async () => {
        const { store, linker, online } = world(authEnabled);
        linker.findOrLinkCustomer.mockResolvedValue({ id: 'cust-linked' });

        await online.checkout(
          'shop',
          body(),
          { ...account },
          {
            optionalSession: !authEnabled,
            signInOptional: !authEnabled,
          },
        );

        const order = placed(store);
        // Always the placing account: orders, hub, reviews, reorder, email.
        expect(order.endCustomerId).toBe(account.id);
        expect(order.customerInfo.endCustomerId).toBe(account.id);
        if (links) {
          expect(linker.findOrLinkCustomer).toHaveBeenCalledTimes(1);
          expect(order.customerId).toBe('cust-linked');
        } else {
          // CX4 kept: a typed phone never links (nor creates a linked) record.
          expect(linker.findOrLinkCustomer).not.toHaveBeenCalled();
          expect(order.customerId).toBe('cust-phone');
          expect(store.client.customer.update).not.toHaveBeenCalled();
          for (const [args] of store.client.customer.create.mock.calls) {
            expect(
              (args as { data: { endCustomerId?: unknown } }).data
                .endCustomerId ?? null,
            ).toBeNull();
          }
        }
      });

      it(`sign-in ${authEnabled ? 'on' : 'off'} · ${label}: coupon identity ${links ? 'is the account' : 'is a guest (verify phone)'}`, async () => {
        const coupons = {
          validateAndCompute: jest
            .fn()
            .mockRejectedValue(new UnprocessableEntityException('stop')),
          recordRedemption: jest.fn(),
        };
        const { store, linker, online } = world(authEnabled, coupons);
        linker.findOrLinkCustomer.mockResolvedValue({ id: 'cust-linked' });

        await expect(
          online.checkout(
            'shop',
            { ...(body() as object), couponCode: 'FIRST50' } as never,
            { ...account },
            { optionalSession: !authEnabled, signInOptional: !authEnabled },
          ),
        ).rejects.toBeInstanceOf(UnprocessableEntityException);

        const ctx = coupons.validateAndCompute.mock.calls[0][2] as {
          endCustomerId?: string;
          accountUnverified?: boolean;
        };
        if (links) {
          expect(ctx.endCustomerId).toBe(account.id);
          expect(ctx.accountUnverified).toBe(false);
        } else {
          // A throwaway Google account is no identity for first-order /
          // per-customer coupons: they ask for a verified phone instead.
          expect(ctx.endCustomerId).toBeUndefined();
          expect(ctx.accountUnverified).toBe(true);
        }
        expect(store.orders).toHaveLength(0);
      });
    }
  }

  it('a typed phone matching a walk-in with points never claims it (sign-in off, Google)', async () => {
    const { store, linker, online } = world(false);
    // The typed number is an existing walk-in's (unlinked, with loyalty).
    store.client.customer.findFirst.mockResolvedValue({
      id: 'cust-walkin',
      endCustomerId: null,
    });

    await online.checkout(
      'shop',
      body(),
      { ...accounts['Google, no phone'] },
      { optionalSession: true, signInOptional: true },
    );

    const order = placed(store);
    // The restaurant's record for that phone gets the order (as signed out)…
    expect(order.customerId).toBe('cust-walkin');
    // …but is never linked to the account, so its points and history never
    // show there; only this one order does, by account id.
    expect(linker.findOrLinkCustomer).not.toHaveBeenCalled();
    expect(store.client.customer.update).not.toHaveBeenCalled();
    expect(order.endCustomerId).toBe('ec-g');
  });
});

describe('QA-6: coupons on an account-attached order (money path)', () => {
  const google = {
    id: 'ec-g',
    name: 'Gita',
    email: 'gita@example.com',
    phoneNumber: null,
    phoneNumberVerified: false,
  };
  const OPEN_COUPON = {
    coupon: { id: 'cp-open', code: 'SAVE10', discountType: 'fixed' },
    discountAmount: 10,
    freeDelivery: false,
  };

  it('sign-in off, unverified account, open coupon: redeemed as a guest, order still the account’s', async () => {
    const coupons = {
      validateAndCompute: jest.fn().mockResolvedValue(OPEN_COUPON),
      recordRedemption: jest.fn().mockResolvedValue(undefined),
    };
    const { store, linker, online } = world(false, coupons);

    await online.checkout(
      'shop',
      { ...(body() as object), couponCode: 'SAVE10' } as never,
      { ...google },
      { optionalSession: true, signInOptional: true },
    );

    const order = placed(store);
    expect(order.endCustomerId).toBe('ec-g');
    expect(order.customerId).toBe('cust-phone');
    expect(linker.findOrLinkCustomer).not.toHaveBeenCalled();
    // In the order transaction, keyed on the typed phone's record only.
    expect(coupons.recordRedemption).toHaveBeenCalledTimes(1);
    const [, input] = coupons.recordRedemption.mock.calls[0] as [
      unknown,
      { endCustomerId: string | null; customerId: string; orderId: string },
    ];
    expect(input.endCustomerId).toBeNull();
    expect(input.customerId).toBe('cust-phone');
    expect(input.orderId).toBe(order.id);
  });

  it('sign-in off, verified account whose number is linked elsewhere: guest record and coupon as a guest, order the account’s', async () => {
    const coupons = {
      validateAndCompute: jest
        .fn()
        .mockRejectedValue(new UnprocessableEntityException('stop')),
      recordRedemption: jest.fn(),
    };
    const { store, linker, online } = world(false, coupons);
    linker.findOrLinkCustomer.mockRejectedValue(
      new ConflictException(
        'Customer record already linked to another end-customer',
      ),
    );

    await expect(
      online.checkout(
        'shop',
        { ...(body() as object), couponCode: 'FIRST50' } as never,
        session,
        { optionalSession: true, signInOptional: true },
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    const ctx = coupons.validateAndCompute.mock.calls[0][2] as {
      endCustomerId?: string;
    };
    expect(ctx.endCustomerId).toBeUndefined();

    // Without the coupon, the same order goes through for the account.
    coupons.validateAndCompute.mockReset();
    await online.checkout('shop', body(), session, {
      optionalSession: true,
      signInOptional: true,
    });
    const order = placed(store);
    expect(order.customerId).toBe('cust-phone');
    expect(order.endCustomerId).toBe('ec-1');
  });
});
