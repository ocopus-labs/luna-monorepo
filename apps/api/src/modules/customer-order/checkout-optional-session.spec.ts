// The plan's order quota (counted in the order transaction) has its own
// spec, src/lib/billing/order-quota.spec.ts; here it always has room.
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
jest.mock('src/modules/tax/utils/tax-calculator', () => ({
  calculateTaxForOrder: jest.fn(),
}));
jest.mock('src/modules/delivery/delivery-zone.service', () => ({
  DeliveryZoneService: class DeliveryZoneService {},
}));
jest.mock('src/modules/payment-credentials', () => ({
  PaymentCredentialsService: class PaymentCredentialsService {},
}));
jest.mock('src/modules/payment/gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/payment', () => ({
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
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  assertBusinessPubliclyUsable: jest.requireActual(
    'src/lib/common/utils/access-cache.util',
  ).assertBusinessPubliclyUsable,
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => 'PAY-TEST',
  normalizePhone: (p: string) => p,
  phoneKey: (p: string) => p,
}));

import { ConflictException } from '@nestjs/common';
import { OnlineOrderService } from './online-order.service';
import { createFakeOrderStore } from '../../../test/helpers/fake-order-store';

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

function world(authEnabled: boolean) {
  const { store } = createFakeOrderStore({
    restaurant: {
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
    menuItem: {
      findFirst: jest.fn().mockResolvedValue({
        categories: { items: [MENU_ITEM] },
      }),
    },
    customer: {
      // The anonymous path's find-or-create by phone.
      findFirst: jest.fn().mockResolvedValue({ id: 'cust-phone' }),
      findUnique: jest.fn().mockResolvedValue({ id: 'cust-phone' }),
      create: jest.fn(),
    },
  });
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
    none,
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

// The guard attaches an optional session only with a verified phone.
const session = {
  id: 'ec-1',
  name: 'Asha',
  email: null,
  phoneNumber: '+919800000099',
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
            restaurantId: 'r-1',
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
    expect(order.customerId).toBe('cust-phone');
    // Not this account's order: its history and tracker link stay empty.
    expect(order.customerInfo.endCustomerId).toBeNull();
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
