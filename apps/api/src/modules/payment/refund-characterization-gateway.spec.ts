/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- fake-db rows and jest mock args are untyped */
// CH-12: characterisation of gateway-refund branches the full API suite
// never reached (hit-log probe run over every API spec):
//  - no gateway client; a pending refund appearing under the lock; a
//    restock asked with no inventory module;
//  - the reserve racing a send of the same client key (answered from it),
//    and a clash with no winner (REFUND_IN_PROGRESS);
//  - a retried key whose refund is pending (lease held / free), completed
//    through a gateway with no refund id, or whose order / payment is gone;
//  - the reconciler losing a lease, failing a row, a payment with no
//    gateway id, and a restock with no inventory module (lenient).
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('./razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('./gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/lib/common', () => ({
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generatePaymentNumber: () => 'PAY-TEST',
  generateReceiptNumber: () => 'RCPT-TEST',
}));

import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { requestFingerprint } from 'src/lib/common/utils/idempotency.util';
import {
  razorpayPayment,
  razorpayStub,
  refundBody,
  refundDb,
  refundService,
} from '../../../test/helpers/refund-fixtures';

const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => 'resolved',
    (e: { response?: { code?: string }; message?: string }) =>
      e.response?.code ?? e.message,
  );

/** A refund row already on p-1 (pending through Razorpay unless overridden). */
const priorRefund = (overrides: Record<string, unknown> = {}) => ({
  id: 'ref-prior',
  paymentId: 'p-1',
  businessId: 'r-1',
  amount: 40,
  reason: 'returned',
  method: 'upi',
  refundedBy: 'mgr-1',
  status: 'pending',
  gateway: 'razorpay',
  idempotencyKey: 'refund:p-1:1',
  resumeLeaseUntil: new Date(0),
  createdAt: new Date('2026-10-01T00:00:00Z'),
  ...overrides,
});

/** The fingerprint `processRefund` stores for a 40 UPI refund on p-1. */
const hashOf40 = () =>
  requestFingerprint({
    paymentId: 'p-1',
    amount: '40.00',
    refundMethod: 'upi',
    reason: 'returned',
  });

const keyed = (key: string, overrides: Record<string, unknown> = {}) =>
  priorRefund({ clientKey: key, clientKeyHash: hashOf40(), ...overrides });

function gatewaySetup(refunds: Array<Record<string, unknown>> = []) {
  const db = refundDb({ payments: [razorpayPayment()], refunds });
  const razorpay = razorpayStub();
  const { service } = refundService(db, { razorpay });
  return { db, razorpay, service };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('CH-12 gateway refunds: refused before the gateway', () => {
  it('503s when the gateway client is not wired', async () => {
    const db = refundDb({ payments: [razorpayPayment()] });
    const { service } = refundService(db);
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', refundBody(40, 'upi')),
    ).rejects.toThrow(
      'razorpay refunds are not available right now. Nothing was refunded.',
    );
    expect(db.refunds).toHaveLength(0);
  });

  it('409s when a pending refund appears while we wait for the lock', async () => {
    const { db, razorpay, service } = gatewaySetup();
    db.onLock('orders', () => {
      db.refunds.push(priorRefund({ id: 'ref-race' }));
    });
    const code = await codeOf(
      service.processRefund('r-1', 'p-1', 'mgr-1', refundBody(40, 'upi')),
    );
    expect(code).toBe('REFUND_IN_PROGRESS');
    expect(razorpay.createRefundForBusiness).not.toHaveBeenCalled();
  });

  it('503s a restock with no inventory module, reserving nothing', async () => {
    const { db, service } = gatewaySetup();
    const body = refundBody(40, 'upi', {
      restock: [{ orderLineId: 'l-1', qty: 1 }],
    });
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', body),
    ).rejects.toThrow('Stock returns are not available right now.');
    expect(db.refunds).toHaveLength(0);
  });
});

