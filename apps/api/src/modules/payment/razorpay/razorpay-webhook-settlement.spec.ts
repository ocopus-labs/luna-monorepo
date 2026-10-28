// Load the real webhook controller + settlement routine without heavy deps.
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => undefined,
  Session: () => () => undefined,
}));
jest.mock('../gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('./razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  BusinessRoles: () => () => undefined,
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
// The settlement services import TaxService through the tax barrel.
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
}));

import { Logger } from '@nestjs/common';
import { RazorpayWebhookController } from './razorpay.controller';
import { RazorpaySettlementService } from './razorpay-settlement.service';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../../test/helpers/fake-money-db';

/**
 * Item 3 (backend recovery): the Razorpay webhook settles `payment.captured`
 * / `order.paid` through the same routine as checkout verify, so a charged
 * customer whose verify call never landed is still marked paid — exactly once.
 */

const ORDER_ID = 'o-1';
const RZP_ORDER = 'order_rzp_1';
const RZP_PAYMENT = 'pay_rzp_1';
const KEY = `razorpay:${RZP_PAYMENT}`;

const capturedEvent = (event = 'payment.captured') => ({
  event,
  payload: {
    payment: {
      entity: {
        id: RZP_PAYMENT,
        order_id: RZP_ORDER,
        amount: 50000,
        currency: 'INR',
        status: 'captured',
        method: 'netbanking',
        notes: { orderId: ORDER_ID, source: 'online_order' },
      },
    },
  },
});

const makeRes = () => {
  const res: any = {};
  res.json = jest.fn().mockReturnValue(res);
  return res;
};
const req = (body: unknown) => ({ rawBody: JSON.stringify(body) }) as any;

function setup(
  rzpOrderNotes: Record<string, unknown> = {
    orderId: ORDER_ID,
    source: 'online_order',
  },
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [
      {
        id: ORDER_ID,
        businessId: 'r-1',
        orderNumber: 'ORD-1',
        paymentStatus: 'pending',
        status: 'pending',
        currency: 'INR',
        balanceDue: 500,
        pricing: { total: 500 },
      },
    ],
  });
  const razorpay = {
    verifyLegacyPlatformWebhookSignature: jest.fn().mockReturnValue(true),
    verifyWebhookSignatureForBusiness: jest.fn().mockResolvedValue(true),
    fetchOrderForBusiness: jest.fn().mockResolvedValue({
      id: RZP_ORDER,
      amount: 50000,
      currency: 'INR',
      notes: rzpOrderNotes,
    }),
    fetchPaymentForBusiness: jest.fn().mockResolvedValue({
      id: RZP_PAYMENT,
      order_id: RZP_ORDER,
      amount: 50000,
      currency: 'INR',
      status: 'captured',
      method: 'netbanking',
    }),
    capturePaymentForBusiness: jest.fn(),
  };
  const settlement = new RazorpaySettlementService(
    db.client,
    razorpay as never,
  );
  const controller = new RazorpayWebhookController(
    razorpay as never,
    db.client,
    settlement,
  );
  const order = () => db.orders.find((o) => o.id === ORDER_ID);
  const rows = () => db.payments.filter((p) => p.idempotencyKey === KEY);
  // What OnlineOrderService.verifyOnlineRazorpayPayment does after the
  // checkout signature check.
  const verify = () =>
    settlement.settle('r-1', {
      razorpayOrderId: RZP_ORDER,
      razorpayPaymentId: RZP_PAYMENT,
      expectedOrderId: ORDER_ID,
      source: 'verify',
    });
  return { db, razorpay, controller, settlement, order, rows, verify };
}

