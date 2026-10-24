// Same barrel stubs as payment.service.spec.ts so PaymentService loads alone.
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
  ...jest.requireActual('src/lib/common/utils/finance-range.util'),
  ...jest.requireActual('src/lib/common/utils/date.util'),
  generatePaymentNumber: () => 'PAY-TEST',
  generateReceiptNumber: () => 'RCPT-TEST',
}));

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { PaymentService } from './payment.service';
import {
  createFakeMoneyDb,
  netHeld,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

/** A fresh client idempotency key per refund request. */
let rkSeq = 0;
const rk = () => `refund-key-${++rkSeq}`;

/**
 * State-based money-path tests (in-memory db with real transaction rollback,
 * the idempotency unique constraint and a hookable row lock) for:
 *  - staff confirm / reject of a customer self-reported payment (B2, B3, M3)
 *  - createPayment re-validating under the order lock (B2) and superseding an
 *    open self-report when it settles the order (B3b)
 *  - pending rows never counting as paid (B4)
 */

const SELF_KEY = 'self-report:o-1';

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: 100,
  pricing: { subtotal: 90, taxRate: 0.1, taxAmount: 10, total: 100 },
  ...overrides,
});

const seedSelfReport = (overrides: Record<string, unknown> = {}) => ({
  id: 'p-self',
  businessId: 'r-1',
  orderId: 'o-1',
  orderNumber: 'ORD-1',
  paymentNumber: 'PAY-SELF',
  amount: 100,
  method: 'upi',
  status: 'pending',
  gatewayTransactionId: 'UTR-1',
  idempotencyKey: SELF_KEY,
  ...overrides,
});

const serviceFor = (db: FakeMoneyDb) =>
  new PaymentService(
    db.client,
    {
      generateInvoiceNumber: jest.fn().mockRejectedValue(new Error('off')),
    } as never,
    {
      recordTransaction: jest.fn(),
      hasOpenSession: jest.fn().mockResolvedValue(false),
      usesDrawers: jest.fn().mockResolvedValue(false),
    } as never,
  );

const order = (db: FakeMoneyDb) => db.orders.find((o) => o.id === 'o-1');
const payment = (db: FakeMoneyDb, id: string) =>
  db.payments.find((p) => p.id === id);
const seenAt = (db: FakeMoneyDb, id = 'p-self') =>
  (payment(db, id).updatedAt as Date).toISOString();

