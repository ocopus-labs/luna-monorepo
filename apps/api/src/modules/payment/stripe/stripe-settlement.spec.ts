// Load the real Stripe webhook controller, POS controller and settlement
// routine against the in-memory money db.
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => undefined,
  Session: () => () => undefined,
}));
jest.mock('../razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('../gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
// The settlement services import TaxService through the tax barrel.
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/lib/common', () => ({
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  BusinessRoles: () => () => undefined,
}));

import { BadRequestException, ConflictException, Logger } from '@nestjs/common';
import { StripeWebhookController } from './stripe-webhook.controller';
import { StripeController } from './stripe.controller';
import { StripeSettlementService } from './stripe-settlement.service';
import { GatewayAttemptService } from '../gateway-attempt.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import {
  createFakeMoneyDb,
  netHeld,
  type FakeMoneyDb,
} from '../../../../test/helpers/fake-money-db';

/**
 * ORD-04 / CUS-05 / ORD-31: Stripe payments become paid server-side, from what
 * Stripe actually received, exactly once — via the webhook or POS confirm.
 */

const ORDER_ID = 'o-1';
const INTENT = 'pi_1';
const KEY = `stripe:${INTENT}`;

const intent = (overrides: Record<string, unknown> = {}) => ({
  id: INTENT,
  status: 'succeeded',
  amount: 50000,
  amountReceived: 50000,
  currency: 'INR',
  metadata: { orderId: ORDER_ID, businessId: 'r-1', source: 'online_order' },
  paymentMethodType: 'card',
  latestChargeId: 'ch_1',
  ...overrides,
});

const succeededEvent = (id = 'evt_1') => ({
  id,
  type: 'payment_intent.succeeded',
  data: { object: { id: INTENT } },
});

const makeRes = () => {
  const res: any = {};
  res.json = jest.fn().mockReturnValue(res);
  return res;
};
const req = (body: unknown) => ({ rawBody: JSON.stringify(body) }) as any;

