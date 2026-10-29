/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- fake-db rows and jest mock args are untyped */
// CH-12: characterisation of local-refund branches the full API suite never
// reached (hit-log probe run over every API spec). They pin today's
// behaviour so the move into payment/refunds/ can't change it:
//  - an amount under 0.01; a "razorpay" payment with no gateway id (local);
//  - the payment gone or moved while we waited for the order / payment lock;
//  - RX-48 stored value back onto the wallet, the voucher, or (voucher
//    closed) the bill's customer's wallet;
//  - the refunds list of a payment (unknown payment, names, none).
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
const restoreWalletTx = jest.fn();
const restoreVoucherTx = jest.fn();
const creditRefundToWalletTx = jest.fn();
jest.mock('src/lib/stored-value', () => ({
  ...jest.requireActual('src/lib/stored-value'),
  restoreWalletTx: (...a: unknown[]) => restoreWalletTx(...a),
  restoreVoucherTx: (...a: unknown[]) => restoreVoucherTx(...a),
  creditRefundToWalletTx: (...a: unknown[]) => creditRefundToWalletTx(...a),
}));

import { BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { requestFingerprint } from 'src/lib/common/utils/idempotency.util';
import {
  razorpayPayment,
  razorpayStub,
  refundBody,
  refundDb,
  refundPayment,
  refundService,
} from '../../../test/helpers/refund-fixtures';
import type { FakeMoneyDb } from '../../../test/helpers/fake-money-db';

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  [restoreWalletTx, restoreVoucherTx, creditRefundToWalletTx].forEach((f) =>
    f.mockReset().mockResolvedValue({ balanceAfter: 40 }),
  );
});
afterEach(() => jest.restoreAllMocks());

describe('CH-12 local refunds: amount and gateway routing', () => {
  it('refuses an amount under 0.01 before reading anything', async () => {
    const db = refundDb({});
    const { service } = refundService(db);
    const findFirst = jest.spyOn(db.client.payment, 'findFirst');
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', refundBody(0.001, 'cash')),
    ).rejects.toThrow(
      new BadRequestException('A refund must be at least 0.01.'),
    );
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('refunds a "razorpay" payment with no gateway id locally', async () => {
    const db = refundDb({
      payments: [razorpayPayment({ gatewayPaymentId: null })],
    });
    const razorpay = razorpayStub();
    const { service } = refundService(db, { razorpay });
    const res = await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      refundBody(30, 'upi'),
    );
    expect(res).toMatchObject({ refundAmount: 30 });
    expect(res).not.toHaveProperty('gateway');
    expect(razorpay.createRefundForBusiness).not.toHaveBeenCalled();
    expect(db.refunds).toEqual([
      expect.objectContaining({ status: 'completed', method: 'upi' }),
    ]);
  });
});
/** One refund on p-1 through the real service over `db`. */
function refundOnce(db: FakeMoneyDb, amount: number, refundMethod: string) {
  const { service, drawer } = refundService(db);
  const done = service.processRefund(
    'r-1',
    'p-1',
    'mgr-1',
    refundBody(amount, refundMethod),
  );
  return { done, drawer };
}

/** A db whose payment p-1 was paid with `method`. */
const paidWith = (method: string) =>
  refundDb({ payments: [refundPayment({ method })] });

describe('CH-12 local refunds: the payment under the locks', () => {
  const notFound = new NotFoundException('Payment not found');

  it('is not found when its order is gone', async () => {
    const db = refundDb({ orders: [] });
    await expect(refundOnce(db, 10, 'cash').done).rejects.toThrow(notFound);
    expect(db.lockLog).toEqual(['orders']);
  });

  it.each([
    ['deleted while we waited for the order lock', 'orders' as const],
    [
      'moved to another order while we waited for its lock',
      'payments' as const,
    ],
  ])('is not found when %s', async (_why, table) => {
    const db = refundDb({});
    db.onLock(table, () => {
      Object.assign(
        db.payments[0],
        table === 'orders' ? { deletedAt: new Date() } : { orderId: 'o-2' },
      );
    });
    await expect(refundOnce(db, 10, 'cash').done).rejects.toThrow(notFound);
    expect(db.lockLog).toEqual(['orders', 'payments']);
    expect([db.refunds, db.auditLogs]).toEqual([[], []]);
  });
});

describe('CH-12 local refunds: RX-48 stored value goes back', () => {
  it('a store-credit payment goes back onto its wallet', async () => {
    const db = paidWith('store_credit');
    const { done, drawer } = refundOnce(db, 25, 'store_credit');
    await done;
    expect(restoreWalletTx).toHaveBeenCalledWith(expect.anything(), {
      businessId: 'r-1',
      paymentId: 'p-1',
      refundId: db.refunds[0].id,
      orderId: 'o-1',
      amount: 25,
      staffId: 'mgr-1',
    });
    expect(drawer.recordTransaction).not.toHaveBeenCalled();
    expect(restoreVoucherTx).not.toHaveBeenCalled();
  });

  it('a voucher payment goes back onto its voucher', async () => {
    await refundOnce(paidWith('gift_voucher'), 15, 'gift_voucher').done;
    expect(restoreVoucherTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ paymentId: 'p-1', amount: 15 }),
    );
    expect(creditRefundToWalletTx).not.toHaveBeenCalled();
  });

  it('a voucher payment refunded to store credit lands on the customer', async () => {
    const db = paidWith('gift_voucher');
    await refundOnce(db, 20, 'store_credit').done;
    const [, credit] = creditRefundToWalletTx.mock.calls[0];
    expect(credit).toMatchObject({ customerId: 'c-1', currency: 'INR' });
    expect(credit).toMatchObject({ refundId: db.refunds[0].id, amount: 20 });
    expect(restoreVoucherTx).not.toHaveBeenCalled();
  });
});

