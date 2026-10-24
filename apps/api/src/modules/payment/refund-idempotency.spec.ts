// Client idempotency key on refunds (BE-ORD-06 / BE-new-FIN-06), on the
// in-memory money db (real transaction rollback, row locks, unique keys).
// payment.service imports RefundRestockService from the inventory barrel,
// which loads controllers/guards the stubbed src/lib/common lacks.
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
  generatePaymentNumber: () => 'PAY-TEST',
  generateReceiptNumber: () => 'RCPT-TEST',
}));

import { ConflictException } from '@nestjs/common';
import { PaymentService } from './payment.service';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const seedOrder = () => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'paid',
  status: 'completed',
  balanceDue: 0,
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
});

const cashPayment = (overrides: Record<string, unknown> = {}) => ({
  id: 'p-1',
  businessId: 'r-1',
  orderId: 'o-1',
  orderNumber: 'ORD-1',
  paymentNumber: 'PAY-1',
  amount: 100,
  method: 'cash',
  status: 'completed',
  refunds: [],
  ...overrides,
});

function setup(seed: { payments?: any[]; refunds?: any[] } = {}) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [seedOrder()],
    payments: seed.payments ?? [cashPayment()],
    refunds: seed.refunds ?? [],
  });
  const drawer = {
    recordTransaction: jest.fn(),
    hasOpenSession: jest.fn().mockResolvedValue(false),
    usesDrawers: jest.fn().mockResolvedValue(false),
  };
  const service = new PaymentService(
    db.client,
    {
      generateInvoiceNumber: jest.fn().mockRejectedValue(new Error('off')),
    } as never,
    drawer as never,
  );
  return { db, service, drawer };
}

const cashRefund = (amount = 40, idempotencyKey = 'rf-key-0001') =>
  ({
    amount,
    reason: 'cold food',
    refundMethod: 'cash',
    idempotencyKey,
  }) as const;

const refundedTotal = (db: FakeMoneyDb) =>
  (db.payments[0].refunds as Array<{ amount: number }>).reduce(
    (s, r) => s + Number(r.amount),
    0,
  );

describe('processRefund — client idempotency key', () => {
  it('a retried cash refund is recorded once: one refund row, one drawer entry', async () => {
    const { db, service, drawer } = setup();

    const first = await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cashRefund(),
    );
    const retry = await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cashRefund(),
    );

    expect(db.refunds).toHaveLength(1);
    expect(db.refunds[0]).toMatchObject({
      clientKey: 'rf-key-0001',
      clientKeyHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      status: 'completed',
    });
    expect(refundedTotal(db)).toBe(40);
    expect(drawer.recordTransaction).toHaveBeenCalledTimes(1);
    expect(retry).toMatchObject({
      refundAmount: 40,
      idempotentReplay: true,
      orderPaymentStatus: first.orderPaymentStatus,
      balanceDue: first.balanceDue,
    });
    expect('idempotentReplay' in first).toBe(false);
  });

  it('a new key is a new refund', async () => {
    const { db, service } = setup();
    await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cashRefund(40, 'k-a-0001'),
    );
    await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cashRefund(40, 'k-b-0001'),
    );
    expect(db.refunds).toHaveLength(2);
    expect(refundedTotal(db)).toBe(80);
  });

  it('the same key with another amount is a 409 and records nothing', async () => {
    const { db, service, drawer } = setup();
    await service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(40));

    const err = await service
      .processRefund('r-1', 'p-1', 'mgr-1', cashRefund(50))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    expect(db.refunds).toHaveLength(1);
    expect(drawer.recordTransaction).toHaveBeenCalledTimes(1);
  });

  it('the same key on another payment is a 409', async () => {
    const { service } = setup({
      payments: [cashPayment(), cashPayment({ id: 'p-2', amount: 50 })],
    });
    await service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(10));
    await expect(
      service.processRefund('r-1', 'p-2', 'mgr-1', cashRefund(10)),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  });

  it('a concurrent duplicate that loses the race rolls back and returns the winner', async () => {
    // The winner already committed: its refund row and the payment's refund
    // entry are in the db. The loser's pre-check ran before that commit.
    const { db, service, drawer } = setup({
      payments: [
        cashPayment({
          refunds: [{ id: 'ref-win', amount: 40, method: 'cash' }],
        }),
      ],
      refunds: [
        {
          id: 'ref-win',
          businessId: 'r-1',
          paymentId: 'p-1',
          amount: 40,
          method: 'cash',
          status: 'completed',
          clientKey: 'rf-key-0001',
          clientKeyHash: null,
        },
      ],
    });
    const realFindUnique = db.client.refund.findUnique;
    let calls = 0;
    db.client.refund.findUnique = (args: never) =>
      ++calls === 1 ? Promise.resolve(null) : realFindUnique(args);

    const result = await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      cashRefund(),
    );

    expect(result).toMatchObject({ idempotentReplay: true, refundAmount: 40 });
    expect(db.refunds.map((r) => r.id)).toEqual(['ref-win']);
    expect(refundedTotal(db)).toBe(40);
    expect(drawer.recordTransaction).not.toHaveBeenCalled();
  });

  it('a key whose gateway refund was refused replays the refusal, never a new refund', async () => {
    const { db, service } = setup({
      payments: [cashPayment({ method: 'upi' })],
      refunds: [
        {
          id: 'ref-failed',
          businessId: 'r-1',
          paymentId: 'p-1',
          amount: 40,
          method: 'upi',
          status: 'failed',
          gateway: 'razorpay',
          failureReason: 'insufficient balance',
          clientKey: 'rf-key-0001',
          clientKeyHash: null,
        },
      ],
    });

    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', {
        ...cashRefund(),
        refundMethod: 'upi',
      }),
    ).rejects.toMatchObject({
      response: { code: 'GATEWAY_REFUND_FAILED' },
    });
    expect(db.refunds).toHaveLength(1);
  });
});
