// Real Razorpay webhook + POS controllers and settlement on the money db.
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
import {
  RazorpayController,
  RazorpayWebhookController,
} from './razorpay.controller';
import { RazorpaySettlementService } from './razorpay-settlement.service';
import { GatewayAttemptService } from '../gateway-attempt.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../../test/helpers/fake-money-db';

/**
 * Money-path reviewer follow-ups on the Razorpay work:
 *  7a  SDK 4xx rejections (plain objects) are ACKed as ignored + logged, not
 *      retried for days; 429 and network errors still fail for redelivery.
 *  7c  captured money on a deleted order raises a persisted alert.
 *  8   the webhook path assigns the invoice number inside the transaction.
 *  ORD-12 POS create-order is tenant-scoped, uses the server balance and the
 *      business's keys; POS verify settles server-side.
 */

const ORDER_ID = 'o-1';
const RZP_ORDER = 'order_rzp_1';
const RZP_PAYMENT = 'pay_rzp_1';

const capturedEvent = () => ({
  event: 'payment.captured',
  payload: {
    payment: {
      entity: {
        id: RZP_PAYMENT,
        order_id: RZP_ORDER,
        amount: 50000,
        currency: 'INR',
        status: 'captured',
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
  orderOverrides: Record<string, unknown> = {},
  source = 'online_order',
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
        pricing: { total: 500 },
        ...orderOverrides,
      },
    ],
    restaurants: [
      {
        id: 'r-1',
        settings: {
          tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 1 },
        },
      },
    ],
  });
  const razorpay = {
    verifyLegacyPlatformWebhookSignature: jest.fn().mockReturnValue(true),
    verifyWebhookSignatureForBusiness: jest.fn().mockResolvedValue(true),
    verifyPaymentSignatureForBusiness: jest.fn().mockResolvedValue(true),
    createOrderForBusiness: jest
      .fn()
      .mockResolvedValue({ id: RZP_ORDER, amount: 50000, currency: 'INR' }),
    fetchOrderForBusiness: jest.fn().mockResolvedValue({
      id: RZP_ORDER,
      amount: 50000,
      currency: 'INR',
      notes: { orderId: ORDER_ID, source },
    }),
    fetchPaymentForBusiness: jest.fn().mockResolvedValue({
      id: RZP_PAYMENT,
      order_id: RZP_ORDER,
      amount: 50000,
      currency: 'INR',
      status: 'captured',
      method: 'card',
    }),
    capturePaymentForBusiness: jest.fn(),
  };
  const settlement = new RazorpaySettlementService(
    db.client,
    razorpay as never,
    {
      generateInvoiceNumberInTx: (tx: never, id: string) =>
        assignInvoiceNumberInTx(tx, id),
    } as never,
  );
  const attempts = new GatewayAttemptService(
    db.client,
    {} as never,
    settlement,
  );
  const webhook = new RazorpayWebhookController(
    razorpay as never,
    db.client,
    settlement,
    attempts,
  );
  const pos = new RazorpayController(
    razorpay as never,
    db.client,
    settlement,
    attempts,
  );
  const order = () => db.orders.find((o) => o.id === ORDER_ID);
  return { db, razorpay, webhook, pos, order };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('7a: Razorpay SDK rejections in webhook processing', () => {
  it('a plain-object 4xx is ACKed as ignored and logged at error, not rethrown', async () => {
    const { db, webhook, razorpay } = setup();
    razorpay.fetchOrderForBusiness.mockRejectedValue({
      statusCode: 400,
      error: {
        code: 'BAD_REQUEST_ERROR',
        description: 'The id provided does not exist',
      },
    });
    const res = makeRes();

    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      res,
    );

    expect(res.json).toHaveBeenCalledWith({ received: true });
    expect(db.webhookEvents[0]).toMatchObject({
      status: 'ignored',
      errorMessage: expect.stringContaining('The id provided does not exist'),
    });
    expect(Logger.prototype.error).toHaveBeenCalled();
    expect(db.payments).toHaveLength(0);
  });

  it('a 429 is still transient: recorded failed and rethrown so Razorpay redelivers', async () => {
    const { db, webhook, razorpay } = setup();
    razorpay.fetchOrderForBusiness.mockRejectedValue({
      statusCode: 429,
      error: { description: 'Too many requests' },
    });

    await expect(
      webhook.handleBusinessWebhook(
        'r-1',
        'sig',
        req(capturedEvent()),
        makeRes(),
      ),
    ).rejects.toMatchObject({ statusCode: 429 });
    expect(db.webhookEvents[0]).toMatchObject({ status: 'failed' });
  });
});

