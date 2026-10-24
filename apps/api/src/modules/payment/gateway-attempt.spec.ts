// Real Stripe/Razorpay POS controllers, settlement, PaymentService and the
// gateway-attempt service against the in-memory money db (BE-POS-06).
// payment.service imports RefundRestockService from the inventory barrel,
// which loads controllers/guards the stubbed src/lib/common lacks.
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => undefined,
  Session: () => () => undefined,
}));
jest.mock('./razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT-TEST',
  BusinessRoles: () => () => undefined,
}));

import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { StripeController } from './stripe/stripe.controller';
import { StripeWebhookController } from './stripe/stripe-webhook.controller';
import { StripeSettlementService } from './stripe/stripe-settlement.service';
import {
  RazorpayController,
  RazorpayWebhookController,
} from './razorpay/razorpay.controller';
import { RazorpaySettlementService } from './razorpay/razorpay-settlement.service';
import { GatewayAttemptService } from './gateway-attempt.service';
import { PaymentService } from './payment.service';
import { clearGatewayAttempts } from 'src/lib/payments';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

/**
 * BE-POS-06 (Q43): the pending gateway attempt per order, kept on the server
 * so every device shows the "don't charge again" guard, cleared on settlement
 * or definitive failure, and cleared by a MANAGER+ only with an audited reason.
 */

const ORDER_ID = 'o-1';
const INTENT = 'pi_1';
const session = { user: { id: 'staff-1' } } as never;

const intent = (overrides: Record<string, unknown> = {}) => ({
  id: INTENT,
  status: 'succeeded',
  amount: 50000,
  amountReceived: 50000,
  currency: 'INR',
  metadata: { orderId: ORDER_ID, businessId: 'r-1', source: 'pos' },
  paymentMethodType: 'card',
  latestChargeId: 'ch_1',
  ...overrides,
});

function setup(
  orderOverrides: Record<string, unknown> = {},
  seed: { gatewayAttempts?: any[] } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [
      {
        id: ORDER_ID,
        businessId: 'r-1',
        orderNumber: 'ORD-1',
        paymentStatus: 'pending',
        status: 'active',
        currency: 'INR',
        balanceDue: 500,
        invoiceNumber: null,
        pricing: { subtotal: 500, taxRate: 0, taxAmount: 0, total: 500 },
        ...orderOverrides,
      },
    ],
    gatewayAttempts: seed.gatewayAttempts ?? [],
  });
  db.client.businessUser = {
    findFirst: jest.fn().mockResolvedValue({ user: { name: 'Asha' } }),
  };
  const stripe = {
    verifyWebhookSignatureForBusiness: jest.fn().mockResolvedValue(true),
    retrievePaymentIntentForBusiness: jest.fn().mockResolvedValue(intent()),
    createPaymentIntentForBusiness: jest.fn().mockResolvedValue({
      intentId: INTENT,
      clientSecret: 'cs',
      status: 'requires_payment_method',
    }),
  };
  const razorpay = {
    verifyPaymentSignatureForBusiness: jest.fn().mockResolvedValue(true),
    createOrderForBusiness: jest
      .fn()
      .mockResolvedValue({ id: 'order_rzp1', amount: 50000, currency: 'INR' }),
    fetchOrderForBusiness: jest.fn().mockResolvedValue({
      id: 'order_rzp1',
      amount: 50000,
      currency: 'INR',
      notes: { orderId: ORDER_ID, source: 'pos' },
    }),
    fetchPaymentForBusiness: jest.fn().mockResolvedValue({
      id: 'pay_rzp1',
      order_id: 'order_rzp1',
      amount: 50000,
      currency: 'INR',
      status: 'captured',
      method: 'upi',
    }),
  };
  const stripeSettlement = new StripeSettlementService(
    db.client,
    stripe as never,
  );
  const razorpaySettlement = new RazorpaySettlementService(
    db.client,
    razorpay as never,
  );
  const attempts = new GatewayAttemptService(
    db.client,
    stripeSettlement,
    razorpaySettlement,
  );
  const stripePos = new StripeController(
    stripe as never,
    db.client,
    stripeSettlement,
    attempts,
  );
  const stripeWebhook = new StripeWebhookController(
    stripe as never,
    db.client,
    stripeSettlement,
    attempts,
  );
  const razorpayPos = new RazorpayController(
    razorpay as never,
    db.client,
    razorpaySettlement,
    attempts,
  );
  const payments = new PaymentService(
    db.client,
    {} as never,
    {
      recordTransaction: jest.fn(),
      hasOpenSession: jest.fn().mockResolvedValue(false),
      usesDrawers: jest.fn().mockResolvedValue(false),
    } as never,
  );
  const order = () => db.orders.find((o) => o.id === ORDER_ID)!;
  return {
    db,
    stripe,
    razorpay,
    attempts,
    stripePos,
    stripeWebhook,
    razorpayPos,
    payments,
    order,
  };
}