describe('CH-12 getRefunds', () => {
  it('is not found for another business’s payment', async () => {
    const db = refundDb({});
    const { service } = refundService(db);
    await expect(service.getRefunds('r-2', 'p-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('names who refunded and the invoice behind a credit note', async () => {
    const db = refundDb({
      refunds: [
        {
          id: 'ref-1',
          paymentId: 'p-1',
          businessId: 'r-1',
          amount: 12.5,
          status: 'completed',
          refundedBy: 'u-1',
          refundedAt: new Date('2026-10-02T00:00:00Z'),
          creditNoteNumber: 'INV2627/C000001',
        },
      ],
    });
    db.client.user.findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'u-1', name: 'Asha' }]);
    db.client.payment.findFirst = jest.fn().mockResolvedValue({
      id: 'p-1',
      currency: 'INR',
      order: { invoiceNumber: 'INV2627/000007' },
    });
    const { service } = refundService(db);
    const res = await service.getRefunds('r-1', 'p-1', { limit: 5 });
    expect(res).toMatchObject({ total: 1, currency: 'INR' });
    expect(res.refunds[0]).toMatchObject({
      amount: 12.5,
      refundedByName: 'Asha',
      invoiceNumber: 'INV2627/000007',
    });
  });

  it('asks for no names when there are no refunds', async () => {
    const db = refundDb({});
    const findUsers = jest.fn();
    db.client.user.findMany = findUsers;
    db.client.payment.findFirst = jest.fn().mockResolvedValue({
      id: 'p-1',
      currency: 'INR',
      order: null,
    });
    const { service } = refundService(db);
    const res = await service.getRefunds('r-1', 'p-1');
    expect(res).toEqual({ refunds: [], total: 0, currency: 'INR' });
    expect(findUsers).not.toHaveBeenCalled();
  });

  // CH-FX3 bug 6: `limit || 50` read 0 as "the default".
  it.each([
    [0, 1],
    [undefined, 50],
    [500, 100],
  ])('limit %p lists %p rows (CH-FX3)', async (limit, take) => {
    const db = refundDb({});
    const findMany = jest.spyOn(db.client.refund, 'findMany');
    const { service } = refundService(db);
    await service.getRefunds('r-1', 'p-1', { limit, offset: -3 });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take, skip: 0 }),
    );
  });
});

/** A unique violation on `index`, as Prisma 7 + adapter-pg reports it. */
const clashOn = (index: string) =>
  new Prisma.PrismaClientKnownRequestError(`Unique constraint failed`, {
    code: 'P2002',
    clientVersion: 'fake',
    meta: {
      driverAdapterError: {
        cause: { kind: 'UniqueConstraintViolation', constraint: { index } },
      },
    },
  });

describe('CH-FX3 local refunds', () => {
  // Bug 4: the local path answered ANY unique clash from a refund with its
  // key; like the gateway path, only a request-key clash counts now.
  it('a clash on another unique column is rethrown, never answered as a replay', async () => {
    const db = refundDb({});
    const { service } = refundService(db);
    const body = refundBody(10, 'cash');
    const winner = {
      id: 'ref-w',
      paymentId: 'p-1',
      businessId: 'r-1',
      amount: 10,
      status: 'completed',
      clientKey: (body as { idempotencyKey: string }).idempotencyKey,
      clientKeyHash: 'whatever',
    };
    jest
      .spyOn(db.client.refund, 'create')
      .mockRejectedValueOnce(
        clashOn('refunds_business_id_credit_note_number_key'),
      );
    const findUnique = jest.spyOn(db.client.refund, 'findUnique');
    findUnique.mockResolvedValueOnce(null).mockResolvedValue(winner);
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', body),
    ).rejects.toThrow('Unique constraint failed');
    expect(db.refunds).toHaveLength(0);
  });

  it('a clash on the client key is still answered from the winner', async () => {
    const db = refundDb({});
    const { service } = refundService(db);
    const body = refundBody(10, 'cash');
    const key = (body as { idempotencyKey: string }).idempotencyKey;
    jest
      .spyOn(db.client.refund, 'create')
      .mockRejectedValueOnce(clashOn('refunds_business_id_client_key_key'));
    const findUnique = jest.spyOn(db.client.refund, 'findUnique');
    findUnique.mockResolvedValueOnce(null).mockResolvedValue({
      id: 'ref-w',
      paymentId: 'p-1',
      businessId: 'r-1',
      amount: 10,
      status: 'failed',
      failureReason: 'raced',
      clientKey: key,
      clientKeyHash: requestFingerprint({
        paymentId: 'p-1',
        amount: '10.00',
        refundMethod: 'cash',
        reason: 'returned',
      }),
    });
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', body),
    ).rejects.toThrow('This refund was already refused: raced');
  });

  // Bug 5: the drawer's cash-out took its own `new Date()` a few ms after
  // the refund's; it carries the refund's own instant now, as returns do.
  it('a cash refund leaves the drawer at the refund’s own instant', async () => {
    const db = refundDb({});
    const { done, drawer } = refundOnce(db, 10, 'cash');
    await done;
    const [, txn] = drawer.recordTransaction.mock.calls[0];
    expect(txn.id).toBe(db.refunds[0].id);
    expect(txn.performedAt).toBe(
      new Date(String(db.refunds[0].refundedAt)).toISOString(),
    );
  });
});