describe('CH-12 gateway refunds: the reserve racing its own key', () => {
  it('answers from the send that committed first', async () => {
    const { db, razorpay, service } = gatewaySetup();
    const body = refundBody(40, 'upi');
    const key = (body as { idempotencyKey: string }).idempotencyKey;
    db.onLock('payments', () => {
      db.refunds.push(
        keyed(key, { status: 'completed', idempotencyKey: 'refund:p-1:0' }),
      );
    });
    // Seen as a failed attempt by the count, so this send takes key :2.
    const res = await service.processRefund('r-1', 'p-1', 'mgr-1', body);
    expect(res).toMatchObject({ idempotentReplay: true, refundAmount: 40 });
    expect(razorpay.createRefundForBusiness).not.toHaveBeenCalled();
  });

  it('409s a key clash with no winner to answer from', async () => {
    const { db, service } = gatewaySetup();
    const clash = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: 'fake',
      meta: { modelName: 'Refund', target: ['business_id', 'idempotency_key'] },
    });
    jest.spyOn(db.client.refund, 'create').mockRejectedValueOnce(clash);
    const code = await codeOf(
      service.processRefund('r-1', 'p-1', 'mgr-1', refundBody(40, 'upi')),
    );
    expect(code).toBe('REFUND_IN_PROGRESS');
  });
});

describe('CH-12 gateway refunds: a retried key', () => {
  it('409s while the pending refund’s lease is held', async () => {
    const lease = new Date(Date.now() + 60_000);
    const { razorpay, service } = gatewaySetup([
      keyed('k-held', { resumeLeaseUntil: lease }),
    ]);
    const body = refundBody(40, 'upi', { idempotencyKey: 'k-held' });
    const code = await codeOf(
      service.processRefund('r-1', 'p-1', 'mgr-1', body),
    );
    expect(code).toBe('REFUND_IN_PROGRESS');
    expect(razorpay.findRefundByKeyForBusiness).not.toHaveBeenCalled();
  });

  it('finishes the pending refund with its own key once the lease is free', async () => {
    const { db, razorpay, service } = gatewaySetup([keyed('k-free')]);
    const body = refundBody(40, 'upi', { idempotencyKey: 'k-free' });
    const res = await service.processRefund('r-1', 'p-1', 'mgr-1', body);
    expect(res).toMatchObject({
      idempotentReplay: true,
      gatewayRefundId: 'rfnd_1',
    });
    expect(razorpay.createRefundForBusiness).toHaveBeenCalledWith(
      'r-1',
      'pay_rzp_1',
      { amount: 40, currency: 'INR' },
      { refund_key: 'refund:p-1:1', refund_id: 'ref-prior' },
    );
    expect(db.refunds[0]).toMatchObject({ status: 'completed' });
  });

  it('replays a completed gateway refund that has no refund id', async () => {
    const { service } = gatewaySetup([
      keyed('k-done', { status: 'completed', gatewayRefundId: null }),
    ]);
    const body = refundBody(40, 'upi', { idempotencyKey: 'k-done' });
    const res = await service.processRefund('r-1', 'p-1', 'mgr-1', body);
    expect(res).toMatchObject({ gateway: 'razorpay', idempotentReplay: true });
    expect(res).not.toHaveProperty('gatewayRefundId');
  });

  it('replays without order figures when the order is gone', async () => {
    const { db, service } = gatewaySetup([
      keyed('k-noorder', { status: 'completed', gateway: null }),
    ]);
    db.orders.length = 0;
    const body = refundBody(40, 'upi', { idempotencyKey: 'k-noorder' });
    const res = await service.processRefund('r-1', 'p-1', 'mgr-1', body);
    expect(res).not.toHaveProperty('orderPaymentStatus');
    expect(res).not.toHaveProperty('gateway');
  });

  it('is not found when the payment is gone at replay', async () => {
    const { db, service } = gatewaySetup([
      keyed('k-nopay', { status: 'completed' }),
    ]);
    const real = db.client.payment.findFirst;
    jest
      .spyOn(db.client.payment, 'findFirst')
      .mockImplementationOnce(real)
      .mockResolvedValueOnce(null);
    const body = refundBody(40, 'upi', { idempotencyKey: 'k-nopay' });
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', body),
    ).rejects.toThrow('Payment not found');
  });

  // CH-FX3 bug 3: a completed refund's replay read voided payments too.
  it('is not found when the payment was voided since (CH-FX3)', async () => {
    const { db, service } = gatewaySetup([
      keyed('k-voided', { status: 'completed' }),
    ]);
    // Voided right after the request's own read of the payment.
    const real = db.client.payment.findFirst;
    const findFirst = jest
      .spyOn(db.client.payment, 'findFirst')
      .mockImplementationOnce(async (args: unknown) => {
        const row: unknown = await (real as (a: unknown) => Promise<unknown>)(
          args,
        );
        db.payments[0].deletedAt = new Date('2026-10-02T00:00:00Z');
        return row;
      });
    const body = refundBody(40, 'upi', { idempotencyKey: 'k-voided' });
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', body),
    ).rejects.toThrow('Payment not found');
    expect(findFirst).toHaveBeenLastCalledWith({
      where: { id: 'p-1', businessId: 'r-1', deletedAt: null },
    });
  });
});

