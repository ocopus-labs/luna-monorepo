// Load the real PaymentService + CashDrawerService against the in-memory
// money db. Heavy barrels are stubbed; invoice numbering is the real pure
// allocator (src/modules/tax/utils/invoice-number) on the fake db.
// payment.service imports RefundRestockService from the inventory barrel,
// which loads controllers/guards the stubbed src/lib/common lacks.
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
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
jest.mock('./razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT-TEST',
  AuditLogService: class AuditLogService {},
}));

import {
  BadRequestException,
  ConflictException,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PaymentService } from './payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import {
  createFakeMoneyDb,
  netHeld,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

/** A fresh client idempotency key per refund request. */
let rkSeq = 0;
const rk = () => `refund-key-${++rkSeq}`;

/**
 * ORD-05 gateway refunds (pending row → gateway call → finalise, crash/resume
 * safe), ORD-17 payment delete, ORD-18 split payments (cash drawer, invoice),
 * ORD-21 drawer writes inside the payment transaction, ORD-24 invoice number
 * inside the transaction. All asserted on resulting state.
 */

const RESTAURANT = {
  id: 'r-1',
  settings: {
    tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 1 },
  },
};

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'paid',
  status: 'active',
  balanceDue: 0,
  invoiceNumber: null,
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
  ...overrides,
});

const rzpPayment = (overrides: Record<string, unknown> = {}) => ({
  id: 'p-rzp',
  businessId: 'r-1',
  orderId: 'o-1',
  orderNumber: 'ORD-1',
  paymentNumber: 'PAY-RZP',
  amount: 100,
  status: 'completed',
  method: 'upi',
  gateway: 'razorpay',
  gatewayType: 'razorpay',
  gatewayPaymentId: 'pay_rzp_1',
  ...overrides,
});

const OPEN_DRAWER = {
  id: 'd-1',
  businessId: 'r-1',
  status: 'open',
  cashIn: [],
  cashOut: [],
};