const armedSeed = (overrides: Record<string, unknown> = {}) => ({
  id: 'ga-1',
  businessId: 'r-1',
  orderId: ORDER_ID,
  gateway: 'stripe',
  reference: INTENT,
  amount: 500,
  state: 'armed',
  armedAt: new Date('2026-10-07T10:00:00Z'),
  startedAt: new Date('2026-10-07T09:59:00Z'),
  startedBy: 'staff-1',
  ...overrides,
});

const cash = (amount = 500) => ({
  orderId: ORDER_ID,
  amount,
  method: 'cash',
  idempotencyKey: `k-${Math.random()}`,
});

const res = () => {
  const r: any = {};
  r.json = jest.fn().mockReturnValue(r);
  return r;
};

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

describe('BE-POS-06: an attempt is created by our own create-intent / create-order', () => {
  it('Stripe create-intent records a created attempt with the server amount; it does not guard yet', async () => {
    const { db, stripePos, attempts } = setup();
    await stripePos.createPaymentIntent(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    expect(db.gatewayAttempts).toEqual([
      expect.objectContaining({
        businessId: 'r-1',
        orderId: ORDER_ID,
        gateway: 'stripe',
        reference: INTENT,
        amount: 500,
        state: 'created',
        startedBy: 'staff-1',
      }),
    ]);
    await expect(attempts.get('r-1', ORDER_ID)).resolves.toEqual({
      attempt: null,
    });
  });

  it('Razorpay create-order records its Razorpay order id', async () => {
    const { db, razorpayPos } = setup();
    await razorpayPos.createOrder(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    expect(db.gatewayAttempts[0]).toMatchObject({
      gateway: 'razorpay',
      reference: 'order_rzp1',
      state: 'created',
    });
  });

  it('a second charge is refused while an armed one guards the order (no new intent is created)', async () => {
    const { stripePos, stripe } = setup({}, { gatewayAttempts: [armedSeed()] });
    const err = await stripePos
      .createPaymentIntent('r-1', { orderId: ORDER_ID } as never, session)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'GATEWAY_ATTEMPT_PENDING',
    });
    expect(stripe.createPaymentIntentForBusiness).not.toHaveBeenCalled();
  });

  it('an unarmed attempt is replaced by a new charge (the first one never ran)', async () => {
    const { db, stripePos, stripe } = setup(
      {},
      {
        gatewayAttempts: [armedSeed({ state: 'created', reference: 'pi_old' })],
      },
    );
    stripe.createPaymentIntentForBusiness.mockResolvedValue({
      intentId: 'pi_new',
      clientSecret: 'cs',
    });
    await stripePos.createPaymentIntent(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    expect(db.gatewayAttempts).toHaveLength(1);
    expect(db.gatewayAttempts[0]).toMatchObject({
      reference: 'pi_new',
      state: 'created',
    });
  });
});

describe('BE-POS-06: confirm arms the guard; settlement or a definitive failure clears it', () => {
  it('confirm that settles leaves no guard and one payment', async () => {
    const { db, stripePos, order } = setup();
    await stripePos.createPaymentIntent(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    await stripePos.confirmPayment(
      'r-1',
      { intentId: INTENT, orderId: ORDER_ID } as never,
      session,
    );
    expect(db.gatewayAttempts).toHaveLength(0);
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
  });

  it('an unknown outcome (processing) keeps the armed guard for every device', async () => {
    const { db, stripe, stripePos, attempts } = setup();
    await stripePos.createPaymentIntent(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    stripe.retrievePaymentIntentForBusiness.mockResolvedValue(
      intent({ status: 'processing' }),
    );
    await expect(
      stripePos.confirmPayment(
        'r-1',
        { intentId: INTENT, orderId: ORDER_ID } as never,
        session,
      ),
    ).rejects.toThrow("We're still confirming");
    const { attempt } = await attempts.get('r-1', ORDER_ID);
    expect(attempt).toMatchObject({
      gateway: 'stripe',
      reference: INTENT,
      amount: 500,
      startedByName: 'Asha',
    });
    expect(attempt?.armedAt).toEqual(expect.any(String));
    expect(db.gatewayAttempts[0].state).toBe('armed');
  });

  it('a canceled intent is a definitive failure: confirm is a 400 and the guard is gone', async () => {
    const { db, stripe, stripePos } = setup();
    await stripePos.createPaymentIntent(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    stripe.retrievePaymentIntentForBusiness.mockResolvedValue(
      intent({ status: 'canceled' }),
    );
    await expect(
      stripePos.confirmPayment(
        'r-1',
        { intentId: INTENT, orderId: ORDER_ID } as never,
        session,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.gatewayAttempts).toHaveLength(0);
  });

  it('3-D Secure still pending (requires_action) is not definitive: the guard stays', async () => {
    const { db, stripe, stripePos } = setup();
    await stripePos.createPaymentIntent(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    stripe.retrievePaymentIntentForBusiness.mockResolvedValue(
      intent({ status: 'requires_action' }),
    );
    await expect(
      stripePos.confirmPayment(
        'r-1',
        { intentId: INTENT, orderId: ORDER_ID } as never,
        session,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.gatewayAttempts[0]).toMatchObject({ state: 'armed' });
  });

  it('a Stripe payment_intent.canceled webhook clears the guard (per-business endpoint)', async () => {
    const { db, stripeWebhook } = setup({}, { gatewayAttempts: [armedSeed()] });
    const body = {
      id: 'evt_c',
      type: 'payment_intent.canceled',
      data: { object: { id: INTENT } },
    };
    await stripeWebhook.handleBusinessWebhook(
      'r-1',
      'sig',
      { rawBody: JSON.stringify(body) } as never,
      res(),
    );
    expect(db.gatewayAttempts).toHaveLength(0);
  });

  it("another business's webhook can't clear this order's guard", async () => {
    const { db, stripeWebhook } = setup({}, { gatewayAttempts: [armedSeed()] });
    const body = {
      id: 'evt_x',
      type: 'payment_intent.canceled',
      data: { object: { id: INTENT } },
    };
    await stripeWebhook.handleBusinessWebhook(
      'r-2',
      'sig',
      { rawBody: JSON.stringify(body) } as never,
      res(),
    );
    expect(db.gatewayAttempts).toHaveLength(1);
  });

  it('Razorpay verify arms with the payment id; a failed payment clears it', async () => {
    const { db, razorpay, razorpayPos } = setup();
    await razorpayPos.createOrder(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    razorpay.fetchPaymentForBusiness.mockResolvedValue({
      id: 'pay_rzp1',
      order_id: 'order_rzp1',
      amount: 50000,
      status: 'failed',
    });
    await expect(
      razorpayPos.verifyPayment('r-1', {
        orderId: ORDER_ID,
        razorpay_order_id: 'order_rzp1',
        razorpay_payment_id: 'pay_rzp1',
        razorpay_signature: 'sig',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.gatewayAttempts).toHaveLength(0);
  });
});

describe('BE-POS-06: the guard is enforced on the server', () => {
  it('a manual payment is refused while an armed attempt guards the order', async () => {
    const { payments, db } = setup({}, { gatewayAttempts: [armedSeed()] });
    const err = await payments
      .createPayment('r-1', 'staff-1', cash() as never)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'GATEWAY_ATTEMPT_PENDING',
    });
    expect(db.payments).toHaveLength(0);
  });

  it('an unarmed attempt does not block a manual payment, and full payment clears it', async () => {
    const { payments, db } = setup(
      {},
      { gatewayAttempts: [armedSeed({ state: 'created' })] },
    );
    await payments.createPayment('r-1', 'staff-1', cash() as never);
    expect(db.payments).toHaveLength(1);
    expect(db.gatewayAttempts).toHaveLength(0);
  });

  it('a partial manual payment keeps an unarmed attempt', async () => {
    const { payments, db } = setup(
      {},
      { gatewayAttempts: [armedSeed({ state: 'created' })] },
    );
    await payments.createPayment('r-1', 'staff-1', cash(100) as never);
    expect(db.gatewayAttempts).toHaveLength(1);
  });

  it('a split payment is refused too', async () => {
    const { payments } = setup({}, { gatewayAttempts: [armedSeed()] });
    await expect(
      payments.createSplitPayment('r-1', 'staff-1', {
        orderId: ORDER_ID,
        idempotencyKey: 'split-1',
        payments: [
          { method: 'cash', amount: 250 },
          { method: 'card', amount: 250 },
        ],
      } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('settling a different gateway payment that fully pays the order clears any attempt', async () => {
    const { db, stripe, stripePos, order } = setup(
      {},
      { gatewayAttempts: [armedSeed({ reference: 'pi_other' })] },
    );
    // The webhook settles pi_1 in full; the guard for pi_other has nothing left to charge.
    stripe.retrievePaymentIntentForBusiness.mockResolvedValue(intent());
    await stripePos.confirmPayment(
      'r-1',
      { intentId: INTENT } as never,
      session,
    );
    expect(order().paymentStatus).toBe('paid');
    expect(db.gatewayAttempts).toHaveLength(0);
  });

  it('clearGatewayAttempts with refs only clears the matching charge', async () => {
    const { db } = setup({}, { gatewayAttempts: [armedSeed()] });
    await clearGatewayAttempts(db.client, 'r-1', ORDER_ID, ['pi_other']);
    expect(db.gatewayAttempts).toHaveLength(1);
    await clearGatewayAttempts(db.client, 'r-2', ORDER_ID);
    expect(db.gatewayAttempts).toHaveLength(1);
    await clearGatewayAttempts(db.client, 'r-1', ORDER_ID, [INTENT]);
    expect(db.gatewayAttempts).toHaveLength(0);
  });
});

describe('BE-POS-06: Check again', () => {
  it('settles a charge that has since succeeded and clears the guard', async () => {
    const { attempts, db, order } = setup(
      {},
      { gatewayAttempts: [armedSeed()] },
    );
    const out = await attempts.check('r-1', ORDER_ID, 'staff-1');
    expect(out).toMatchObject({
      state: 'settled',
      attempt: null,
      alreadyRecorded: false,
    });
    expect(order().paymentStatus).toBe('paid');
    expect(db.gatewayAttempts).toHaveLength(0);
  });

  it('a charge the webhook already recorded clears the guard without a second payment', async () => {
    const { attempts, db, stripePos } = setup();
    await stripePos.confirmPayment(
      'r-1',
      { intentId: INTENT } as never,
      session,
    );
    db.gatewayAttempts.push({ ...armedSeed() });
    const out = await attempts.check('r-1', ORDER_ID, 'staff-1');
    expect(out).toMatchObject({ state: 'settled', alreadyRecorded: true });
    expect(db.payments).toHaveLength(1);
    expect(db.gatewayAttempts).toHaveLength(0);
  });

  it('reports failed (and clears) only for a canceled intent', async () => {
    const { attempts, db, stripe } = setup(
      {},
      { gatewayAttempts: [armedSeed()] },
    );
    stripe.retrievePaymentIntentForBusiness.mockResolvedValue(
      intent({ status: 'canceled' }),
    );
    await expect(
      attempts.check('r-1', ORDER_ID, 'staff-1'),
    ).resolves.toMatchObject({
      state: 'failed',
    });
    expect(db.gatewayAttempts).toHaveLength(0);
  });

  it.each([
    'requires_payment_method',
    'requires_confirmation',
    'requires_action',
  ])(
    'an intent that can still be paid (%s) stays pending and keeps the guard',
    async (status) => {
      const { attempts, db, stripe } = setup(
        {},
        { gatewayAttempts: [armedSeed()] },
      );
      stripe.retrievePaymentIntentForBusiness.mockResolvedValue(
        intent({ status }),
      );
      const out = await attempts.check('r-1', ORDER_ID, 'staff-1');
      expect(out.state).toBe('pending');
      expect(out.message).toContain(status);
      expect(db.gatewayAttempts).toHaveLength(1);
    },
  );

  it('keeps the guard when the gateway is unreachable', async () => {
    const { attempts, db, stripe } = setup(
      {},
      { gatewayAttempts: [armedSeed()] },
    );
    stripe.retrievePaymentIntentForBusiness.mockRejectedValue(
      new Error('ETIMEDOUT'),
    );
    await expect(
      attempts.check('r-1', ORDER_ID, 'staff-1'),
    ).resolves.toMatchObject({
      state: 'pending',
      attempt: expect.objectContaining({ reference: INTENT }),
    });
    expect(db.gatewayAttempts).toHaveLength(1);
  });

  it('a Razorpay attempt without a payment id stays pending', async () => {
    const { attempts } = setup(
      {},
      {
        gatewayAttempts: [
          armedSeed({ gateway: 'razorpay', reference: 'order_rzp1' }),
        ],
      },
    );
    await expect(
      attempts.check('r-1', ORDER_ID, 'staff-1'),
    ).resolves.toMatchObject({
      state: 'pending',
    });
  });

  it('with nothing armed answers none; another tenant gets 404', async () => {
    const { attempts } = setup();
    await expect(
      attempts.check('r-1', ORDER_ID, 'staff-1'),
    ).resolves.toMatchObject({
      state: 'none',
    });
    await expect(
      attempts.check('r-2', ORDER_ID, 'staff-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('BE-POS-06: manual clear (MANAGER+, audited)', () => {
  it('removes the guard and audits the reason on the order and in the audit log', async () => {
    const { attempts, db, order, payments } = setup(
      {},
      { gatewayAttempts: [armedSeed()] },
    );
    await attempts.clear(
      'r-1',
      ORDER_ID,
      'mgr-1',
      '  Checked the Stripe dashboard: no charge  ',
    );
    expect(db.gatewayAttempts).toHaveLength(0);
    expect(order().auditTrail.at(-1)).toMatchObject({
      action: 'order.gateway_guard_cleared',
      performedBy: 'mgr-1',
      details: expect.objectContaining({
        gateway: 'stripe',
        amount: 500,
        reason: 'Checked the Stripe dashboard: no charge',
      }),
    });
    expect(db.auditLogs.at(-1)).toMatchObject({
      action: 'payment.gateway_attempt_cleared',
      userId: 'mgr-1',
      resourceId: ORDER_ID,
    });
    // Payment can be taken again.
    await payments.createPayment('r-1', 'staff-1', cash() as never);
    expect(order().paymentStatus).toBe('paid');
  });

  it('needs a reason, and is tenant-scoped', async () => {
    const { attempts, db } = setup({}, { gatewayAttempts: [armedSeed()] });
    await expect(
      attempts.clear('r-1', ORDER_ID, 'mgr-1', '   '),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      attempts.clear('r-2', ORDER_ID, 'mgr-1', 'x'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.gatewayAttempts).toHaveLength(1);
    expect(db.auditLogs).toHaveLength(0);
  });

  it('404 when there is no guard', async () => {
    const { attempts } = setup();
    await expect(
      attempts.clear('r-1', ORDER_ID, 'mgr-1', 'x'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('BE-POS-06: the client may arm early, only for our own charge', () => {
  it('arms the created attempt', async () => {
    const { attempts, stripePos } = setup();
    await stripePos.createPaymentIntent(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    const armed = await attempts.arm(
      'r-1',
      ORDER_ID,
      { gateway: 'stripe', reference: INTENT },
      { strict: true },
    );
    expect(armed).toMatchObject({
      reference: INTENT,
      armedAt: expect.any(String),
    });
  });

  it('refuses a reference our server did not create, and a missing attempt', async () => {
    const { attempts, stripePos } = setup();
    await expect(
      attempts.arm(
        'r-1',
        ORDER_ID,
        { gateway: 'stripe', reference: INTENT },
        { strict: true },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await stripePos.createPaymentIntent(
      'r-1',
      { orderId: ORDER_ID } as never,
      session,
    );
    await expect(
      attempts.arm(
        'r-1',
        ORDER_ID,
        { gateway: 'stripe', reference: 'pi_fake' },
        { strict: true },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('BE-POS-06 review: a failure for one attempt never clears another that may have taken money', () => {
  const rzpFailed = (paymentId: string) => ({
    event: 'payment.failed',
    payload: {
      payment: {
        entity: {
          id: paymentId,
          order_id: 'order_rzp1',
          amount: 50000,
          status: 'failed',
        },
      },
    },
  });

  it('Razorpay payment.failed for pay_1 keeps the guard armed with pay_2 on the same Razorpay order', async () => {
    const { db, attempts } = setup(
      {},
      {
        gatewayAttempts: [
          armedSeed({
            gateway: 'razorpay',
            reference: 'order_rzp1',
            gatewayPaymentId: 'pay_2',
          }),
        ],
      },
    );
    const webhook = new RazorpayWebhookController(
      {
        verifyWebhookSignatureForBusiness: jest.fn().mockResolvedValue(true),
      } as never,
      db.client,
      {} as never,
      attempts,
    );
    const send = (body: unknown) =>
      webhook.handleBusinessWebhook(
        'r-1',
        'sig',
        { rawBody: JSON.stringify(body) } as never,
        res(),
      );
    await send(rzpFailed('pay_1'));
    expect(db.gatewayAttempts).toHaveLength(1);
    await send(rzpFailed('pay_2'));
    expect(db.gatewayAttempts).toHaveLength(0);
  });

  it('Stripe payment_intent.payment_failed keeps the guard (the intent can be retried)', async () => {
    const { db, stripeWebhook } = setup({}, { gatewayAttempts: [armedSeed()] });
    const body = {
      id: 'evt_f',
      type: 'payment_intent.payment_failed',
      data: { object: { id: INTENT } },
    };
    await stripeWebhook.handleBusinessWebhook(
      'r-1',
      'sig',
      { rawBody: JSON.stringify(body) } as never,
      res(),
    );
    expect(db.gatewayAttempts).toHaveLength(1);
  });

  it.each(['requires_payment_method', 'requires_confirmation'])(
    'confirm on %s is a 400 that keeps the guard',
    async (status) => {
      const { db, stripe, stripePos } = setup();
      await stripePos.createPaymentIntent(
        'r-1',
        { orderId: ORDER_ID } as never,
        session,
      );
      stripe.retrievePaymentIntentForBusiness.mockResolvedValue(
        intent({ status }),
      );
      await expect(
        stripePos.confirmPayment(
          'r-1',
          { intentId: INTENT, orderId: ORDER_ID } as never,
          session,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(db.gatewayAttempts[0]).toMatchObject({ state: 'armed' });
    },
  );

  it('a confirm for intent A still settles while the row is armed for intent B (lenient arm never blocks captured money)', async () => {
    const { db, stripe, stripePos, order } = setup(
      {},
      { gatewayAttempts: [armedSeed({ reference: 'pi_B' })] },
    );
    stripe.retrievePaymentIntentForBusiness.mockResolvedValue(
      intent({ id: 'pi_A' }),
    );
    await stripePos.confirmPayment(
      'r-1',
      { intentId: 'pi_A', orderId: ORDER_ID } as never,
      session,
    );
    expect(db.payments).toHaveLength(1);
    expect(order().paymentStatus).toBe('paid');
  });

  it('start() for the same charge never disarms the guard', async () => {
    const { db, attempts } = setup({}, { gatewayAttempts: [armedSeed()] });
    await attempts.start('r-1', {
      orderId: ORDER_ID,
      gateway: 'stripe',
      reference: INTENT,
      amount: 500,
      currency: 'INR',
      startedBy: 'staff-2',
    });
    expect(db.gatewayAttempts[0]).toMatchObject({
      state: 'armed',
      startedBy: 'staff-1',
    });
  });
});
