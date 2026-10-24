/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await -- fake-db rows and jest mock args are untyped */
// GST credit-note numbers on refunds (CGST Rule 53), on the in-memory money
// db (real transaction rollback, row locks, unique keys). The allocator is
// the real `assignCreditNoteNumberInTx` over the fake db's counter.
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

import { Logger } from '@nestjs/common';
import { PaymentService } from './payment.service';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const RESTAURANT = {
  id: 'r-1',
  timezone: 'Asia/Kolkata',
  settings: {
    tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 4 },
  },
};

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'paid',
  status: 'completed',
  balanceDue: 0,
  invoiceNumber: 'INV/2026-27/0007',
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
  ...overrides,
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

const rzpPayment = () =>
  cashPayment({
    id: 'p-rzp',
    method: 'upi',
    gateway: 'razorpay',
    gatewayType: 'razorpay',
    gatewayPaymentId: 'pay_rzp_1',
  });

function setup(
  seed: { orders?: any[]; payments?: any[]; refunds?: any[] } = {},
  razorpay?: Record<string, jest.Mock>,
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [seedOrder()],
    payments: seed.payments ?? [cashPayment()],
    refunds: seed.refunds ?? [],
    restaurants: [RESTAURANT],
  });
  const drawer = {
    recordTransaction: jest.fn().mockResolvedValue(true),
    hasOpenSession: jest.fn().mockResolvedValue(true),
    usesDrawers: jest.fn().mockResolvedValue(true),
  };
  const rzp = razorpay ?? {
    findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
    createRefundForBusiness: jest
      .fn()
      .mockResolvedValue({ id: 'rfnd_1', status: 'processed' }),
  };
  const service = new PaymentService(
    db.client,
    { generateInvoiceNumberInTx: jest.fn().mockResolvedValue(null) } as never,
    drawer as never,
    rzp as never,
  );
  return { db, service, drawer, rzp };
}