describe('confirmSelfReportedPayment', () => {
  it('settles the order and completes the report atomically', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });

    const result = await serviceFor(db).confirmSelfReportedPayment(
      'r-1',
      'p-self',
      'staff-1',
      seenAt(db),
    );

    expect(result.orderPaymentStatus).toBe('paid');
    expect(order(db)).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(payment(db, 'p-self')).toMatchObject({
      status: 'completed',
      processedBy: 'staff-1',
    });
    expect(netHeld(db, 'o-1')).toBe(100);
    expect(db.locks).toBe(1);
    expect(db.auditLogs.map((a) => a.action)).toEqual([
      'payment.self_report_confirm',
    ]);
  });

  it('marks the sales rollup in the same transaction (BE-ANA-10)', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });
    await serviceFor(db).confirmSelfReportedPayment(
      'r-1',
      'p-self',
      'staff-1',
      seenAt(db),
    );
    expect(db.rollupMarks.at(-1)).toEqual(
      expect.arrayContaining(['r-1', 'o-1']),
    );
  });

  it('stale read: a payment that commits while confirm waits for the lock is not double-applied', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });
    // Confirm read the order as pending/100 before its transaction. While it
    // waits for the row lock, a gateway payment settles the order in full.
    db.onLock('orders', () => {
      Object.assign(order(db), { paymentStatus: 'paid', balanceDue: 0 });
      db.payments.push({
        id: 'p-gateway',
        businessId: 'r-1',
        orderId: 'o-1',
        amount: 100,
        status: 'completed',
        refunds: [],
        deletedAt: null,
      });
    });

    await expect(
      serviceFor(db).confirmSelfReportedPayment(
        'r-1',
        'p-self',
        'staff-1',
        seenAt(db),
      ),
    ).rejects.toThrow('Order is already fully paid');

    expect(payment(db, 'p-self').status).toBe('pending');
    expect(netHeld(db, 'o-1')).toBe(100); // never 200
    expect(db.auditLogs).toHaveLength(0);
  });

  it('stale read: rejects when the locked balance is now smaller than the report', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });
    db.onLock('orders', () =>
      Object.assign(order(db), { paymentStatus: 'partial', balanceDue: 40 }),
    );

    await expect(
      serviceFor(db).confirmSelfReportedPayment(
        'r-1',
        'p-self',
        'staff-1',
        seenAt(db),
      ),
    ).rejects.toThrow(BadRequestException);
    expect(order(db).balanceDue).toBe(40);
    expect(payment(db, 'p-self').status).toBe('pending');
  });

  it('two confirms of the same report apply the money once', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder({ balanceDue: 300, pricing: { total: 300 } })],
      payments: [seedSelfReport()],
    });
    const at = seenAt(db);
    const service = serviceFor(db);

    await service.confirmSelfReportedPayment('r-1', 'p-self', 'staff-1', at);
    await expect(
      service.confirmSelfReportedPayment('r-1', 'p-self', 'staff-2', at),
    ).rejects.toThrow(BadRequestException);

    expect(order(db)).toMatchObject({
      balanceDue: 200,
      paymentStatus: 'partial',
    });
    expect(netHeld(db, 'o-1')).toBe(100);
  });

  it('pins the version staff saw: a customer edit in between is refused with 409', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });
    const staffSaw = seenAt(db);
    // Customer re-submits with a different reference after staff looked.
    payment(db, 'p-self').gatewayTransactionId = 'UTR-OTHER';
    payment(db, 'p-self').updatedAt = new Date(Date.now() + 60_000);

    await expect(
      serviceFor(db).confirmSelfReportedPayment(
        'r-1',
        'p-self',
        'staff-1',
        staffSaw,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(order(db).paymentStatus).toBe('pending');
    expect(payment(db, 'p-self').status).toBe('pending');
  });

  it('only acts on self-reports, scoped to the business', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [
        seedSelfReport(),
        seedSelfReport({ id: 'p-gw', idempotencyKey: 'razorpay:pay_1' }),
      ],
    });
    const service = serviceFor(db);

    await expect(
      service.confirmSelfReportedPayment('r-2', 'p-self', 's', seenAt(db)),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.confirmSelfReportedPayment(
        'r-1',
        'p-gw',
        's',
        seenAt(db, 'p-gw'),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('rejectSelfReportedPayment', () => {
  it('cancels the report, frees the key, leaves the order alone and audits', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });

    await serviceFor(db).rejectSelfReportedPayment(
      'r-1',
      'p-self',
      'mgr-1',
      seenAt(db),
      'No UTR match in bank statement',
    );

    const row = payment(db, 'p-self');
    expect(row.status).toBe('cancelled');
    expect(row.idempotencyKey).not.toBe(SELF_KEY);
    expect(row.settlementInfo).toMatchObject({
      closedReason: 'rejected',
      rejectedBy: 'mgr-1',
    });
    expect(order(db)).toMatchObject({
      paymentStatus: 'pending',
      balanceDue: 100,
    });
    expect(db.auditLogs[0]).toMatchObject({
      action: 'payment.self_report_reject',
      userId: 'mgr-1',
      businessId: 'r-1',
    });
  });

  it('refuses when the report changed since staff saw it', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });
    await expect(
      serviceFor(db).rejectSelfReportedPayment(
        'r-1',
        'p-self',
        'mgr-1',
        '2020-01-01T00:00:00.000Z',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(payment(db, 'p-self').status).toBe('pending');
  });
});

