// OnlineOrderService pulls in heavy module barrels (gateways, payment,
// customer-auth, coupon, lib/common) that transitively load controllers and
// the ESM-only better-auth dep. Stub them so the real service loads in
// isolation — verifyOnlineRazorpayPayment only touches prisma + razorpay.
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
  buildEncryptedCustomerPii: jest.fn(),
  customerPhoneIndex: jest.fn(),
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  assertBusinessPubliclyUsable: jest.requireActual(
    'src/lib/common/utils/access-cache.util',
  ).assertBusinessPubliclyUsable,
  generateOrderNumber: () => 'ORD-TEST',
  generatePaymentNumber: () => 'PAY-TEST',
  normalizePhone: (p: string) => p,
  phoneKey: (p: string) => p,
}));

import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { OnlineOrderService } from './online-order.service';
import { RazorpaySettlementService } from 'src/modules/payment/razorpay/razorpay-settlement.service';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

/**
 * Money-path tests for verify-razorpay-payment (C2 + review items B2, B3b,
 * B5, H2, H2b), asserting on resulting db state: a genuine Razorpay signature
 * only settles the order the Razorpay order was created for; captured money is
 * always recorded exactly once; anything not applicable to the order is
 * flagged for refund rather than dropped.
 */

const ORDER_ID = 'o-1';
const RZP_ORDER = 'order_rzp_1';
const RZP_PAYMENT = 'pay_rzp_1';
const KEY = `razorpay:${RZP_PAYMENT}`;

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: ORDER_ID,
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'pending',
  status: 'pending',
  currency: 'INR',
  balanceDue: 250.5,
  pricing: { subtotal: 230, taxRate: 0.09, taxAmount: 20.5, total: 250.5 },
  ...overrides,
});

const dto = (overrides: Record<string, string> = {}) => ({
  orderId: ORDER_ID,
  razorpay_order_id: RZP_ORDER,
  razorpay_payment_id: RZP_PAYMENT,
  razorpay_signature: 'sig',
  ...overrides,
});

const rzpPayment = (overrides: Record<string, unknown> = {}) => ({
  id: RZP_PAYMENT,
  order_id: RZP_ORDER,
  amount: 25050,
  currency: 'INR',
  status: 'captured',
  method: 'upi',
  ...overrides,
});

function setup(seed: { orders?: any[]; payments?: any[] } = {}) {
  const db = createFakeMoneyDb({
    orders: seed.orders ?? [seedOrder()],
    payments: seed.payments ?? [],
  });
  db.client.business = {
    findUnique: jest.fn().mockResolvedValue({ id: 'r-1', status: 'active' }),
  };
  const razorpay = {
    verifyPaymentSignatureForBusiness: jest.fn().mockResolvedValue(true),
    fetchOrderForBusiness: jest.fn().mockResolvedValue({
      id: RZP_ORDER,
      amount: 25050,
      currency: 'INR',
      notes: { orderId: ORDER_ID, source: 'online_order' },
    }),
    fetchPaymentForBusiness: jest.fn().mockResolvedValue(rzpPayment()),
    capturePaymentForBusiness: jest
      .fn()
      .mockResolvedValue(rzpPayment({ status: 'captured' })),
  };
  const none = {} as never;
  // The real settlement routine (shared with the Razorpay webhook).
  const settlement = new RazorpaySettlementService(
    db.client,
    razorpay as never,
  );
  // Business still has its own Razorpay keys (so a failed signature check
  // is a bad signature, not "credentials removed mid-checkout").
  const credentials = {
    getCredential: jest
      .fn()
      .mockResolvedValue({ enabled: true, secretKey: 'rzp_secret' }),
  };
  const service = new OnlineOrderService(
    db.client,
    none,
    none,
    none,
    none,
    none,
    credentials as never,
    none,
    razorpay as never,
    none,
    none,
    settlement,
  );
  return { db, razorpay, service, credentials };
}

const theOrder = (db: FakeMoneyDb, id = ORDER_ID) =>
  db.orders.find((o) => o.id === id);
const rzpRows = (db: FakeMoneyDb) =>
  db.payments.filter((p) => p.idempotencyKey === KEY);