function setup(
  seed: Parameters<typeof createFakeMoneyDb>[0] = {},
  gateways: { razorpay?: any; stripe?: any } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [seedOrder()],
    restaurants: [RESTAURANT],
    cashDrawerSessions: [OPEN_DRAWER],
    ...seed,
  });
  const razorpay = gateways.razorpay ?? {
    findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
    createRefundForBusiness: jest
      .fn()
      .mockResolvedValue({ id: 'rfnd_1', status: 'processed' }),
  };
  const stripe = gateways.stripe ?? {
    refundForBusiness: jest.fn().mockResolvedValue({
      refundId: 're_1',
      status: 'succeeded',
      amount: 4000,
    }),
  };
  const cashDrawer = new CashDrawerService(db.client);
  const service = new PaymentService(
    db.client,
    {
      generateInvoiceNumberInTx: (tx: never, id: string) =>
        assignInvoiceNumberInTx(tx, id),
    } as never,
    cashDrawer,
    razorpay,
    stripe,
  );
  const order = () => db.orders.find((o) => o.id === 'o-1');
  const pay = (id: string) => db.payments.find((p) => p.id === id);
  return { db, service, razorpay, stripe, order, pay };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('processRefund through the gateway (ORD-05)', () => {
  it('Razorpay: reserves a pending row, calls the gateway with a deterministic key, then finalises', async () => {
    const { db, service, razorpay, order, pay } = setup({
      payments: [rzpPayment()],
    });
    // Assert the pending row is committed BEFORE the gateway is called.
    razorpay.createRefundForBusiness.mockImplementation(async () => {
      expect(db.refunds).toHaveLength(1);
      expect(db.refunds[0]).toMatchObject({
        status: 'pending',
        gateway: 'razorpay',
        idempotencyKey: 'refund:p-rzp:1',
      });
      expect(pay('p-rzp').refunds).toHaveLength(0);
      return { id: 'rfnd_1', status: 'processed' };
    });

    const result = await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 40,
      reason: 'cold food',
      idempotencyKey: rk(),
      refundMethod: 'upi',
    });

    expect(razorpay.findRefundByKeyForBusiness).toHaveBeenCalledWith(
      'r-1',
      'pay_rzp_1',
      'refund:p-rzp:1',
    );
    expect(razorpay.createRefundForBusiness).toHaveBeenCalledWith(
      'r-1',
      'pay_rzp_1',
      { amount: 40, currency: 'INR' },
      expect.objectContaining({ refund_key: 'refund:p-rzp:1' }),
    );
    expect(result).toMatchObject({ gatewayRefundId: 'rfnd_1' });
    expect(db.refunds[0]).toMatchObject({
      status: 'completed',
      gatewayRefundId: 'rfnd_1',
    });
    // pending → completed went through the client, so updatedAt moved (the
    // loyalty refund-reversal cron's cursor).
    expect(db.refunds[0].updatedAt.getTime()).toBeGreaterThan(
      db.refunds[0].createdAt.getTime(),
    );
    expect(pay('p-rzp')).toMatchObject({ status: 'partially_refunded' });
    expect(pay('p-rzp').refunds[0]).toMatchObject({
      amount: 40,
      gateway: 'razorpay',
      gatewayRefundId: 'rfnd_1',
    });
    // Product rule: a refund never re-opens the balance.
    expect(order()).toMatchObject({
      paymentStatus: 'partially_refunded',
      balanceDue: 0,
    });
    expect(netHeld(db, 'o-1')).toBe(60);
    // Gateway refunds never touch the cash drawer.
    expect(db.cashDrawerSessions[0].cashOut).toHaveLength(0);
  });

  it('Stripe: refunds the intent in minor units with the idempotency key', async () => {
    const { db, service, stripe, order } = setup({
      payments: [
        rzpPayment({
          id: 'p-st',
          method: 'card',
          gateway: 'stripe',
          gatewayType: 'stripe',
          gatewayPaymentId: 'pi_1',
        }),
      ],
    });

    await service.processRefund('r-1', 'p-st', 'mgr-1', {
      amount: 100,
      idempotencyKey: rk(),
      refundMethod: 'card',
    });

    expect(stripe.refundForBusiness).toHaveBeenCalledWith('r-1', {
      paymentIntentId: 'pi_1',
      amount: 10000,
      idempotencyKey: 'refund:p-st:1',
      metadata: expect.objectContaining({ refund_key: 'refund:p-st:1' }),
    });
    expect(db.refunds[0]).toMatchObject({
      status: 'completed',
      gatewayRefundId: 're_1',
    });
    expect(order()).toMatchObject({ paymentStatus: 'refunded', balanceDue: 0 });
  });

  it.each([
    ['INR', 100, 40.5, 4050],
    ['JPY', 1200, 500, 500],
    ['KWD', 3.25, 1.25, 1250],
  ])(
    'CH-1c: Stripe refunds a %s payment in its own minor unit',
    async (currency, paid, refundAmount, minor) => {
      const { db, service, stripe } = setup({
        orders: [
          seedOrder({ currency, pricing: { subtotal: paid, total: paid } }),
        ],
        payments: [
          rzpPayment({
            id: 'p-st',
            amount: paid,
            currency,
            method: 'card',
            gateway: 'stripe',
            gatewayType: 'stripe',
            gatewayPaymentId: 'pi_1',
          }),
        ],
      });

      await service.processRefund('r-1', 'p-st', 'mgr-1', {
        amount: refundAmount,
        idempotencyKey: rk(),
        refundMethod: 'card',
      });

      expect(stripe.refundForBusiness).toHaveBeenCalledWith(
        'r-1',
        expect.objectContaining({ paymentIntentId: 'pi_1', amount: minor }),
      );
      expect(db.refunds[0]).toMatchObject({
        status: 'completed',
        amount: refundAmount,
      });
    },
  );

  it.each(['INR', 'JPY', 'KWD'])(
    'CH-1c: Razorpay is handed the %s refund in major units with the payment currency',
    async (currency) => {
      const { service, razorpay } = setup({
        orders: [seedOrder({ currency })],
        payments: [rzpPayment({ currency })],
      });
      await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 40,
        idempotencyKey: rk(),
        refundMethod: 'upi',
      });
      expect(razorpay.createRefundForBusiness).toHaveBeenCalledWith(
        'r-1',
        'pay_rzp_1',
        { amount: 40, currency },
        expect.objectContaining({ refund_key: 'refund:p-rzp:1' }),
      );
    },
  );

  it('a definitive gateway refusal records nothing applied and returns a clear error', async () => {
    const razorpay = {
      findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
      // Razorpay SDK rejections are plain objects.
      createRefundForBusiness: jest.fn().mockRejectedValue({
        statusCode: 400,
        error: { description: 'The refund amount exceeds the balance' },
      }),
    };
    const { db, service, order, pay } = setup(
      { payments: [rzpPayment()] },
      { razorpay },
    );

    const err = await service
      .processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 40,
        idempotencyKey: rk(),
        refundMethod: 'upi',
      })
      .catch((e) => e);

    expect(err).toBeInstanceOf(UnprocessableEntityException);
    expect(err.getResponse()).toMatchObject({ code: 'GATEWAY_REFUND_FAILED' });
    expect(err.message).toContain('Nothing was refunded');
    expect(db.refunds[0]).toMatchObject({ status: 'failed' });
    expect(pay('p-rzp')).toMatchObject({ status: 'completed', refunds: [] });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
  });

  it('an unknown outcome leaves the row pending; a retry after the wait window resumes it with the same key and refunds once', async () => {
    let refundCreated = false;
    const razorpay = {
      // On the retry the earlier attempt is found by its key.
      findRefundByKeyForBusiness: jest.fn(async () =>
        refundCreated ? { id: 'rfnd_late', status: 'processed' } : null,
      ),
      createRefundForBusiness: jest.fn(async () => {
        refundCreated = true; // Razorpay did create it…
        throw new Error('socket hang up'); // …but we never heard back.
      }),
    };
    const { db, service, order, pay } = setup(
      { payments: [rzpPayment()] },
      { razorpay },
    );

    const first = await service
      .processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 40,
        idempotencyKey: rk(),
        refundMethod: 'upi',
      })
      .catch((e) => e);
    expect(first).toBeInstanceOf(ServiceUnavailableException);
    expect(first.getResponse()).toMatchObject({
      code: 'GATEWAY_REFUND_PENDING',
    });
    expect(db.refunds[0]).toMatchObject({
      status: 'pending',
      failureReason: 'unconfirmed',
    });
    expect(pay('p-rzp').refunds).toHaveLength(0);
    expect(first.message).not.toContain('will not be refunded twice');

    // 2(c): an unconfirmed row is never resumed inside the wait window.
    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 40,
        idempotencyKey: rk(),
        refundMethod: 'upi',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(razorpay.createRefundForBusiness).toHaveBeenCalledTimes(1);

    // The wait window passes.
    db.refunds[0].resumeLeaseUntil = new Date(Date.now() - 1000);

    // Staff retry (any amount): the pending refund is finished, not doubled.
    const retry = await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 40,
      idempotencyKey: rk(),
      refundMethod: 'upi',
    });

    expect(retry).toMatchObject({
      resumedPendingRefund: true,
      gatewayRefundId: 'rfnd_late',
    });
    expect(razorpay.createRefundForBusiness).toHaveBeenCalledTimes(1);
    expect(db.refunds).toHaveLength(1);
    expect(db.refunds[0]).toMatchObject({
      status: 'completed',
      idempotencyKey: 'refund:p-rzp:1',
      gatewayRefundId: 'rfnd_late',
    });
    expect(pay('p-rzp').refunds).toHaveLength(1);
    expect(order()).toMatchObject({ paymentStatus: 'partially_refunded' });
  });

  it('crash after the gateway call: a stale pending row is resumed (no second refund)', async () => {
    const razorpay = {
      findRefundByKeyForBusiness: jest
        .fn()
        .mockResolvedValue({ id: 'rfnd_crash', status: 'processed' }),
      createRefundForBusiness: jest.fn(),
    };
    const { db, service, pay } = setup(
      {
        payments: [rzpPayment()],
        refunds: [
          {
            id: 'ref-crash',
            paymentId: 'p-rzp',
            businessId: 'r-1',
            amount: 25,
            reason: '',
            method: 'upi',
            refundedBy: 'mgr-0',
            status: 'pending',
            gateway: 'razorpay',
            idempotencyKey: 'refund:p-rzp:1',
            // The request that owned it died 20 minutes ago.
            createdAt: new Date(Date.now() - 20 * 60 * 1000),
          },
        ],
      },
      { razorpay },
    );

    const result = await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 25,
      idempotencyKey: rk(),
      refundMethod: 'upi',
    });

    expect(result).toMatchObject({ resumedPendingRefund: true });
    expect(razorpay.createRefundForBusiness).not.toHaveBeenCalled();
    expect(db.refunds).toHaveLength(1);
    expect(db.refunds[0]).toMatchObject({
      status: 'completed',
      gatewayRefundId: 'rfnd_crash',
    });
    expect(pay('p-rzp').refunds).toEqual([
      expect.objectContaining({ id: 'ref-crash', amount: 25 }),
    ]);
  });

  it('a refund already in flight (young pending row) is not started twice', async () => {
    const { db, service, razorpay } = setup({
      payments: [rzpPayment()],
      refunds: [
        {
          id: 'ref-live',
          paymentId: 'p-rzp',
          businessId: 'r-1',
          amount: 10,
          reason: '',
          method: 'upi',
          refundedBy: 'mgr-0',
          status: 'pending',
          gateway: 'razorpay',
          idempotencyKey: 'refund:p-rzp:1',
          createdAt: new Date(),
          resumeLeaseUntil: new Date(Date.now() + 60_000),
        },
      ],
    });

    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 10,
        idempotencyKey: rk(),
        refundMethod: 'upi',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(razorpay.createRefundForBusiness).not.toHaveBeenCalled();
    expect(db.refunds).toHaveLength(1);
  });

  it('a gateway payment refunded in cash stays local and pays out of the drawer, in the same tx', async () => {
    const { db, service, razorpay, order } = setup({
      payments: [rzpPayment()],
    });

    await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 30,
      idempotencyKey: rk(),
      refundMethod: 'cash',
      reason: 'Guest asked for cash back', // QA P2-13
    });

    expect(razorpay.createRefundForBusiness).not.toHaveBeenCalled();
    expect(db.refunds[0]).toMatchObject({ status: 'completed' });
    expect(db.refunds[0].gateway).toBeUndefined();
    expect(db.cashDrawerSessions[0].cashOut).toEqual([
      expect.objectContaining({ type: 'refund', amount: 30 }),
    ]);
    expect(order()).toMatchObject({ paymentStatus: 'partially_refunded' });
  });

  it('a cash refund takes the drawer lock last: orders, payments, then the drawer', async () => {
    const { db, service } = setup({ payments: [rzpPayment()] });
    const res = await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 30,
      idempotencyKey: rk(),
      refundMethod: 'cash',
      reason: 'Guest asked for cash back', // QA P2-13
    });
    expect(db.lockLog).toEqual(['orders', 'payments', 'cash_drawer']);
    expect(res).toMatchObject({ drawerRecorded: true });
  });

  it('a cash refund with no drawer open still refunds, and says the drawer did not record it (BE-FIN-24)', async () => {
    const { db, service } = setup({
      payments: [rzpPayment()],
      cashDrawerSessions: [],
    });
    const res = await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 30,
      idempotencyKey: rk(),
      refundMethod: 'cash',
      reason: 'Guest asked for cash back', // QA P2-13
    });
    expect(res).toMatchObject({ drawerRecorded: false, refundAmount: 30 });
    expect(db.refunds[0]).toMatchObject({ status: 'completed' });
  });

  it('a refund that is not cash reports no drawer flag', async () => {
    const { service } = setup({ payments: [rzpPayment()] });
    const res = await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 10,
      idempotencyKey: rk(),
      refundMethod: 'other',
    });
    expect(res).not.toHaveProperty('drawerRecorded');
  });

  it('local refund: a pending gateway refund blocks every other refund on it (D4, BE-FIN-09)', async () => {
    const { db, service } = setup({
      payments: [rzpPayment()],
      refunds: [
        {
          id: 'ref-live',
          paymentId: 'p-rzp',
          businessId: 'r-1',
          amount: 80,
          reason: '',
          method: 'upi',
          refundedBy: 'mgr-0',
          status: 'pending',
          gateway: 'razorpay',
          idempotencyKey: 'refund:p-rzp:1',
          createdAt: new Date(),
        },
      ],
    });

    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 10,
        idempotencyKey: rk(),
        refundMethod: 'cash',
        reason: 'Guest asked for cash back', // QA P2-13
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'REFUND_IN_PROGRESS' }),
    });
    // Nothing moved: no refund row, no drawer cash-out.
    expect(db.refunds).toHaveLength(1);
    expect(db.cashDrawerSessions[0].cashOut).toEqual([]);

    // Once the gateway refund completes, a cash refund within what is left
    // (100 - 80 = 20) goes through.
    db.refunds[0].status = 'completed';
    db.payments[0].refunds = [{ id: 'ref-live', amount: 80 }];
    db.payments[0].status = 'partially_refunded';
    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 30,
        idempotencyKey: rk(),
        refundMethod: 'cash',
        reason: 'Guest asked for cash back', // QA P2-13
      }),
    ).rejects.toThrow('exceeds refundable amount (20)');
    await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 20,
      idempotencyKey: rk(),
      refundMethod: 'cash',
      reason: 'Guest asked for cash back', // QA P2-13
    });
    expect(db.cashDrawerSessions[0].cashOut).toEqual([
      expect.objectContaining({ type: 'refund', amount: 20 }),
    ]);
  });

  it('refunding an order-level overpayment (items removed after payment) leaves the order exactly paid', async () => {
    // Paid 100, then items removed: total now 80, 20 owed back.
    const { db, service, order, pay } = setup({
      orders: [seedOrder({ pricing: { total: 80 } })],
      payments: [
        rzpPayment({
          id: 'p-cash',
          method: 'cash',
          gateway: null,
          gatewayType: null,
          gatewayPaymentId: null,
        }),
      ],
    });

    await service.processRefund('r-1', 'p-cash', 'mgr-1', {
      amount: 20,
      idempotencyKey: rk(),
      refundMethod: 'cash',
    });

    expect(pay('p-cash').refunds[0]).toMatchObject({
      amount: 20,
      overpaymentAmount: 20,
    });
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(netHeld(db, 'o-1')).toBe(80);
  });
});

