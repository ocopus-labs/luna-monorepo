// Real Dodo webhook controller on the money db; Dodo/subscription services
// stubbed (only the order-payment path is exercised here).
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => {},
  Session: () => () => {},
}));
jest.mock('./dodo.service', () => ({ DodoService: class DodoService {} }));
jest.mock('../subscription.service', () => ({
  SubscriptionService: class SubscriptionService {},
}));
jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/tax', () => ({
  assignInvoiceNumberInTx: jest.requireActual(
    'src/modules/tax/utils/invoice-number',
  ).assignInvoiceNumberInTx,
}));

import { Logger } from '@nestjs/common';
import { DodoWebhookController } from './dodo-webhook.controller';
import {
  createFakeMoneyDb,
  netHeld,
  type FakeMoneyDb,
} from '../../../../test/helpers/fake-money-db';

/**
 * Dodo order settlement (item 2): routed through the shared gateway settlement
 * — order lock, `dodo:<payment_id>` idempotency, min(amount, balanceDue) with
 * the excess flagged, method 'other' (raw method kept), self-reports
 * superseded, invoice number assigned inside the transaction.
 */

const makeRes = () => {
  const res: any = {};
  res.json = jest.fn().mockReturnValue(res);
  res.status = jest.fn().mockReturnValue(res);
  return res;
};

const orderPaid = (overrides: Record<string, unknown> = {}) => ({
  business_id: 'dodo-biz',
  type: 'payment.succeeded',
  timestamp: '2026-10-05T00:00:00Z',
  data: {
    payload_type: 'Payment',
    payment_id: 'pay_dodo_1',
    total_amount: 50000,
    currency: 'INR',
    payment_method: 'upi_collect',
    metadata: {
      payment_type: 'customer_order',
      order_id: 'o-1',
      order_number: 'ORD-1',
      business_id: 'r-1',
    },
    ...overrides,
  },
});

function setup(
  orderOverrides: Record<string, unknown> = {},
  payments: any[] = [],
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [
      {
        id: 'o-1',
        restaurantId: 'r-1',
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
    payments,
    restaurants: [
      {
        id: 'r-1',
        settings: {
          tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 1 },
        },
      },
    ],
  });
  let payload = orderPaid();
  const dodo = {
    verifyAndUnwrapWebhook: jest.fn(() => payload),
  };
  const controller = new DodoWebhookController(
    db.client,
    dodo as never,
    {} as never,
  );
  let n = 0;
  const deliver = async (p = orderPaid()) => {
    payload = p;
    const res = makeRes();
    await controller.handleWebhook(
      `wh-${++n}`,
      'sig',
      'ts',
      { rawBody: JSON.stringify(p) } as never,
      res,
    );
    return res;
  };
  const order = () => db.orders[0];
  const rows = () =>
    db.payments.filter((p) => p.idempotencyKey === 'dodo:pay_dodo_1');
  return { db, deliver, order, rows };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('Dodo order settlement', () => {
  it('settles under the order lock, method other with the raw method kept, invoice assigned', async () => {
    const { db, deliver, order, rows } = setup();

    await deliver();

    expect(db.lockLog).toEqual(['orders']);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      amount: 500,
      method: 'other',
      gateway: 'dodo',
      gatewayPaymentId: 'pay_dodo_1',
      status: 'completed',
      settlementInfo: expect.objectContaining({
        gatewayMethod: 'upi_collect',
        appliedAmount: 500,
      }),
    });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(order().invoiceNumber).toMatch(/^INV\//);
  });

  it('a partially paid order gets only its balance applied; the rest is flagged, not overpaid', async () => {
    const { db, deliver, order, rows } = setup({
      paymentStatus: 'partial',
      balanceDue: 150,
    });

    await deliver();

    expect(rows()[0].settlementInfo).toMatchObject({
      appliedAmount: 150,
      excessAmount: 350,
      refundRequired: true,
      reason: 'exceeds_balance_due',
    });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(netHeld(db, 'o-1')).toBe(500);
  });

  it('a second delivery of the same Dodo payment (new webhook id) is a no-op', async () => {
    const { deliver, rows, order } = setup();
    await deliver();
    await deliver();
    expect(rows()).toHaveLength(1);
    expect(order().balanceDue).toBe(0);
  });

  it('interleaving: a staff payment that commits while Dodo waits for the lock is not overpaid', async () => {
    const { db, deliver, order, rows } = setup();
    db.onLock('orders', () =>
      Object.assign(order(), { paymentStatus: 'paid', balanceDue: 0 }),
    );
    await deliver();
    expect(rows()[0].settlementInfo).toMatchObject({
      appliedAmount: 0,
      excessAmount: 500,
      reason: 'order_already_paid',
    });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
  });

  it('supersedes an open customer self-report', async () => {
    const { db, deliver } = setup({}, [
      {
        id: 'p-self',
        restaurantId: 'r-1',
        orderId: 'o-1',
        amount: 500,
        status: 'pending',
        idempotencyKey: 'self-report:o-1',
      },
    ]);
    await deliver();
    expect(db.payments.find((p) => p.id === 'p-self')).toMatchObject({
      status: 'cancelled',
    });
  });

  it('resolves the order inside the business named in the metadata (tenant-scoped)', async () => {
    const { deliver, rows, order } = setup({ restaurantId: 'r-other' });
    await deliver();
    expect(rows()).toHaveLength(0);
    expect(order()).toMatchObject({ paymentStatus: 'pending' });
  });

  it('a deleted order raises a persisted unapplied-capture alert instead of silently dropping it', async () => {
    const { db, deliver, rows } = setup({ deletedAt: new Date() });
    await deliver();
    expect(rows()).toHaveLength(0);
    expect(db.auditLogs).toEqual([
      expect.objectContaining({
        restaurantId: 'r-1',
        action: 'payment.capture_unapplied',
        resourceId: 'pay_dodo_1',
        details: expect.objectContaining({ gateway: 'dodo', amount: 500 }),
      }),
    ]);
  });
});