function setup(
  orderOverrides: Record<string, unknown> = {},
  seed: { payments?: any[] } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [
      {
        id: ORDER_ID,
        businessId: 'r-1',
        orderNumber: 'ORD-1',
        paymentStatus: 'pending',
        status: 'pending_approval',
        currency: 'INR',
        balanceDue: 500,
        invoiceNumber: null,
        pricing: { total: 500 },
        ...orderOverrides,
      },
    ],
    payments: seed.payments ?? [],
    restaurants: [
      {
        id: 'r-1',
        settings: {
          tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 1 },
        },
      },
    ],
  });
  const gateway = {
    verifyWebhookSignatureForBusiness: jest.fn().mockResolvedValue(true),
    retrievePaymentIntentForBusiness: jest.fn().mockResolvedValue(intent()),
    createPaymentIntentForBusiness: jest.fn().mockResolvedValue({
      intentId: INTENT,
      clientSecret: 'cs',
      status: 'requires_payment_method',
    }),
  };
  const settlement = new StripeSettlementService(
    db.client,
    gateway as never,
    {
      generateInvoiceNumberInTx: (tx: never, id: string) =>
        assignInvoiceNumberInTx(tx, id),
    } as never,
  );
  const attempts = new GatewayAttemptService(
    db.client,
    settlement,
    {} as never,
  );
  const webhook = new StripeWebhookController(
    gateway as never,
    db.client,
    settlement,
    attempts,
  );
  const pos = new StripeController(
    gateway as never,
    db.client,
    settlement,
    attempts,
  );
  const order = () => db.orders.find((o) => o.id === ORDER_ID);
  const rows = () => db.payments.filter((p) => p.idempotencyKey === KEY);
  return { db, gateway, settlement, webhook, pos, order, rows };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('Stripe webhook settlement (ORD-04 / CUS-05)', () => {
  it('payment_intent.succeeded marks the order paid from amount_received, with invoice, under the lock', async () => {
    const { db, webhook, order, rows, gateway } = setup();

    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );

    // The raw-body signature check still gates the endpoint.
    expect(gateway.verifyWebhookSignatureForBusiness).toHaveBeenCalledWith(
      'r-1',
      JSON.stringify(succeededEvent()),
      'sig',
    );
    expect(gateway.retrievePaymentIntentForBusiness).toHaveBeenCalledWith(
      'r-1',
      INTENT,
    );
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      amount: 500,
      method: 'card',
      gateway: 'stripe',
      gatewayPaymentId: INTENT,
      gatewayTransactionId: 'ch_1',
      status: 'completed',
    });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(order().invoiceNumber).toMatch(/^INV\d{4}\//);
    expect(db.lockLog).toEqual(['orders']);
    expect(db.webhookEvents[0]).toMatchObject({
      eventId: 'stripe:r-1:evt_1',
      businessId: 'r-1',
      status: 'processed',
    });
  });

  it('a redelivered event (WebhookEvent dedupe) and a second event for the same intent settle once', async () => {
    const { webhook, rows, order } = setup();
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );
    const res = makeRes();
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      res,
    );
    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'already_processed',
    });
    // Different event id, same intent: idempotent on stripe:<intent>.
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent('evt_2')),
      makeRes(),
    );
    expect(rows()).toHaveLength(1);
    expect(order().balanceDue).toBe(0);
  });

  it('applies min(received, balanceDue) and flags the excess when the order was partly paid meanwhile', async () => {
    const { webhook, rows, order, db } = setup({
      paymentStatus: 'partial',
      balanceDue: 200,
    });

    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );

    expect(rows()[0]).toMatchObject({ amount: 500 });
    expect(rows()[0].settlementInfo).toMatchObject({
      appliedAmount: 200,
      excessAmount: 300,
      refundRequired: true,
      reason: 'exceeds_balance_due',
    });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(netHeld(db, ORDER_ID)).toBe(500);
  });

  it('interleaving: another payment settles the order while we wait for the lock → everything flagged, nothing applied', async () => {
    const { db, webhook, rows, order } = setup();
    db.onLock('orders', () =>
      Object.assign(order(), { paymentStatus: 'paid', balanceDue: 0 }),
    );

    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );

    expect(rows()[0].settlementInfo).toMatchObject({
      appliedAmount: 0,
      excessAmount: 500,
      reason: 'order_already_paid',
    });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
  });

  it('supersedes an open customer self-report when it settles the order', async () => {
    const { webhook, db } = setup(
      {},
      {
        payments: [
          {
            id: 'p-self',
            businessId: 'r-1',
            orderId: ORDER_ID,
            amount: 500,
            status: 'pending',
            idempotencyKey: `self-report:${ORDER_ID}`,
          },
        ],
      },
    );

    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );

    expect(db.payments.find((p) => p.id === 'p-self')).toMatchObject({
      status: 'cancelled',
    });
  });

  it('refuses an intent created for another business or without our metadata (ACKed as ignored)', async () => {
    const { webhook, gateway, rows, db } = setup();
    gateway.retrievePaymentIntentForBusiness.mockResolvedValue(
      intent({
        metadata: {
          orderId: ORDER_ID,
          businessId: 'r-2',
          source: 'online_order',
        },
      }),
    );

    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );

    expect(rows()).toHaveLength(0);
    expect(db.webhookEvents[0]).toMatchObject({ status: 'ignored' });
  });

  it('a Stripe API 4xx is ignored (ACK) with an error log; a network error is failed and rethrown for redelivery', async () => {
    const { webhook, gateway, db } = setup();
    gateway.retrievePaymentIntentForBusiness.mockRejectedValueOnce({
      statusCode: 404,
      message: 'No such payment_intent',
    });
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );
    expect(db.webhookEvents[0]).toMatchObject({ status: 'ignored' });
    expect(Logger.prototype.error).toHaveBeenCalled();

    gateway.retrievePaymentIntentForBusiness.mockRejectedValueOnce(
      new Error('ECONNRESET'),
    );
    await expect(
      webhook.handleBusinessWebhook(
        'r-1',
        'sig',
        req(succeededEvent('evt_9')),
        makeRes(),
      ),
    ).rejects.toThrow('ECONNRESET');
    expect(
      db.webhookEvents.find((e) => e.eventId === 'stripe:r-1:evt_9'),
    ).toMatchObject({
      status: 'failed',
    });
  });

  it("cross-tenant replay: another business's signed event can't shadow the real delivery", async () => {
    const { db, gateway, webhook, order, rows } = setup();
    // Tenant B signs an event carrying the same Stripe event id and A's
    // intent. B's account doesn't have the intent: ignored, on B's key.
    gateway.retrievePaymentIntentForBusiness.mockImplementation(
      (businessId: string) =>
        businessId === 'r-2'
          ? Promise.reject({
              statusCode: 404,
              message: 'No such payment_intent',
            })
          : Promise.resolve(intent()),
    );
    await webhook.handleBusinessWebhook(
      'r-2',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );
    expect(db.webhookEvents).toEqual([
      expect.objectContaining({
        eventId: 'stripe:r-2:evt_1',
        businessId: 'r-2',
        status: 'ignored',
      }),
    ]);

    const res = makeRes();
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      res,
    );
    expect(res.json).toHaveBeenCalledWith({ received: true });
    expect(rows()).toHaveLength(1);
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(db.webhookEvents.find((e) => e.businessId === 'r-1')).toMatchObject({
      eventId: 'stripe:r-1:evt_1',
      status: 'processed',
    });

    // And a redelivery to A's endpoint is deduplicated on A's key.
    const again = makeRes();
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      again,
    );
    expect(again.json).toHaveBeenCalledWith({
      received: true,
      status: 'already_processed',
    });
    expect(rows()).toHaveLength(1);
  });

  it('7c: captured money for a deleted order raises a persisted alert and a contact-the-restaurant error', async () => {
    const { webhook, db, rows } = setup({ deletedAt: new Date() });

    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );

    expect(rows()).toHaveLength(0);
    expect(db.auditLogs).toEqual([
      expect.objectContaining({
        businessId: 'r-1',
        action: 'payment.capture_unapplied',
        resourceId: INTENT,
        details: expect.objectContaining({
          amount: 500,
          reason: 'order_deleted',
        }),
      }),
    ]);
    expect(Logger.prototype.error).toHaveBeenCalled();
    // ACKed (4xx) so Stripe does not redeliver forever; the alert is the record.
    expect(db.webhookEvents[0]).toMatchObject({ status: 'ignored' });
  });
});