describe('7c: captured money that cannot reach an order', () => {
  it('order deleted: persisted alert + error log + PAYMENT_NOT_APPLIED; nothing recorded on the order', async () => {
    const { db, webhook } = setup({ deletedAt: new Date() });

    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );

    expect(db.auditLogs).toEqual([
      expect.objectContaining({
        businessId: 'r-1',
        userId: null,
        action: 'payment.capture_unapplied',
        resourceId: RZP_PAYMENT,
        details: expect.objectContaining({
          gateway: 'razorpay',
          amount: 500,
          reason: 'order_deleted',
        }),
      }),
    ]);
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('UNAPPLIED CAPTURE'),
    );
    expect(db.webhookEvents[0]).toMatchObject({ status: 'ignored' });
    expect(db.payments).toHaveLength(0);
  });

  it('the alert is written once per payment id across retries', async () => {
    const { db, pos } = setup({ deletedAt: new Date() });
    const verify = () =>
      pos.verifyPayment('r-1', {
        orderId: ORDER_ID,
        razorpay_order_id: RZP_ORDER,
        razorpay_payment_id: RZP_PAYMENT,
        razorpay_signature: 'sig',
      } as never);
    const err = await verify().catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({ code: 'PAYMENT_NOT_APPLIED' });
    await verify().catch(() => undefined);
    expect(db.auditLogs).toHaveLength(1);
  });
});

describe('8: invoice number on webhook settlement', () => {
  it('assigns the invoice number inside the settlement transaction when the order becomes paid', async () => {
    const { db, webhook, order } = setup();
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );
    expect(order()).toMatchObject({ paymentStatus: 'paid' });
    expect(order().invoiceNumber).toMatch(/^INV\d{4}\/000001$/);
    expect(db.invoiceCounters[0].lastNumber).toBe(1);
  });

  it('a partial settlement assigns no invoice number', async () => {
    const { webhook, order, razorpay } = setup();
    razorpay.fetchPaymentForBusiness.mockResolvedValue({
      id: RZP_PAYMENT,
      order_id: RZP_ORDER,
      amount: 20000,
      currency: 'INR',
      status: 'captured',
    });
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );
    expect(order()).toMatchObject({
      paymentStatus: 'partial',
      balanceDue: 300,
    });
    expect(order().invoiceNumber).toBeNull();
  });
});

describe('ORD-12: POS Razorpay', () => {
  it('create-order is tenant-scoped (another business gets 404)', async () => {
    const { pos, razorpay } = setup();
    await expect(
      pos.createOrder('r-2', { orderId: ORDER_ID } as never),
    ).rejects.toThrow('Order not found');
    expect(razorpay.createOrderForBusiness).not.toHaveBeenCalled();
  });

  it('create-order charges the server balance on the business account, never more', async () => {
    const { pos, razorpay } = setup({ balanceDue: 320.5 });
    await pos.createOrder('r-1', { orderId: ORDER_ID } as never);
    expect(razorpay.createOrderForBusiness).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({
        amount: 320.5,
        currency: 'INR',
        notes: expect.objectContaining({ source: 'pos', orderId: ORDER_ID }),
      }),
    );
    await expect(
      pos.createOrder('r-1', { orderId: ORDER_ID, amount: 999 } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['JPY', 1200],
    ['KWD', 3.25],
  ])(
    'CH-1c: create-order hands RazorpayService a %s balance in major units with its currency',
    async (currency, balanceDue) => {
      const { pos, razorpay } = setup({ currency, balanceDue });
      await pos.createOrder('r-1', { orderId: ORDER_ID } as never);
      expect(razorpay.createOrderForBusiness).toHaveBeenCalledWith(
        'r-1',
        expect.objectContaining({ amount: balanceDue, currency }),
      );
    },
  );

  it('CH-1c: create-order refuses a currency Razorpay cannot charge before any attempt starts', async () => {
    const { pos, razorpay, db } = setup({ currency: 'LYD' });
    const canStart = jest.spyOn(
      GatewayAttemptService.prototype,
      'assertCanStart',
    );
    await expect(
      pos.createOrder('r-1', { orderId: ORDER_ID } as never),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PAYMENTS_UNAVAILABLE' }),
    });
    expect(canStart).not.toHaveBeenCalled();
    expect(razorpay.createOrderForBusiness).not.toHaveBeenCalled();
    expect(db.payments).toHaveLength(0);
  });

  it('verify settles the POS payment server-side; the webhook for it is then a no-op', async () => {
    const { db, pos, webhook, order } = setup({}, 'pos');

    const result = await pos.verifyPayment('r-1', {
      orderId: ORDER_ID,
      razorpay_order_id: RZP_ORDER,
      razorpay_payment_id: RZP_PAYMENT,
      razorpay_signature: 'sig',
    } as never);
    await webhook.handleBusinessWebhook(
      'r-1',
      'sig',
      req(capturedEvent()),
      makeRes(),
    );

    expect(result).toMatchObject({ recorded: true, paymentStatus: 'paid' });
    expect(db.payments).toHaveLength(1);
    expect(db.payments[0]).toMatchObject({
      method: 'card',
      customerInfo: { source: 'pos' },
    });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
  });

  it('verify with a bad signature records nothing', async () => {
    const { db, pos, razorpay } = setup();
    razorpay.verifyPaymentSignatureForBusiness.mockResolvedValue(false);
    await expect(
      pos.verifyPayment('r-1', {
        orderId: ORDER_ID,
        razorpay_order_id: RZP_ORDER,
        razorpay_payment_id: RZP_PAYMENT,
        razorpay_signature: 'bad',
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.payments).toHaveLength(0);
  });
});