describe('createPayment under the order lock', () => {
  const dto = (amount: number) => ({
    orderId: 'o-1',
    amount,
    method: 'card' as const,
    idempotencyKey: `idem-${amount}`,
  });

  it('stale read: re-validates the balance after taking the lock', async () => {
    const db = createFakeMoneyDb({ orders: [seedOrder()] });
    // Pre-check sees 100 due; by the time we hold the lock 70 has been paid.
    db.onLock('orders', () =>
      Object.assign(order(db), { paymentStatus: 'partial', balanceDue: 30 }),
    );

    await expect(
      serviceFor(db).createPayment('r-1', 'staff-1', dto(50)),
    ).rejects.toThrow('exceeds balance due (30)');
    expect(db.payments).toHaveLength(0);
    expect(order(db).balanceDue).toBe(30);
  });

  it('computes the new balance from the locked row, not the pre-read', async () => {
    const db = createFakeMoneyDb({ orders: [seedOrder()] });
    db.onLock('orders', () =>
      Object.assign(order(db), { paymentStatus: 'partial', balanceDue: 60 }),
    );

    const result = await serviceFor(db).createPayment(
      'r-1',
      'staff-1',
      dto(60),
    );

    expect(result.orderPaymentStatus).toBe('paid');
    expect(order(db)).toMatchObject({ balanceDue: 0, paymentStatus: 'paid' });
  });

  it('supersedes an open self-report when it fully settles the order', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });

    await serviceFor(db).createPayment('r-1', 'staff-1', dto(100));

    const report = payment(db, 'p-self');
    expect(report.status).toBe('cancelled');
    expect(report.idempotencyKey).not.toBe(SELF_KEY);
    expect(report.settlementInfo).toMatchObject({ closedReason: 'superseded' });
    expect(netHeld(db, 'o-1')).toBe(100);
  });

  it('leaves the self-report open on a partial payment', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });

    await serviceFor(db).createPayment('r-1', 'staff-1', dto(40));

    expect(payment(db, 'p-self').status).toBe('pending');
  });
});