describe('softDelete payment (ORD-17)', () => {
  it('refuses to delete a payment that still holds money', async () => {
    const { db, service, order } = setup({
      payments: [rzpPayment({ id: 'p-1', method: 'cash', gateway: null })],
    });

    await expect(
      service.softDelete('r-1', 'p-1', 'mgr-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.payments[0].deletedAt).toBeNull();
    expect(order()).toMatchObject({ paymentStatus: 'paid' });
  });

  it('deleting a fully refunded row re-derives the order under its lock', async () => {
    const { db, service, order } = setup({
      orders: [seedOrder({ paymentStatus: 'refunded' })],
      payments: [
        rzpPayment({
          id: 'p-1',
          status: 'refunded',
          refunds: [{ amount: 100 }],
        }),
      ],
    });

    await service.softDelete('r-1', 'p-1', 'mgr-1');

    expect(db.payments[0].deletedAt).toBeInstanceOf(Date);
    expect(db.lockLog).toContain('orders');
    // Nothing left on it at all: back to pending, full balance.
    expect(order()).toMatchObject({
      paymentStatus: 'pending',
      balanceDue: 100,
    });
  });
});

describe('createPayment / createSplitPayment side effects inside the transaction', () => {
  const pendingOrder = () =>
    seedOrder({ paymentStatus: 'pending', balanceDue: 100 });

  it('ORD-24: assigns the invoice number in the same tx when the order becomes paid', async () => {
    const { db, service, order } = setup({ orders: [pendingOrder()] });

    await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'card',
      idempotencyKey: 'k-1',
    });

    expect(order().invoiceNumber).toMatch(/^INV\d{4}\/000001$/);
    expect(db.invoiceCounters[0].lastNumber).toBe(1);
  });

  it('D10: the order is invoiced when it becomes fully paid, and a later payment never moves the date', async () => {
    const { service, order } = setup({ orders: [pendingOrder()] });

    await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 60,
      method: 'card',
      idempotencyKey: 'k-part',
    });
    expect(order().invoicedAt ?? null).toBeNull();

    const before = Date.now();
    await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 40,
      method: 'upi',
      idempotencyKey: 'k-rest',
    });
    expect(order().paymentStatus).toBe('paid');
    expect(+order().invoicedAt).toBeGreaterThanOrEqual(before);
  });

  it('BE-ANA-10: the sales rollup is marked in the payment transaction (createPayment)', async () => {
    const { db, service } = setup({ orders: [pendingOrder()] });
    await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'card',
      idempotencyKey: 'k-mark',
    });
    expect(db.rollupMarks.length).toBeGreaterThan(0);
    expect(db.rollupMarks.at(-1)).toEqual(
      expect.arrayContaining(['r-1', 'o-1']),
    );
  });

  it('BE-ANA-10: the sales rollup is marked in the payment transaction (createSplitPayment)', async () => {
    const { db, service } = setup({ orders: [pendingOrder()] });
    await service.createSplitPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      idempotencyKey: 'k-split-mark',
      payments: [
        { method: 'cash', amount: 40 },
        { method: 'card', amount: 60 },
      ],
    } as never);
    expect(db.rollupMarks.at(-1)).toEqual(
      expect.arrayContaining(['r-1', 'o-1']),
    );
  });

  it('ORD-24: a payment tx that fails afterwards does not burn an invoice number', async () => {
    const { db, service, order } = setup({ orders: [pendingOrder()] });
    db.client.auditLog.create = () => {
      throw new Error('db down');
    };

    await expect(
      service.createPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        amount: 100,
        method: 'card',
        idempotencyKey: 'k-1',
      }),
    ).rejects.toThrow('db down');

    expect(db.invoiceCounters).toHaveLength(0);
    expect(order()).toMatchObject({ invoiceNumber: null, balanceDue: 100 });
    expect(db.payments).toHaveLength(0);
  });

  it('ORD-21: a cash payment reaches the drawer, and rolls back with the payment', async () => {
    const { db, service } = setup({ orders: [pendingOrder()] });
    await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 40,
      method: 'cash',
      cashReceived: 50,
      idempotencyKey: 'k-cash',
    });
    expect(db.cashDrawerSessions[0].cashIn).toEqual([
      expect.objectContaining({ type: 'payment', amount: 40 }),
    ]);

    db.client.auditLog.create = () => {
      throw new Error('db down');
    };
    await expect(
      service.createPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        amount: 10,
        method: 'cash',
        idempotencyKey: 'k-cash-2',
      }),
    ).rejects.toThrow('db down');
    expect(db.cashDrawerSessions[0].cashIn).toHaveLength(1);
  });

  it('ORD-18: split cash portions reach the drawer and a split to paid gets an invoice number', async () => {
    const { db, service, order } = setup({ orders: [pendingOrder()] });

    await service.createSplitPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      idempotencyKey: 'split-1',
      payments: [
        { method: 'cash', amount: 50, cashReceived: 50 },
        { method: 'card', amount: 50 },
      ],
    } as never);

    expect(db.cashDrawerSessions[0].cashIn).toEqual([
      expect.objectContaining({ type: 'payment', amount: 50 }),
    ]);
    expect(order()).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(order().invoiceNumber).toMatch(/^INV\d{4}\//);
    // D10: invoiced in the same transaction as the split that settled it.
    expect(order().invoicedAt).toBeInstanceOf(Date);
  });

  it('ORD-18: split rejects cash received below the cash portion, an empty split and a cancelled order', async () => {
    const { db, service } = setup({ orders: [pendingOrder()] });
    await expect(
      service.createSplitPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        idempotencyKey: 's-1',
        payments: [{ method: 'cash', amount: 50, cashReceived: 20 }],
      } as never),
    ).rejects.toThrow('Cash received is less than payment amount');
    await expect(
      service.createSplitPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        idempotencyKey: 's-2',
        payments: [],
      } as never),
    ).rejects.toBeInstanceOf(BadRequestException);

    db.orders[0].status = 'cancelled';
    await expect(
      service.createSplitPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        idempotencyKey: 's-3',
        payments: [{ method: 'card', amount: 10 }],
      } as never),
    ).rejects.toThrow('cancelled');
    expect(db.payments).toHaveLength(0);
  });

  it('ORD-06: a split racing a single payment for the same balance — the second to get the lock is refused', async () => {
    const { db, service, order } = setup({ orders: [pendingOrder()] });
    // The single payment of 100 commits while the split waits for the lock.
    db.onLock('orders', () => {
      db.payments.push({
        id: 'p-first',
        businessId: 'r-1',
        orderId: 'o-1',
        amount: 100,
        status: 'completed',
        refunds: [],
        deletedAt: null,
      });
      Object.assign(order(), { paymentStatus: 'paid', balanceDue: 0 });
    });

    await expect(
      service.createSplitPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        idempotencyKey: 'split-race',
        payments: [
          { method: 'card', amount: 60 },
          { method: 'upi', amount: 40 },
        ],
      } as never),
    ).rejects.toThrow('already fully paid');
    expect(netHeld(db, 'o-1')).toBe(100);
  });

  it('a partially refunded order is settled: createPayment refuses more money', async () => {
    const { service } = setup({
      orders: [
        seedOrder({ paymentStatus: 'partially_refunded', balanceDue: 0 }),
      ],
    });
    await expect(
      service.createPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        amount: 10,
        method: 'card',
        idempotencyKey: 'k-x',
      }),
    ).rejects.toThrow('already fully paid');
  });
});