describe('CH-12 refund reconciler', () => {
  it('skips a row whose lease another run took', async () => {
    const { db, razorpay, service } = gatewaySetup([priorRefund()]);
    jest
      .spyOn(db.client.refund, 'updateMany')
      .mockResolvedValueOnce({ count: 0 });
    await expect(service.reconcilePendingRefunds()).resolves.toEqual({
      completed: 0,
      failed: 0,
      skipped: 1,
    });
    expect(razorpay.findRefundByKeyForBusiness).not.toHaveBeenCalled();
  });

  it('counts a row the gateway refuses as not finished', async () => {
    const { db, razorpay, service } = gatewaySetup([priorRefund()]);
    razorpay.createRefundForBusiness.mockRejectedValue(
      Object.assign(new Error('bad amount'), {
        statusCode: 400,
        error: { code: 'BAD_REQUEST_ERROR', description: 'bad amount' },
      }),
    );
    const res = await service.reconcilePendingRefunds();
    expect(res.failed).toBe(1);
    expect(db.refunds[0].status).toBe('failed');
  });

  it('cannot finish a row whose payment has no gateway id', async () => {
    const { db, razorpay, service } = gatewaySetup([priorRefund()]);
    db.payments[0].gatewayPaymentId = null;
    const res = await service.reconcilePendingRefunds();
    expect(res).toEqual({ completed: 0, failed: 1, skipped: 0 });
    expect(razorpay.findRefundByKeyForBusiness).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      'Refund reconciler: refund:p-1:1 not finished: Payment not found',
    );
    // CH-FX3: it can never finish, so it is failed and flagged, and the
    // next run does not pick it up again.
    expect(db.refunds[0]).toMatchObject({
      status: 'failed',
      resumeLeaseUntil: null,
    });
    await expect(service.reconcilePendingRefunds()).resolves.toEqual({
      completed: 0,
      failed: 0,
      skipped: 0,
    });
  });

  // CH-FX3 bug 2: the finish read the payment without excluding
  // soft-deleted rows while its lock excluded them, so a refund on a voided
  // payment called the gateway, failed "not found" under the lock and was
  // retried every 10 minutes for ever.
  it('a voided payment never reaches the gateway; the row stops and is flagged (CH-FX3)', async () => {
    const { db, razorpay, service } = gatewaySetup([priorRefund()]);
    db.payments[0].deletedAt = new Date('2026-10-02T00:00:00Z');
    const res = await service.reconcilePendingRefunds();
    expect(res).toEqual({ completed: 0, failed: 1, skipped: 0 });
    expect(razorpay.findRefundByKeyForBusiness).not.toHaveBeenCalled();
    expect(razorpay.createRefundForBusiness).not.toHaveBeenCalled();
    expect(db.refunds[0]).toMatchObject({
      status: 'failed',
      resumeLeaseUntil: null,
    });
    expect(db.auditLogs).toContainEqual(
      expect.objectContaining({
        businessId: 'r-1',
        action: 'payment.refund_unverifiable',
        resourceId: 'ref-prior',
        details: expect.objectContaining({
          reason: 'payment_voided',
          resumed: true,
        }),
      }),
    );
    // Not picked up again.
    expect((await service.reconcilePendingRefunds()).failed).toBe(0);
  });

  it('records the refund and skips stock with no inventory module', async () => {
    const { db, service } = gatewaySetup([
      priorRefund({ restock: [{ orderLineId: 'l-1', qty: 1 }] }),
    ]);
    const res = await service.reconcilePendingRefunds();
    expect(res.completed).toBe(1);
    expect(db.refunds[0]).toMatchObject({ status: 'completed' });
    expect(db.payments[0].refunds).toHaveLength(1);
  });
});