describe('POS Stripe (ORD-31)', () => {
  it('create-intent uses the server balance (major → minor units) on the business account, tenant-scoped', async () => {
    const { pos, gateway } = setup({ status: 'active' });

    const result = await pos.createPaymentIntent('r-1', {
      orderId: ORDER_ID,
    } as never);

    expect(gateway.createPaymentIntentForBusiness).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({
        amount: 50000,
        currency: 'INR',
        orderId: ORDER_ID,
        metadata: expect.objectContaining({ source: 'pos' }),
      }),
    );
    expect(result).toMatchObject({ amount: 500 });
  });

  it.each([
    ['INR', 123.45, 12345],
    ['JPY', 1200, 1200],
    ['KWD', 3.25, 3250],
    ['ISK', 5, 500],
  ])(
    "CH-1c: a %s create-intent sends Stripe's minor units and the confirm settles exactly (%s → %s)",
    async (currency, major, minor) => {
      const { pos, gateway, rows, order } = setup({
        status: 'active',
        currency,
        balanceDue: major,
        pricing: { total: major },
      });
      const created = await pos.createPaymentIntent('r-1', {
        orderId: ORDER_ID,
      } as never);
      expect(gateway.createPaymentIntentForBusiness).toHaveBeenCalledWith(
        'r-1',
        expect.objectContaining({ amount: minor, currency }),
      );
      expect(created).toMatchObject({ amount: major, currency });

      gateway.retrievePaymentIntentForBusiness.mockResolvedValue(
        intent({
          amount: minor,
          amountReceived: minor,
          currency,
          metadata: { orderId: ORDER_ID, businessId: 'r-1', source: 'pos' },
        }),
      );
      await pos.confirmPayment(
        'r-1',
        { intentId: INTENT, orderId: ORDER_ID } as never,
        { user: { id: 'staff-1' } } as never,
      );
      expect(rows()[0]).toMatchObject({ amount: major, currency });
      expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    },
  );

  it('CH-1c: create-intent refuses a currency Stripe cannot charge, before any attempt starts', async () => {
    const { pos, gateway, db } = setup({ status: 'active', currency: 'IQD' });
    const canStart = jest.spyOn(
      GatewayAttemptService.prototype,
      'assertCanStart',
    );
    await expect(
      pos.createPaymentIntent('r-1', { orderId: ORDER_ID } as never),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PAYMENTS_UNAVAILABLE' }),
    });
    expect(canStart).not.toHaveBeenCalled();
    expect(gateway.createPaymentIntentForBusiness).not.toHaveBeenCalled();
    expect(db.payments).toHaveLength(0);
  });

  it("create-intent refuses more than the balance and another tenant's order", async () => {
    const { pos } = setup({ status: 'active' });
    await expect(
      pos.createPaymentIntent('r-1', {
        orderId: ORDER_ID,
        amount: 900,
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      pos.createPaymentIntent('r-2', { orderId: ORDER_ID } as never),
    ).rejects.toThrow('Order not found');
  });

  it('confirm settles the intent server-side, once; the webhook afterwards is a no-op', async () => {
    const { pos, webhook, gateway, rows, order } = setup({ status: 'active' });
    gateway.retrievePaymentIntentForBusiness.mockResolvedValue(
      intent({
        metadata: { orderId: ORDER_ID, businessId: 'r-1', source: 'pos' },
      }),
    );

    const result = await pos.confirmPayment(
      'r-1',
      { intentId: INTENT, orderId: ORDER_ID } as never,
      { user: { id: 'staff-1' } } as never,
    );
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(succeededEvent()),
      makeRes(),
    );

    expect(result).toMatchObject({ recorded: true, paymentStatus: 'paid' });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ processedBy: 'staff-1' });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
  });

  it('confirm for a different order than the intent was created for is refused', async () => {
    const { pos, rows } = setup({ status: 'active' });
    await expect(
      pos.confirmPayment(
        'r-1',
        { intentId: INTENT, orderId: 'o-other' } as never,
        { user: { id: 'staff-1' } } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(rows()).toHaveLength(0);
  });

  it('confirm of an intent already applied to another order is a 409', async () => {
    const { settlement } = setup(
      {},
      {
        payments: [
          {
            id: 'p-old',
            businessId: 'r-1',
            orderId: 'o-elsewhere',
            amount: 500,
            status: 'completed',
            idempotencyKey: KEY,
          },
        ],
      },
    );
    await expect(
      settlement.settle('r-1', {
        paymentIntentId: INTENT,
        expectedOrderId: ORDER_ID,
        source: 'confirm',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