describe('Dodo settles the checkout amount from our metadata (review 3)', () => {
  const withMeta = (data: Record<string, unknown>) => {
    const p = orderPaid(data);
    p.data.metadata = {
      ...p.data.metadata,
      amount_minor: '50000',
      currency: 'INR',
    } as never;
    return p;
  };

  it('a tax-inclusive payload (Dodo adds tax on top) settles the checkout amount, not total_amount', async () => {
    const { deliver, rows, order } = setup();
    await deliver(withMeta({ total_amount: 59000, tax: 9000 }));
    expect(rows()[0]).toMatchObject({ amount: 500 });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(Logger.prototype.error).not.toHaveBeenCalled();
  });

  it('a mismatch between the checkout amount and total_amount − tax is logged, and the checkout amount wins', async () => {
    const { deliver, rows } = setup();
    await deliver(withMeta({ total_amount: 61000, tax: 9000 }));
    expect(rows()[0]).toMatchObject({ amount: 500 });
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('checkout asked for 500'),
    );
  });

  it('a partly paid order: the checkout charged its balance and that is what settles', async () => {
    const { deliver, rows, order } = setup({
      paymentStatus: 'partial',
      balanceDue: 200,
    });
    const p = orderPaid({ total_amount: 20000 });
    p.data.metadata = {
      ...p.data.metadata,
      amount_minor: '20000',
      currency: 'INR',
    } as never;
    await deliver(p);
    expect(rows()[0]).toMatchObject({ amount: 200 });
    expect(rows()[0].settlementInfo).toMatchObject({ appliedAmount: 200 });
    expect(rows()[0].settlementInfo.excessAmount).toBeUndefined();
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
  });
});

describe('Dodo underpayment (round 2, item 2)', () => {
  it('a discounted Dodo checkout settles what Dodo charged and leaves the order partial', async () => {
    const { deliver, rows, order } = setup();
    const p = orderPaid({ total_amount: 45000, tax: 0 });
    p.data.metadata = {
      ...p.data.metadata,
      amount_minor: '50000',
      currency: 'INR',
    } as never;

    await deliver(p);

    expect(rows()[0]).toMatchObject({ amount: 450 });
    expect(order()).toMatchObject({ paymentStatus: 'partial', balanceDue: 50 });
  });
});