describe('gateway refund resume safety (review 2a-2d) and the reconciler (9)', () => {
  const staleRow = (overrides: Record<string, unknown> = {}) => ({
    id: 'ref-stale',
    paymentId: 'p-st',
    businessId: 'r-1',
    amount: 40,
    reason: '',
    method: 'card',
    refundedBy: 'mgr-0',
    status: 'pending',
    gateway: 'stripe',
    idempotencyKey: 'refund:p-st:1',
    createdAt: new Date(Date.now() - 2 * 24 * 3600 * 1000),
    resumeLeaseUntil: new Date(Date.now() - 1000),
    ...overrides,
  });
  const stripePayment = () =>
    rzpPayment({
      id: 'p-st',
      method: 'card',
      gateway: 'stripe',
      gatewayType: 'stripe',
      gatewayPaymentId: 'pi_1',
    });

  /**
   * A Stripe fake whose Idempotency-Key has expired: every create makes a
   * NEW refund, so only the metadata lookup can stop a second payout.
   */
  const forgetfulStripe = (alreadyRefunded: boolean) => {
    const refunds: Array<{ refundId: string; key: string }> = alreadyRefunded
      ? [{ refundId: 're_original', key: 'refund:p-st:1' }]
      : [];
    return {
      refunds,
      findRefundByKeyForBusiness: jest.fn(
        async (_b: string, _pi: string, key: string) => {
          const hit = refunds.find((r) => r.key === key);
          return hit
            ? { refundId: hit.refundId, status: 'succeeded', amount: 4000 }
            : null;
        },
      ),
      refundForBusiness: jest.fn(async (_b: string, input: any) => {
        const refundId = `re_${refunds.length + 1}`;
        refunds.push({ refundId, key: input.metadata.refund_key });
        return { refundId, status: 'succeeded', amount: input.amount };
      }),
    };
  };

  it('Stripe resume after the idempotency key expired finds the original refund: no second payout', async () => {
    const stripe = forgetfulStripe(true);
    const { db, service, pay } = setup(
      { payments: [stripePayment()], refunds: [staleRow()] },
      { stripe },
    );

    const result = await service.processRefund('r-1', 'p-st', 'mgr-1', {
      amount: 40,
      idempotencyKey: rk(),
      refundMethod: 'card',
    });

    expect(result).toMatchObject({
      resumedPendingRefund: true,
      gatewayRefundId: 're_original',
    });
    expect(stripe.refundForBusiness).not.toHaveBeenCalled();
    expect(stripe.refunds).toHaveLength(1);
    expect(db.refunds[0]).toMatchObject({
      status: 'completed',
      gatewayRefundId: 're_original',
      resumeLeaseUntil: null,
    });
    expect(pay('p-st').refunds).toHaveLength(1);
  });

  it('concurrent resumes of one stale row: only the lease holder calls the gateway', async () => {
    const stripe = forgetfulStripe(false);
    const { db, service } = setup(
      { payments: [stripePayment()], refunds: [staleRow()] },
      { stripe },
    );

    const results = await Promise.allSettled([
      service.processRefund('r-1', 'p-st', 'mgr-1', {
        amount: 40,
        idempotencyKey: rk(),
        refundMethod: 'card',
      }),
      service.processRefund('r-1', 'p-st', 'mgr-2', {
        amount: 40,
        idempotencyKey: rk(),
        refundMethod: 'card',
      }),
      service.reconcilePendingRefunds(),
    ]);

    expect(stripe.refundForBusiness).toHaveBeenCalledTimes(1);
    expect(stripe.refunds).toHaveLength(1);
    expect(db.refunds).toHaveLength(1);
    expect(db.refunds[0].status).toBe('completed');
    const rejected = results.filter((r) => r.status === 'rejected');
    // Whoever lost the lease got a 409 (the reconciler just skips).
    expect(rejected.length).toBeGreaterThanOrEqual(1);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(
        ConflictException,
      );
    }
  });

  it('an unconfirmed row inside the wait window is refused by staff and skipped by the reconciler', async () => {
    const stripe = forgetfulStripe(false);
    const { service } = setup(
      {
        payments: [stripePayment()],
        refunds: [
          staleRow({
            failureReason: 'unconfirmed',
            resumeLeaseUntil: new Date(Date.now() + 5 * 60 * 1000),
          }),
        ],
      },
      { stripe },
    );

    await expect(
      service.processRefund('r-1', 'p-st', 'mgr-1', {
        amount: 40,
        idempotencyKey: rk(),
        refundMethod: 'card',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(service.reconcilePendingRefunds()).resolves.toMatchObject({
      completed: 0,
    });
    expect(stripe.findRefundByKeyForBusiness).not.toHaveBeenCalled();
    expect(stripe.refundForBusiness).not.toHaveBeenCalled();
  });

  it('the reconciler finishes a stale pending refund (looking it up first), then has nothing to do', async () => {
    const stripe = forgetfulStripe(true);
    const { db, service, order } = setup(
      { payments: [stripePayment()], refunds: [staleRow()] },
      { stripe },
    );

    const outcome = await service.reconcilePendingRefunds();

    expect(outcome).toEqual({ completed: 1, failed: 0, skipped: 0 });
    expect(stripe.refundForBusiness).not.toHaveBeenCalled();
    expect(db.refunds[0]).toMatchObject({
      status: 'completed',
      gatewayRefundId: 're_original',
    });
    expect(order()).toMatchObject({ paymentStatus: 'partially_refunded' });
    await expect(service.reconcilePendingRefunds()).resolves.toEqual({
      completed: 0,
      failed: 0,
      skipped: 0,
    });
  });
});

describe('refund rows carry their credit-note value (GST)', () => {
  it('a goodwill refund is a credit note; the over-payment part is not', async () => {
    // Paid 100, items removed -> total 80; refund 30 = 20 over-payment + 10 goodwill.
    const { db, service } = setup({
      orders: [seedOrder({ pricing: { total: 80 } })],
      payments: [
        rzpPayment({
          id: 'p-cash',
          method: 'cash',
          gateway: null,
          gatewayType: null,
          gatewayPaymentId: null,
        }),
      ],
    });
    await service.processRefund('r-1', 'p-cash', 'mgr-1', {
      amount: 30,
      idempotencyKey: rk(),
      refundMethod: 'cash',
    });
    expect(Number(db.refunds[0].creditNoteAmount)).toBe(10);
    expect(db.refunds[0].id).toBe(db.payments[0].refunds[0].id);
  });

  it('refunding a flagged gateway surplus is not a credit note', async () => {
    const { db, service } = setup({
      payments: [
        rzpPayment({
          amount: 130,
          settlementInfo: { excessAmount: 30, refundRequired: true },
        }),
      ],
    });
    await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 30,
      idempotencyKey: rk(),
      refundMethod: 'upi',
    });
    expect(Number(db.refunds[0].creditNoteAmount)).toBe(0);
  });
});