let seq = 0;
const cashRefund = (amount = 40, idempotencyKey = `cn-key-${++seq}`) =>
  ({
    amount,
    reason: 'cold food',
    refundMethod: 'cash',
    idempotencyKey,
  }) as const;

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('refund credit-note numbers (CGST Rule 53)', () => {
  it('a cash refund on an invoiced order gets the next credit-note number, stored everywhere', async () => {
    const { db, service } = setup();
    await service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(40));

    const refund = db.refunds[0];
    expect(refund.creditNoteNumber).toMatch(/^INV\d{4}\/C000001$/);
    expect(refund.creditNoteFinancialYear).toMatch(/^\d{4}-\d{2}$/);
    // The FY of the note is the refund date's, in the business zone.
    expect(refund.creditNoteNumber.slice(3, 7)).toBe(
      refund.creditNoteFinancialYear.slice(2, 4) +
        refund.creditNoteFinancialYear.slice(5, 7),
    );
    expect(db.payments[0].refunds[0]).toMatchObject({
      creditNoteNumber: refund.creditNoteNumber,
    });
    const audit = db.auditLogs.find((a) => a.action === 'payment.refund');
    expect(audit.details).toMatchObject({
      creditNoteNumber: refund.creditNoteNumber,
      invoiceNumber: 'INV/2026-27/0007',
    });
    expect(db.noteCounters).toHaveLength(1);
    expect(db.noteCounters[0]).toMatchObject({
      kind: 'credit_note',
      lastNumber: 1,
    });
  });

  it('a second refund gets the next number in the same series', async () => {
    const { db, service } = setup();
    await service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(30));
    await service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(30));
    expect(db.refunds.map((r) => r.creditNoteNumber.slice(-7))).toEqual([
      'C000001',
      'C000002',
    ]);
  });

  it('an idempotent replay of the same refund allocates nothing', async () => {
    const { db, service } = setup();
    const req = cashRefund(40, 'cn-replay-0001');
    await service.processRefund('r-1', 'p-1', 'mgr-1', req);
    const replay = await service.processRefund('r-1', 'p-1', 'mgr-1', req);
    expect(replay).toMatchObject({ idempotentReplay: true });
    expect(db.refunds).toHaveLength(1);
    expect(db.noteCounters[0].lastNumber).toBe(1);
  });

  it('a refund that rolls back leaves no gap: the counter rolls back with it', async () => {
    const { db, service, drawer } = setup();
    drawer.recordTransaction.mockRejectedValueOnce(new Error('drawer down'));
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(40)),
    ).rejects.toThrow('drawer down');
    expect(db.refunds).toHaveLength(0);
    expect(db.noteCounters).toHaveLength(0);

    await service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(40));
    expect(db.refunds[0].creditNoteNumber).toMatch(/C000001$/);
  });

  it('an order with no invoice number gets no credit-note number', async () => {
    const { db, service } = setup({
      orders: [seedOrder({ invoiceNumber: null })],
    });
    await service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(40));
    expect(db.refunds[0].creditNoteNumber ?? null).toBeNull();
    expect(db.payments[0].refunds[0].creditNoteNumber).toBeUndefined();
    expect(db.noteCounters).toHaveLength(0);
  });

  it('a gateway refund is numbered once, when it completes, not while pending', async () => {
    const rzp = {
      findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
      createRefundForBusiness: jest.fn(),
    };
    const { db, service } = setup({ payments: [rzpPayment()] }, rzp);
    rzp.createRefundForBusiness.mockImplementation(async () => {
      expect(db.refunds[0]).toMatchObject({ status: 'pending' });
      expect(db.refunds[0].creditNoteNumber ?? null).toBeNull();
      expect(db.noteCounters).toHaveLength(0);
      return { id: 'rfnd_1', status: 'processed' };
    });
    await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 40,
      reason: 'cold food',
      refundMethod: 'upi',
      idempotencyKey: 'cn-gw-0001',
    });
    expect(db.refunds[0]).toMatchObject({ status: 'completed' });
    expect(db.refunds[0].creditNoteNumber).toMatch(/C000001$/);
    expect(db.payments[0].refunds[0].creditNoteNumber).toBe(
      db.refunds[0].creditNoteNumber,
    );

    // The reconciler finding nothing pending issues nothing more.
    await service.reconcilePendingRefunds();
    expect(db.noteCounters[0].lastNumber).toBe(1);
  });

  it('the credit note date is the refund row date, on both paths', async () => {
    const { db, service } = setup();
    await service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(40));
    expect(db.refunds[0].refundedAt.toISOString()).toBe(
      db.payments[0].refunds[0].refundedAt,
    );

    const gw = setup({ payments: [rzpPayment()] });
    await gw.service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 40,
      reason: 'x',
      refundMethod: 'upi',
      idempotencyKey: 'cn-gw-date-0001',
    });
    expect(gw.db.refunds[0].refundedAt.toISOString()).toBe(
      gw.db.payments[0].refunds[0].refundedAt,
    );
  });

  it('a refund that only returns a gateway surplus gets no number', async () => {
    const { db, service } = setup({
      payments: [
        cashPayment({
          amount: 140,
          settlementInfo: { excessAmount: 40, refundRequired: true },
        }),
      ],
    });
    await service.processRefund('r-1', 'p-1', 'mgr-1', cashRefund(40));
    expect(db.refunds[0].creditNoteAmount).toBe(0);
    expect(db.refunds[0].creditNoteNumber ?? null).toBeNull();
    expect(db.noteCounters).toHaveLength(0);
  });

  it('outcome unknown, then the reconciler finishes it: exactly one number, and a replay adds none', async () => {
    const rzp = {
      findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
      createRefundForBusiness: jest
        .fn()
        .mockRejectedValue(new Error('socket hang up')),
    };
    const { db, service } = setup({ payments: [rzpPayment()] }, rzp);
    const req = {
      amount: 40,
      reason: 'x',
      refundMethod: 'upi' as const,
      idempotencyKey: 'cn-gw-resume-0001',
    };
    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', req),
    ).rejects.toMatchObject({ response: { code: 'GATEWAY_REFUND_PENDING' } });
    expect(db.refunds[0]).toMatchObject({ status: 'pending' });
    expect(db.noteCounters).toHaveLength(0);

    // The lease runs out; the gateway now reports the refund as processed.
    db.refunds[0].resumeLeaseUntil = new Date(0);
    rzp.findRefundByKeyForBusiness.mockResolvedValue({
      id: 'rfnd_1',
      status: 'processed',
    });
    await expect(service.reconcilePendingRefunds()).resolves.toMatchObject({
      completed: 1,
    });
    expect(db.refunds[0]).toMatchObject({ status: 'completed' });
    expect(db.refunds[0].creditNoteNumber).toMatch(/C000001$/);
    expect(db.payments[0].refunds[0].creditNoteNumber).toBe(
      db.refunds[0].creditNoteNumber,
    );

    // Second reconciler run and a replay of the original request: nothing new.
    await service.reconcilePendingRefunds();
    const replay = await service.processRefund('r-1', 'p-rzp', 'mgr-1', req);
    expect(replay).toMatchObject({ idempotentReplay: true });
    expect(db.noteCounters[0].lastNumber).toBe(1);
    expect(db.payments[0].refunds).toHaveLength(1);
  });

  it('a row finalised by someone else while we waited for the lock issues nothing', async () => {
    const rzp = {
      findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
      createRefundForBusiness: jest.fn(),
    };
    const { db, service } = setup({ payments: [rzpPayment()] }, rzp);
    rzp.createRefundForBusiness.mockImplementation(async () => {
      // Another finisher commits the flip before our finish transaction
      // gets the payment lock.
      db.onLock('payments', () => {
        db.refunds[0].status = 'completed';
      });
      return { id: 'rfnd_1', status: 'processed' };
    });
    await service.processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 40,
      reason: 'x',
      refundMethod: 'upi',
      idempotencyKey: 'cn-gw-raced-0001',
    });
    expect(db.noteCounters).toHaveLength(0);
    expect(db.payments[0].refunds).toHaveLength(0);
  });

  it('a gateway finish that rolls back leaves no gap', async () => {
    const { db, service } = setup({ payments: [rzpPayment()] });
    const spy = jest
      .spyOn(service as any, 'settleRefundPromotionsTx')
      .mockRejectedValueOnce(new Error('loyalty down'));
    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 40,
        reason: 'x',
        refundMethod: 'upi',
        idempotencyKey: 'cn-gw-rollback-0001',
      }),
    ).rejects.toThrow('loyalty down');
    expect(db.refunds[0]).toMatchObject({ status: 'pending' });
    expect(db.noteCounters).toHaveLength(0);
    spy.mockRestore();

    db.refunds[0].resumeLeaseUntil = new Date(0);
    await service.reconcilePendingRefunds();
    expect(db.refunds[0]).toMatchObject({ status: 'completed' });
    expect(db.refunds[0].creditNoteNumber).toMatch(/C000001$/);
  });

  it('a refused gateway refund gets no number', async () => {
    const rzp = {
      findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
      createRefundForBusiness: jest
        .fn()
        .mockResolvedValue({ id: 'rfnd_x', status: 'failed' }),
    };
    const { db, service } = setup({ payments: [rzpPayment()] }, rzp);
    await expect(
      service.processRefund('r-1', 'p-rzp', 'mgr-1', {
        amount: 40,
        reason: 'x',
        refundMethod: 'upi',
        idempotencyKey: 'cn-gw-0002',
      }),
    ).rejects.toMatchObject({ response: { code: 'GATEWAY_REFUND_FAILED' } });
    expect(db.refunds[0]).toMatchObject({ status: 'failed' });
    expect(db.refunds[0].creditNoteNumber ?? null).toBeNull();
    expect(db.noteCounters).toHaveLength(0);
  });
});