describe('pending rows are not money held', () => {
  it('getPaymentsByOrder totals settled rows only, net of refunds', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [
        seedSelfReport({ amount: 100 }),
        {
          id: 'p-card',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 60,
          status: 'partially_refunded',
          refunds: [{ amount: 10 }],
        },
        {
          id: 'p-x',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 25,
          status: 'cancelled',
        },
      ],
    });

    const { totalPaid } = await serviceFor(db).getPaymentsByOrder('r-1', 'o-1');
    expect(totalPaid).toBe(50);
  });

  it('processRefund refuses to refund a pending self-report', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder()],
      payments: [seedSelfReport()],
    });

    await expect(
      serviceFor(db).processRefund('r-1', 'p-self', 'mgr-1', {
        amount: 10,
        idempotencyKey: rk(),
        refundMethod: 'upi',
      }),
    ).rejects.toThrow('Cannot refund a payment with status "pending"');
    expect(db.refunds).toHaveLength(0);
  });

  it('processRefund ignores pending rows (and other tenants) when re-deriving the order', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [
        {
          id: 'p-card',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 100,
          status: 'completed',
          method: 'card',
        },
        // A stale pending report must not prop the order up as "paid".
        seedSelfReport({ amount: 100 }),
        // A row under another tenant with the same orderId must be ignored.
        {
          id: 'p-foreign',
          businessId: 'r-2',
          orderId: 'o-1',
          amount: 100,
          status: 'completed',
        },
      ],
    });

    // Refund the whole card payment. If the pending report or the foreign row
    // were counted, the order would read partially_refunded, not refunded.
    await serviceFor(db).processRefund('r-1', 'p-card', 'mgr-1', {
      amount: 100,
      idempotencyKey: rk(),
      refundMethod: 'card',
    });

    // A refund never re-opens the balance (product rule).
    expect(order(db)).toMatchObject({
      paymentStatus: 'refunded',
      balanceDue: 0,
    });
  });

  it('processRefund locks the order before the payment', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [
        {
          id: 'p-card',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 100,
          status: 'completed',
          method: 'card',
        },
      ],
    });

    await serviceFor(db).processRefund('r-1', 'p-card', 'mgr-1', {
      amount: 10,
      idempotencyKey: rk(),
      refundMethod: 'card',
    });

    expect(db.lockLog).toEqual(['orders', 'payments']);
  });

  it('refund vs createPayment: a payment committed while the refund waits for the order lock is not overwritten', async () => {
    // Total 150: card 100 paid, 50 due. Staff refund 40 on the card while a
    // cashier takes the last 50 in cash.
    const db = createFakeMoneyDb({
      orders: [
        seedOrder({
          paymentStatus: 'partial',
          balanceDue: 50,
          pricing: { total: 150 },
        }),
      ],
      payments: [
        {
          id: 'p-card',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 100,
          status: 'completed',
          method: 'card',
        },
      ],
    });
    db.onLock('orders', () => {
      // The concurrent createPayment commits first.
      db.payments.push({
        id: 'p-cash',
        businessId: 'r-1',
        orderId: 'o-1',
        amount: 50,
        status: 'completed',
        method: 'cash',
        refunds: [],
        deletedAt: null,
      });
      Object.assign(order(db), { paymentStatus: 'paid', balanceDue: 0 });
    });

    await serviceFor(db).processRefund('r-1', 'p-card', 'mgr-1', {
      amount: 40,
      idempotencyKey: rk(),
      refundMethod: 'card',
    });

    // Held: 100 − 40 + 50 = 110. Gross paid 150 of 150, so nothing is due
    // (a refund never re-opens the balance). Had the concurrent cash payment
    // been overwritten, gross would be 100 and 50 would show as due.
    expect(netHeld(db, 'o-1')).toBe(110);
    expect(order(db)).toMatchObject({
      paymentStatus: 'partially_refunded',
      balanceDue: 0,
    });
  });

  it('two refunds on sibling payments of one order both count', async () => {
    const db = createFakeMoneyDb({
      orders: [
        seedOrder({
          paymentStatus: 'paid',
          balanceDue: 0,
          pricing: { total: 200 },
        }),
      ],
      payments: [
        {
          id: 'p-a',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 100,
          status: 'completed',
          method: 'card',
        },
        {
          id: 'p-b',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 100,
          status: 'completed',
          method: 'upi',
        },
      ],
    });
    // The other refund (30 on p-b) commits while ours waits for the lock.
    db.onLock('orders', () => {
      const b = db.payments.find((p) => p.id === 'p-b');
      Object.assign(b, {
        status: 'partially_refunded',
        refunds: [{ amount: 30 }],
      });
      Object.assign(order(db), { paymentStatus: 'partial', balanceDue: 30 });
    });

    await serviceFor(db).processRefund('r-1', 'p-a', 'mgr-1', {
      amount: 20,
      idempotencyKey: rk(),
      refundMethod: 'card',
    });

    // Both refunds count towards money held (200 − 30 − 20), and neither
    // re-opens the balance.
    expect(netHeld(db, 'o-1')).toBe(150);
    expect(order(db)).toMatchObject({
      paymentStatus: 'partially_refunded',
      balanceDue: 0,
    });
  });

  it('refunding a flagged gateway overpayment does not re-open the balance', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [
        {
          id: 'p-rzp',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 130, // 30 over the total, flagged for refund
          status: 'completed',
          method: 'upi',
          settlementInfo: { excessAmount: 30, refundRequired: true },
        },
      ],
    });

    await serviceFor(db).processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 30,
      idempotencyKey: rk(),
      refundMethod: 'upi',
    });

    expect(order(db)).toMatchObject({ paymentStatus: 'paid', balanceDue: 0 });
    expect(netHeld(db, 'o-1')).toBe(100);
    // The staff "Refund ₹X" badge clears once the excess is refunded.
    expect(payment(db, 'p-rzp').settlementInfo).toMatchObject({
      refundRequired: false,
      excessRefundedAmount: 30,
    });
  });

  it('a partial refund of the excess keeps the flag up', async () => {
    const db = createFakeMoneyDb({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [
        {
          id: 'p-rzp',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 130,
          status: 'completed',
          method: 'upi',
          settlementInfo: { excessAmount: 30, refundRequired: true },
        },
      ],
    });

    await serviceFor(db).processRefund('r-1', 'p-rzp', 'mgr-1', {
      amount: 10,
      idempotencyKey: rk(),
      refundMethod: 'upi',
    });

    expect(payment(db, 'p-rzp').settlementInfo).toMatchObject({
      refundRequired: true,
      excessRefundedAmount: 10,
    });
  });
});

describe('getPaymentSummary', () => {
  it('buckets methods outside PAYMENT_METHODS (e.g. dodo, raw gateway names) as other instead of crashing', async () => {
    const at = new Date();
    const db = createFakeMoneyDb({
      restaurants: [{ id: 'r-1', timezone: 'Asia/Kolkata', currency: 'INR' }],
      payments: [
        {
          id: 'a',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 10,
          status: 'completed',
          method: 'dodo',
          createdAt: at,
        },
        {
          id: 'b',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 20,
          status: 'completed',
          method: 'netbanking',
          createdAt: at,
        },
        {
          id: 'c',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 5,
          status: 'completed',
          method: 'upi',
          createdAt: at,
        },
      ],
    });

    const { summary } = await serviceFor(db).getPaymentSummary('r-1');

    expect(summary.byMethod.other).toMatchObject({
      count: 2,
      gross: 30,
      net: 30,
      amount: 30,
    });
    expect(summary.byMethod.upi).toMatchObject({ count: 1, gross: 5, net: 5 });
    expect(summary.netAmount).toBe(35);
    expect(summary.totalAmount).toBe(35);
  });
});