describe('manual gateway methods (8)', () => {
  it('createPayment and split refuse method razorpay / stripe', async () => {
    const { db, service } = setup({
      orders: [seedOrder({ paymentStatus: 'pending', balanceDue: 100 })],
    });
    for (const method of ['razorpay', 'stripe'] as const) {
      await expect(
        service.createPayment('r-1', 'staff-1', {
          orderId: 'o-1',
          amount: 10,
          method,
          idempotencyKey: `k-${method}`,
        }),
      ).rejects.toThrow('recorded automatically');
    }
    await expect(
      service.createSplitPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        idempotencyKey: 's-gw',
        payments: [
          { method: 'cash', amount: 50 },
          { method: 'stripe', amount: 50 },
        ],
      } as never),
    ).rejects.toThrow('recorded automatically');
    expect(db.payments).toHaveLength(0);
  });
});

describe('gateway call timeouts and missing credentials (round 2, item 4)', () => {
  const stalePending = (overrides: Record<string, unknown> = {}) => ({
    id: 'ref-x',
    paymentId: 'p-rzp',
    businessId: 'r-1',
    amount: 40,
    reason: '',
    method: 'upi',
    refundedBy: 'mgr-0',
    status: 'pending',
    gateway: 'razorpay',
    idempotencyKey: 'refund:p-rzp:1',
    createdAt: new Date(Date.now() - 3600_000),
    resumeLeaseUntil: new Date(Date.now() - 1000),
    ...overrides,
  });

  it('a gateway call that hangs times out as outcome-unknown: row stays pending, lease renewed', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      const razorpay = {
        findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
        createRefundForBusiness: jest.fn(() => new Promise(() => undefined)),
      };
      const { db, service, pay } = setup(
        { payments: [rzpPayment()] },
        { razorpay },
      );

      const pending = service
        .processRefund('r-1', 'p-rzp', 'mgr-1', {
          amount: 40,
          idempotencyKey: rk(),
          refundMethod: 'upi',
        })
        .catch((e) => e);
      // Let the reserve transaction and the lookup run, then pass 30 s.
      for (let i = 0; i < 20; i++) await Promise.resolve();
      await jest.advanceTimersByTimeAsync(31_000);
      const err = await pending;

      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect(err.getResponse()).toMatchObject({
        code: 'GATEWAY_REFUND_PENDING',
      });
      expect(db.refunds[0]).toMatchObject({
        status: 'pending',
        failureReason: 'unconfirmed',
      });
      expect(db.refunds[0].resumeLeaseUntil.getTime()).toBeGreaterThan(
        Date.now() + 5 * 60_000,
      );
      expect(pay('p-rzp').refunds).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('credentials removed during a resume: stays pending (never failed) with a persisted alert', async () => {
    const { GatewayCredentialsMissingException } =
      jest.requireActual('src/lib/payments');
    const razorpay = {
      findRefundByKeyForBusiness: jest
        .fn()
        .mockRejectedValue(new GatewayCredentialsMissingException('razorpay')),
      createRefundForBusiness: jest.fn(),
    };
    const { db, service } = setup(
      { payments: [rzpPayment()], refunds: [stalePending()] },
      { razorpay },
    );

    const err = await service
      .processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 40,
        idempotencyKey: rk(),
        refundMethod: 'upi',
      })
      .catch((e) => e);

    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect(db.refunds[0]).toMatchObject({ status: 'pending' });
    expect(razorpay.createRefundForBusiness).not.toHaveBeenCalled();
    expect(db.auditLogs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'payment.refund_unverifiable',
          resourceId: 'ref-x',
          details: expect.objectContaining({ reason: 'credentials_missing' }),
        }),
      ]),
    );
  });

  it('credentials missing on a FIRST attempt (nothing sent) is a clear failure', async () => {
    const { GatewayCredentialsMissingException } =
      jest.requireActual('src/lib/payments');
    const razorpay = {
      findRefundByKeyForBusiness: jest
        .fn()
        .mockRejectedValue(new GatewayCredentialsMissingException('razorpay')),
      createRefundForBusiness: jest.fn(),
    };
    const { db, service } = setup({ payments: [rzpPayment()] }, { razorpay });
    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 40,
        idempotencyKey: rk(),
        refundMethod: 'upi',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(db.refunds[0]).toMatchObject({ status: 'failed' });
  });
});

describe('invoice numbers are per business (phase C)', () => {
  it('the schema makes (businessId, invoiceNumber) unique, not the number alone', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const schema = readFileSync(
      `${__dirname}/../../../prisma/schema.prisma`,
      'utf8',
    );
    const order = schema.slice(
      schema.indexOf('model Order {'),
      schema.indexOf('@@map("orders")'),
    );
    expect(order).toMatch(/@@unique\(\[businessId, invoiceNumber\]\)/);
    expect(order).not.toMatch(/invoiceNumber\s+String\?\s+@unique/);
  });

  it('a unique clash on the invoice number is not reported as a duplicate payment', () => {
    const { service } = setup({ orders: [seedOrder()] });
    const isConflict = (e: unknown) =>
      (
        service as unknown as { isIdempotencyConflict(e: unknown): boolean }
      ).isIdempotencyConflict(e);
    expect(
      isConflict({
        code: 'P2002',
        meta: { target: ['business_id', 'idempotency_key'] },
      }),
    ).toBe(true);
    expect(
      isConflict({
        code: 'P2002',
        meta: { target: ['business_id', 'invoice_number'] },
      }),
    ).toBe(false);
    expect(isConflict({ code: 'P2025' })).toBe(false);
  });
});