describe('Razorpay webhook settlement', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('settles an unrecorded captured payment (per-business endpoint)', async () => {
    const { db, controller, order, rows } = setup();
    const res = makeRes();

    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      res,
    );

    expect(res.json).toHaveBeenCalledWith({ received: true });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      amount: 500,
      status: 'completed',
      method: 'net_banking',
      settlementInfo: { settledVia: 'webhook', gatewayMethod: 'netbanking' },
    });
    expect(db.webhookEvents[0]).toMatchObject({
      provider: 'razorpay',
      eventId: `razorpay:r-1:payment.captured:${RZP_PAYMENT}`,
      businessId: 'r-1',
      status: 'processed',
    });
  });

  it('7b: the platform endpoint records the event but never settles (notes can name any order)', async () => {
    const { db, controller, order, rows, razorpay } = setup();
    const res = makeRes();

    await controller.handleWebhook('sig', req(capturedEvent()), res);

    expect(res.json).toHaveBeenCalledWith({ received: true });
    expect(order()).toMatchObject({
      paymentStatus: 'pending',
      balanceDue: 500,
    });
    expect(rows()).toHaveLength(0);
    expect(razorpay.fetchOrderForBusiness).not.toHaveBeenCalled();
    expect(db.webhookEvents[0]).toMatchObject({ status: 'processed' });
  });

  it("cross-tenant replay: another business's signed event for this payment can't shadow the real delivery", async () => {
    const { db, razorpay, controller, order, rows } = setup();
    // Tenant B signs (with its own secret) an event naming A's payment. B's
    // keys don't know the payment, so settling it is refused and recorded
    // as ignored, on B's key only.
    razorpay.fetchOrderForBusiness.mockImplementation((businessId: string) =>
      businessId === 'r-2'
        ? Promise.reject({
            statusCode: 400,
            error: { description: 'The id provided does not exist' },
          })
        : Promise.resolve({
            id: RZP_ORDER,
            amount: 50000,
            currency: 'INR',
            notes: { orderId: ORDER_ID, source: 'online_order' },
          }),
    );
    await controller.handleBusinessWebhook(
      'r-2',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );
    expect(db.webhookEvents).toEqual([
      expect.objectContaining({
        eventId: `razorpay:r-2:payment.captured:${RZP_PAYMENT}`,
        businessId: 'r-2',
        status: 'ignored',
      }),
    ]);

    // A's real delivery is not "already processed": it settles.
    const res = makeRes();
    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      res,
    );
    expect(res.json).toHaveBeenCalledWith({ received: true });
    expect(rows()).toHaveLength(1);
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(db.webhookEvents.find((e) => e.businessId === 'r-1')).toMatchObject({
      eventId: `razorpay:r-1:payment.captured:${RZP_PAYMENT}`,
      status: 'processed',
    });
  });

  it("a redelivery to the same business's endpoint is still deduplicated", async () => {
    const { controller, razorpay } = setup();
    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );
    const res = makeRes();
    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      res,
    );
    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'already_processed',
    });
    expect(razorpay.fetchOrderForBusiness).toHaveBeenCalledTimes(1);
  });

  it('a webhook after verify is a no-op', async () => {
    const { controller, order, rows, verify } = setup();
    await verify();

    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );

    expect(rows()).toHaveLength(1);
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
  });

  it('verify after the webhook is an idempotent replay', async () => {
    const { controller, order, rows, verify } = setup();
    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );

    const result = await verify();

    expect(result).toMatchObject({
      verified: true,
      orderId: ORDER_ID,
      alreadyRecorded: true,
    });
    expect(rows()).toHaveLength(1);
    expect(order().balanceDue).toBe(0);
  });

  it('payment.captured then order.paid for the same payment records it once', async () => {
    const { db, controller, rows } = setup();

    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent('payment.captured')),
      makeRes(),
    );
    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent('order.paid')),
      makeRes(),
    );

    expect(rows()).toHaveLength(1);
    expect(db.webhookEvents.map((e) => e.status)).toEqual([
      'processed',
      'processed',
    ]);
  });

  it('a redelivered event is skipped by the WebhookEvent dedupe', async () => {
    const { controller, razorpay } = setup();
    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );
    const res = makeRes();

    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      res,
    );

    expect(res.json).toHaveBeenCalledWith({
      received: true,
      status: 'already_processed',
    });
    expect(razorpay.fetchOrderForBusiness).toHaveBeenCalledTimes(1);
  });

  it('ignores (and ACKs) payments that are not from online checkout, e.g. POS/QR', async () => {
    const { db, controller, order } = setup({ orderId: ORDER_ID });
    const res = makeRes();

    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      res,
    );

    expect(res.json).toHaveBeenCalledWith({ received: true });
    expect(order().paymentStatus).toBe('pending');
    expect(db.payments).toHaveLength(0);
    expect(db.webhookEvents[0]).toMatchObject({
      status: 'ignored',
      errorMessage: 'Not an order payment',
    });
  });

  it('a transient failure is recorded and rethrown so Razorpay redelivers', async () => {
    const { db, controller, razorpay } = setup();
    razorpay.fetchOrderForBusiness.mockRejectedValueOnce(
      new Error('Razorpay 502'),
    );

    await expect(
      controller.handleBusinessWebhook(
        'r-1',
        'sig',
        req(capturedEvent()),
        makeRes(),
      ),
    ).rejects.toThrow('Razorpay 502');
    expect(db.webhookEvents[0]).toMatchObject({ status: 'failed' });
    expect(db.payments).toHaveLength(0);

    // The redelivery is not deduped away and settles the payment.
    await controller.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );
    expect(db.webhookEvents).toHaveLength(1);
    expect(db.webhookEvents[0]).toMatchObject({ status: 'processed' });
    expect(db.payments).toHaveLength(1);
  });
});

