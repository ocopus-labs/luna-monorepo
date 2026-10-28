import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// The same module mocks as online-order-characterization.spec.ts, so the
// real OnlineOrderService loads without its heavy dependencies.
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

import { ServiceUnavailableException } from '@nestjs/common';
import { OnlineOrderService } from './online-order.service';

/**
 * CH-1c: an online gateway payment is charged in its currency's own smallest
 * unit (Stripe here; Razorpay converts inside RazorpayService), and a
 * currency the gateway can't charge is refused before anything is started.
 */

const none = {} as never;

function gatewayWorld(order: Record<string, unknown>) {
  const writes: unknown[] = [];
  const tx = {
    $queryRawUnsafe: jest.fn().mockResolvedValue([{ id: 'o-1' }]),
    order: {
      findFirst: jest.fn().mockResolvedValue({
        timestamps: {},
        status: 'pending_approval',
        paymentStatus: 'pending',
        balanceDue: order.balanceDue,
      }),
      updateMany: jest.fn((args: unknown) => {
        writes.push(args);
        return Promise.resolve({ count: 1 });
      }),
    },
  };
  const prisma = {
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'r-1', status: 'active', currency: 'INR' }),
    },
    order: { findFirst: jest.fn().mockResolvedValue(order) },
    $transaction: (fn: (t: typeof tx) => unknown) => fn(tx),
  };
  const stripe = {
    createPaymentIntentForBusiness: jest
      .fn()
      .mockResolvedValue({ intentId: 'pi_1', clientSecret: 'cs_1' }),
  };
  const razorpay = {
    createOrderForBusiness: jest
      .fn()
      .mockResolvedValue({ id: 'order_rzp', amount: 1, currency: 'INR' }),
  };
  const credentials = {
    getCredential: jest
      .fn()
      .mockResolvedValue({ enabled: true, secretKey: 'sk' }),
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
  return { service, stripe, razorpay, credentials, writes };
}

const payable = (currency: string, balanceDue: number) => ({
  id: 'o-1',
  orderNumber: 'ORD-1',
  status: 'pending_approval',
  paymentStatus: 'pending',
  balanceDue,
  currency,
  pricing: { total: balanceDue },
});

describe('CH-1c: online gateway charges in the currency’s own minor unit', () => {
  it.each([
    ['INR', 250.5, 25050],
    ['JPY', 1200, 1200],
    ['KWD', 3.25, 3250],
  ])(
    'Stripe: a %s order of %s is charged %s minor units (the client sees major units)',
    async (currency, balanceDue, minor) => {
      const w = gatewayWorld(payable(currency, balanceDue));
      const result = await w.service.createOnlineStripeIntent('cafe', {
        orderId: 'o-1',
      });
      expect(w.stripe.createPaymentIntentForBusiness).toHaveBeenCalledWith(
        'r-1',
        expect.objectContaining({ amount: minor, currency }),
      );
      expect(result).toMatchObject({ amount: balanceDue, currency });
      expect(w.writes).toHaveLength(1);
    },
  );

  it.each([
    ['INR', 250.5],
    ['JPY', 1200],
    ['KWD', 3.25],
  ])(
    'Razorpay: a %s order hands RazorpayService the major-unit charge %s and its currency',
    async (currency, balanceDue) => {
      const w = gatewayWorld(payable(currency, balanceDue));
      await w.service.createOnlineRazorpayOrder('cafe', {
        orderId: 'o-1',
        amount: balanceDue,
        currency,
      });
      expect(w.razorpay.createOrderForBusiness).toHaveBeenCalledWith(
        'r-1',
        expect.objectContaining({ amount: balanceDue, currency }),
      );
    },
  );

  it.each([
    ['stripe', 'IQD'],
    ['stripe', 'LYD'],
    ['razorpay', 'LYD'],
    ['razorpay', 'CLF'],
  ])(
    '%s refuses a %s order up front: PAYMENTS_UNAVAILABLE, nothing started, no gateway call',
    async (gateway, currency) => {
      const w = gatewayWorld(payable(currency, 10));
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
      expect(w.writes).toHaveLength(0);
      expect(w.credentials.getCredential).not.toHaveBeenCalled();
      expect(w.stripe.createPaymentIntentForBusiness).not.toHaveBeenCalled();
      expect(w.razorpay.createOrderForBusiness).not.toHaveBeenCalled();
    },
  );
});