describe('OnlineOrderService.verifyOnlineRazorpayPayment', () => {
  let errorLog: jest.SpyInstance;
  beforeEach(() => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => errorLog.mockRestore());

  it('records the captured payment and settles the order under the row lock', async () => {
    const { db, service } = setup();

    const result = await service.verifyOnlineRazorpayPayment('slug', dto());

    expect(result).toMatchObject({
      verified: true,
      orderId: ORDER_ID,
      alreadyRecorded: false,
      appliedAmount: 250.5,
      paymentStatus: 'paid',
      refundRequired: false,
    });
    expect(theOrder(db)).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
    });
    expect(rzpRows(db)).toHaveLength(1);
    expect(rzpRows(db)[0]).toMatchObject({
      businessId: 'r-1',
      orderId: ORDER_ID,
      amount: 250.5,
      currency: 'INR',
      status: 'completed',
      method: 'upi',
      gateway: 'razorpay',
      gatewayOrderId: RZP_ORDER,
      gatewayPaymentId: RZP_PAYMENT,
      settlementInfo: { appliedAmount: 250.5 },
    });
    expect(db.locks).toBe(1);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('supersedes an open customer self-report when it settles the order', async () => {
    const { db, service } = setup({
      payments: [
        {
          id: 'p-self',
          businessId: 'r-1',
          orderId: ORDER_ID,
          amount: 250.5,
          status: 'pending',
          idempotencyKey: `self-report:${ORDER_ID}`,
        },
      ],
    });

    await service.verifyOnlineRazorpayPayment('slug', dto());

    const report = db.payments.find((p) => p.id === 'p-self');
    expect(report.status).toBe('cancelled');
    expect(report.idempotencyKey).not.toBe(`self-report:${ORDER_ID}`);
  });

  it('rejects an invalid signature without writing anything', async () => {
    const { db, razorpay, service } = setup();
    razorpay.verifyPaymentSignatureForBusiness.mockResolvedValue(false);

    await expect(
      service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.payments).toHaveLength(0);
    expect(theOrder(db).paymentStatus).toBe('pending');
  });

  it('rejects a Razorpay order that was created for a different order', async () => {
    const { db, razorpay, service } = setup();
    // A genuine, cheap payment made against some other order of ours.
    razorpay.fetchOrderForBusiness.mockResolvedValue({
      id: RZP_ORDER,
      amount: 100,
      currency: 'INR',
      notes: { orderId: 'o-cheap' },
    });

    await expect(
      service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toThrow('Payment does not belong to this order');
    expect(db.payments).toHaveLength(0);
    expect(theOrder(db).paymentStatus).toBe('pending');
  });

  it('rejects a payment that does not belong to the Razorpay order', async () => {
    const { db, razorpay, service } = setup();
    razorpay.fetchPaymentForBusiness.mockResolvedValue(
      rzpPayment({ order_id: 'order_other' }),
    );

    await expect(
      service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toThrow('Payment does not belong to this order');
    expect(db.payments).toHaveLength(0);
  });

  it('H2: captures an authorized payment before settling', async () => {
    const { db, razorpay, service } = setup();
    razorpay.fetchPaymentForBusiness.mockResolvedValue(
      rzpPayment({ status: 'authorized' }),
    );

    await service.verifyOnlineRazorpayPayment('slug', dto());

    expect(razorpay.capturePaymentForBusiness).toHaveBeenCalledWith(
      'r-1',
      RZP_PAYMENT,
      25050,
      'INR',
    );
    expect(theOrder(db).paymentStatus).toBe('paid');
  });

  it('H2: does not settle when capture does not end in `captured`', async () => {
    const { db, razorpay, service } = setup();
    razorpay.fetchPaymentForBusiness.mockResolvedValue(
      rzpPayment({ status: 'authorized' }),
    );
    razorpay.capturePaymentForBusiness.mockResolvedValue(
      rzpPayment({ status: 'authorized' }),
    );

    await expect(
      service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(db.payments).toHaveLength(0);
  });

  it('H2/should-fix 4: does not capture an authorized payment the order can no longer take', async () => {
    const { db, razorpay, service } = setup({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
    });
    razorpay.fetchPaymentForBusiness.mockResolvedValue(
      rzpPayment({ status: 'authorized' }),
    );

    await expect(
      service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toThrow(/already paid, so your payment was not taken/);
    expect(razorpay.capturePaymentForBusiness).not.toHaveBeenCalled();
    expect(db.payments).toHaveLength(0);
  });

  it('should-fix 4: same for a cancelled order and a currency mismatch', async () => {
    const cancelled = setup({ orders: [seedOrder({ status: 'cancelled' })] });
    cancelled.razorpay.fetchPaymentForBusiness.mockResolvedValue(
      rzpPayment({ status: 'authorized' }),
    );
    await expect(
      cancelled.service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toThrow(/cancelled/);
    expect(cancelled.razorpay.capturePaymentForBusiness).not.toHaveBeenCalled();

    const fx = setup();
    fx.razorpay.fetchPaymentForBusiness.mockResolvedValue(
      rzpPayment({ status: 'authorized', currency: 'USD' }),
    );
    await expect(
      fx.service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toThrow(/different currency/);
    expect(fx.razorpay.capturePaymentForBusiness).not.toHaveBeenCalled();
    expect(fx.db.payments).toHaveLength(0);
  });

  it('should-fix 5: capture throwing (double-tap already captured) re-fetches and settles', async () => {
    const { db, razorpay, service } = setup();
    razorpay.fetchPaymentForBusiness
      .mockResolvedValueOnce(rzpPayment({ status: 'authorized' }))
      .mockResolvedValueOnce(rzpPayment({ status: 'captured' }));
    razorpay.capturePaymentForBusiness.mockRejectedValue(
      new Error('This payment has already been captured'),
    );

    const result = await service.verifyOnlineRazorpayPayment('slug', dto());

    expect(result).toMatchObject({ paymentStatus: 'paid' });
    expect(theOrder(db)).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
    });
    expect(rzpRows(db)).toHaveLength(1);
  });

  it('should-fix 5: capture throwing and still not captured is a retryable 503, not a 500', async () => {
    const { db, razorpay, service } = setup();
    razorpay.fetchPaymentForBusiness.mockResolvedValue(
      rzpPayment({ status: 'authorized' }),
    );
    razorpay.capturePaymentForBusiness.mockRejectedValue(new Error('boom'));

    await expect(
      service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(db.payments).toHaveLength(0);
  });

  it('item 2: normalises Razorpay method names and keeps the raw one', async () => {
    const cases: Array<[string, string]> = [
      ['netbanking', 'net_banking'],
      ['card', 'card'],
      ['emi', 'other'],
      ['cardless_emi', 'other'],
      ['paylater', 'other'],
    ];
    for (const [raw, expected] of cases) {
      const { db, razorpay, service } = setup();
      razorpay.fetchPaymentForBusiness.mockResolvedValue(
        rzpPayment({ method: raw }),
      );
      await service.verifyOnlineRazorpayPayment('slug', dto());
      expect(rzpRows(db)[0]).toMatchObject({
        method: expected,
        settlementInfo: { gatewayMethod: raw },
      });
    }
  });

  it('rejects failed payments with a retryable message and writes nothing', async () => {
    const { db, razorpay, service } = setup();
    razorpay.fetchPaymentForBusiness.mockResolvedValue(
      rzpPayment({ status: 'failed' }),
    );

    await expect(
      service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toThrow(/payment failed and no money was taken/);
    expect(db.payments).toHaveLength(0);
    expect(theOrder(db).paymentStatus).toBe('pending');
  });

  it('is idempotent: replaying the same payment id records it once', async () => {
    const { db, razorpay, service } = setup();

    const first = await service.verifyOnlineRazorpayPayment('slug', dto());
    const second = await service.verifyOnlineRazorpayPayment('slug', dto());

    expect(second).toMatchObject({
      verified: true,
      orderId: ORDER_ID,
      paymentId: first.paymentId,
      alreadyRecorded: true,
    });
    expect(rzpRows(db)).toHaveLength(1);
    expect(theOrder(db)).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
    });
    // The replay is answered before any further gateway calls.
    expect(razorpay.fetchOrderForBusiness).toHaveBeenCalledTimes(1);
  });

  it('rejects the same payment id being applied to a different order', async () => {
    const { db, service } = setup({
      orders: [seedOrder(), seedOrder({ id: 'o-2', orderNumber: 'ORD-2' })],
    });
    await service.verifyOnlineRazorpayPayment('slug', dto());

    await expect(
      service.verifyOnlineRazorpayPayment('slug', dto({ orderId: 'o-2' })),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(rzpRows(db)).toHaveLength(1);
    expect(theOrder(db, 'o-2').paymentStatus).toBe('pending');
  });

  it('H2b: a concurrent double-tap that commits first is answered as a replay', async () => {
    const { db, service } = setup();
    // While we wait for the order lock, the other tap records the payment.
    db.onLock('orders', () => {
      db.payments.push({
        id: 'p-winner',
        businessId: 'r-1',
        orderId: ORDER_ID,
        amount: 250.5,
        status: 'completed',
        idempotencyKey: KEY,
        refunds: [],
        deletedAt: null,
      });
      Object.assign(theOrder(db), { paymentStatus: 'paid', balanceDue: 0 });
    });

    const result = await service.verifyOnlineRazorpayPayment('slug', dto());

    expect(result).toMatchObject({
      paymentId: 'p-winner',
      alreadyRecorded: true,
    });
    expect(rzpRows(db)).toHaveLength(1);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('resolves a unique-constraint race (P2002) as an idempotent replay', async () => {
    const { db, service } = setup();
    const realCreate = db.client.payment.create;
    db.client.payment.create = (args: any) => {
      // The other request's insert lands first, then ours collides.
      db.payments.push({
        id: 'p-winner',
        businessId: 'r-1',
        orderId: ORDER_ID,
        amount: 250.5,
        status: 'completed',
        idempotencyKey: KEY,
        refunds: [],
        deletedAt: null,
      });
      return realCreate(args);
    };

    // Note: the pushed winner row is rolled back with our transaction in the
    // fake, so re-insert it as committed for the post-catch lookup.
    const origTx = db.client.$transaction;
    db.client.$transaction = async (cb: any) => {
      try {
        return await origTx(cb);
      } catch (e) {
        db.payments.push({
          id: 'p-winner',
          businessId: 'r-1',
          orderId: ORDER_ID,
          idempotencyKey: KEY,
          status: 'completed',
        });
        throw e;
      }
    };

    const result = await service.verifyOnlineRazorpayPayment('slug', dto());
    expect(result).toMatchObject({
      paymentId: 'p-winner',
      alreadyRecorded: true,
    });
  });

  describe('B5: captured money is never dropped', () => {
    it('order already paid (e.g. cash): records the payment, applies nothing, flags the full amount for refund', async () => {
      const { db, service } = setup({
        orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      });

      const result = await service.verifyOnlineRazorpayPayment('slug', dto());

      expect(result).toMatchObject({ appliedAmount: 0, refundRequired: true });
      expect(theOrder(db)).toMatchObject({
        paymentStatus: 'paid',
        balanceDue: 0,
      });
      expect(rzpRows(db)[0]).toMatchObject({
        amount: 250.5,
        status: 'completed',
        settlementInfo: {
          appliedAmount: 0,
          excessAmount: 250.5,
          refundRequired: true,
          reason: 'order_already_paid',
        },
      });
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('REFUND REQUIRED'),
      );
    });

    it('order partly paid since checkout: applies the balance, flags the excess', async () => {
      const { db, service } = setup({
        orders: [seedOrder({ paymentStatus: 'partial', balanceDue: 50.5 })],
      });

      const result = await service.verifyOnlineRazorpayPayment('slug', dto());

      expect(result).toMatchObject({
        appliedAmount: 50.5,
        paymentStatus: 'paid',
        refundRequired: true,
      });
      expect(theOrder(db)).toMatchObject({
        paymentStatus: 'paid',
        balanceDue: 0,
      });
      expect(rzpRows(db)[0].settlementInfo).toMatchObject({
        appliedAmount: 50.5,
        excessAmount: 200,
        reason: 'exceeds_balance_due',
      });
    });

    it('order total grew since checkout: applies what was paid, leaves the rest due', async () => {
      const { db, service } = setup({
        orders: [seedOrder({ balanceDue: 300.5, pricing: { total: 300.5 } })],
      });

      const result = await service.verifyOnlineRazorpayPayment('slug', dto());

      expect(result).toMatchObject({
        appliedAmount: 250.5,
        paymentStatus: 'partial',
        refundRequired: false,
      });
      expect(theOrder(db)).toMatchObject({
        paymentStatus: 'partial',
        balanceDue: 50,
      });
    });

    it('stale read: another payment settles the order while we wait for the lock', async () => {
      const { db, service } = setup();
      db.onLock('orders', () =>
        Object.assign(theOrder(db), { paymentStatus: 'paid', balanceDue: 0 }),
      );

      const result = await service.verifyOnlineRazorpayPayment('slug', dto());

      expect(result).toMatchObject({ appliedAmount: 0, refundRequired: true });
      expect(theOrder(db).balanceDue).toBe(0); // never negative
      expect(rzpRows(db)).toHaveLength(1);
    });

    it('currency mismatch: records the payment, applies nothing, flags for refund', async () => {
      const { db, razorpay, service } = setup();
      razorpay.fetchPaymentForBusiness.mockResolvedValue(
        rzpPayment({ currency: 'USD' }),
      );

      const result = await service.verifyOnlineRazorpayPayment('slug', dto());

      expect(result).toMatchObject({ appliedAmount: 0, refundRequired: true });
      expect(theOrder(db).paymentStatus).toBe('pending');
      expect(rzpRows(db)[0]).toMatchObject({
        currency: 'USD',
        settlementInfo: { reason: 'currency_mismatch' },
      });
    });
  });

  it('404s an order that does not belong to the business', async () => {
    const { db, service } = setup({
      orders: [seedOrder({ businessId: 'r-other' })],
    });

    await expect(
      service.verifyOnlineRazorpayPayment('slug', dto()),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.payments).toHaveLength(0);
  });
});