describe('Razorpay settlement: CH-1c currency minor units', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  /** A world whose order, Razorpay order and payment are in `currency`. */
  function inCurrency(currency: string, major: number, minor: number) {
    const w = setup();
    Object.assign(w.order(), {
      currency,
      balanceDue: major,
      pricing: { total: major },
    });
    const rzp = { amount: minor, currency };
    w.razorpay.fetchOrderForBusiness.mockResolvedValue({
      id: RZP_ORDER,
      ...rzp,
      notes: { orderId: ORDER_ID, source: 'online_order' },
    });
    w.razorpay.fetchPaymentForBusiness.mockResolvedValue({
      id: RZP_PAYMENT,
      order_id: RZP_ORDER,
      ...rzp,
      status: 'captured',
      method: 'card',
    });
    return w;
  }

  it.each([
    ['INR', 500, 50000],
    ['INR', 123.45, 12345],
    ['JPY', 1200, 1200],
    ['KWD', 3.25, 3250],
  ])(
    'a %s capture of the charged minor units settles the order exactly (%s ← %s)',
    async (currency, major, minor) => {
      const { verify, order, rows } = inCurrency(currency, major, minor);
      const result = await verify();
      expect(result).toMatchObject({ refundRequired: false, excessAmount: 0 });
      expect(rows()[0]).toMatchObject({ amount: major, currency });
      expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    },
  );

  it('captures an authorized KWD payment with its own minor units and currency', async () => {
    const w = inCurrency('KWD', 3.25, 3250);
    w.razorpay.fetchPaymentForBusiness.mockResolvedValueOnce({
      id: RZP_PAYMENT,
      order_id: RZP_ORDER,
      amount: 3250,
      currency: 'KWD',
      status: 'authorized',
      method: 'card',
    });
    w.razorpay.capturePaymentForBusiness.mockResolvedValue({
      id: RZP_PAYMENT,
      order_id: RZP_ORDER,
      amount: 3250,
      currency: 'KWD',
      status: 'captured',
      method: 'card',
    });
    await w.verify();
    expect(w.razorpay.capturePaymentForBusiness).toHaveBeenCalledWith(
      'r-1',
      RZP_PAYMENT,
      3250,
      'KWD',
    );
    expect(w.rows()[0]).toMatchObject({ amount: 3.25 });
    expect(w.order()).toMatchObject({ paymentStatus: 'paid' });
  });
});
