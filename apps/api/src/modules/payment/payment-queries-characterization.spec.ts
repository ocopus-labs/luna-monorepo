/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- fake-db rows and jest mock args are untyped */
// CH-13: characterisation of the payment reads and the void branches the
// full API suite never reached, before they move into payment/queries/ and
// payment/records/:
//  - the list: own shift (open clock-in, else the business day; no member
//    is a 400), masking, self-report and reference columns, status counts;
//  - the export: 413 above the cap, pages after a cursor, Net 0 for money
//    never received, the business currency for a row without one;
//  - the summary window: from/to, date, rolling period, today;
//  - by order / by id with and without contact, the receipt, the preview;
//  - soft delete: pending, the app's payment, money still held, RX-31
//    receipts on account (voided ones don't count), no customer.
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
const lockCustomerForCredit = jest.fn();
jest.mock('src/lib/receivables', () => ({
  ...jest.requireActual('src/lib/receivables'),
  lockCustomerForCredit: (...a: unknown[]) => lockCustomerForCredit(...a),
}));

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { FINANCE_EXPORT_MAX_ROWS } from '@ocopus/domain';
import { PaymentService } from './payment.service';
import {
  opsDb,
  opsOrder,
  opsPayment,
  opsService,
} from '../../../test/helpers/payment-ops-fixtures';

beforeEach(() =>
  lockCustomerForCredit.mockReset().mockResolvedValue(undefined),
);

describe('getPayments (CH-13)', () => {
  const rows = () => [
    opsPayment({
      processedBy: 'u-1',
      customerInfo: { name: '  Asha Rao  ', phone: '98' },
      receipt: { transactionReference: 'TXN-1' },
      gatewayPaymentId: 'pay_1',
      idempotencyKey: 'self-report:o-1',
      status: 'pending',
      tipAmount: 5,
      createdAt: new Date(),
    }),
    opsPayment({
      id: 'p-2',
      processedBy: 'u-2',
      status: 'weird',
      customerInfo: null,
      receipt: null,
      createdAt: new Date(),
    }),
  ];

  it('own shift with an open clock-in: the caller’s rows, masked', async () => {
    const clockInAt = new Date(Date.now() - 3600_000);
    const db = opsDb(
      { payments: rows() },
      {
        shifts: [
          { businessId: 'r-1', userId: 'u-1', status: 'active', clockInAt },
        ],
      },
    );
    const { service } = opsService(db);
    const r = await service.getPayments('r-1', {
      scope: 'own_shift',
      actorId: 'u-1',
    });
    expect(r.window).toEqual({ start: clockInAt, end: null, source: 'shift' });
    expect(r.scope).toBe('own_shift');
    expect(r.payments).toHaveLength(1);
    expect(r.payments[0]).toMatchObject({
      customerName: 'A. R.',
      gatewayPaymentId: null,
      transactionReference: null,
      selfReport: true,
      tipAmount: 5,
      refundedAmount: 0,
    });
    expect(r.counts).toMatchObject({ all: 1, pending: 1 });
  });

  // CH-FX3 bug 6: `limit || 50` read 0 as "the default".
  it.each([
    [0, 1],
    [undefined, 50],
    [null, 50],
  ])('limit %p lists %p rows (CH-FX3)', async (limit, take) => {
    const db = opsDb({ payments: rows() });
    const findMany = jest.spyOn(db.client.payment, 'findMany');
    const { service } = opsService(db);
    await service.getPayments('r-1', { limit });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take, skip: 0 }),
    );
  });

  it('explicit null options read as no filters (CH-13 facade, documented in CH-FX3)', async () => {
    const db = opsDb({ payments: rows() });
    const { service } = opsService(db);
    const r = await service.getPayments('r-1', null!);
    expect(r.total).toBe(2);
  });

  it('own shift without a clock-in: the business day; no member: 400', async () => {
    const db = opsDb({ payments: rows() });
    const { service } = opsService(db);
    const r = await service.getPayments('r-1', {
      scope: 'own_shift',
      actorId: 'u-2',
    });
    expect(r.window?.source).toBe('business_day');
    expect(r.window?.end).toBeInstanceOf(Date);
    await expect(
      service.getPayments('r-1', { scope: 'own_shift' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('the full list: names and references shown, unknown statuses counted in all only', async () => {
    const db = opsDb({ payments: rows() });
    const { service } = opsService(db);
    const r = await service.getPayments('r-1');
    expect(r).not.toHaveProperty('scope');
    expect(r).not.toHaveProperty('window');
    expect(r.currency).toBe('INR');
    expect(r.total).toBe(2);
    expect(r.counts).toEqual({
      all: 2,
      pending: 1,
      completed: 0,
      failed: 0,
      refunded: 0,
      partially_refunded: 0,
      cancelled: 0,
    });
    const [a, b] = r.payments;
    expect(a).toMatchObject({
      customerName: 'Asha Rao',
      gatewayPaymentId: 'pay_1',
      transactionReference: 'TXN-1',
    });
    expect(b).toMatchObject({
      customerName: null,
      transactionReference: null,
      selfReport: false,
      gateway: null,
      processedBy: null,
      processedAt: null,
    });
  });

  it('method, status and range narrow the rows; counts ignore the status', async () => {
    const db = opsDb({
      payments: [
        opsPayment({ createdAt: new Date('2026-10-20T06:00:00.000Z') }),
        opsPayment({
          id: 'p-2',
          method: 'card',
          createdAt: new Date('2026-10-20T06:00:00.000Z'),
        }),
        opsPayment({
          id: 'p-3',
          status: 'failed',
          createdAt: new Date('2026-10-20T06:00:00.000Z'),
        }),
        opsPayment({
          id: 'p-4',
          createdAt: new Date('2026-09-01T06:00:00.000Z'),
        }),
      ],
    });
    const { service } = opsService(db);
    const r = await service.getPayments('r-1', {
      method: 'cash',
      status: 'completed',
      from: '2026-10-20',
      to: '2026-10-20',
    });
    expect(r.payments.map((p) => p.id)).toEqual(['p-1']);
    expect(r.counts).toMatchObject({ all: 2, completed: 1, failed: 1 });
  });

  it('who took it, by name (none: null); no refund figures: zeros', async () => {
    const db = opsDb({
      payments: [
        opsPayment({
          processor: { id: 'u-1', name: 'Asha' },
          createdAt: new Date(),
        }),
        opsPayment({
          id: 'p-2',
          processor: { id: 'u-2', name: null },
          createdAt: new Date(),
        }),
      ],
    });
    const { service } = opsService(db);
    (service as any).refundFigures = () => Promise.resolve(new Map());
    const r = await service.getPayments('r-1');
    expect(r.payments.map((p) => p.processedBy)).toEqual([
      { id: 'u-1', name: 'Asha' },
      { id: 'u-2', name: null },
    ]);
    expect(r.payments[0]).toMatchObject({
      refundedAmount: 0,
      pendingRefundAmount: 0,
      refundableAmount: 0,
    });
  });

  it('maskName keeps three initials and refuses blanks', () => {
    expect(PaymentService.maskName('a b c d')).toBe('A. B. C.');
    expect(PaymentService.maskName('   ')).toBeNull();
    expect(PaymentService.maskName(7)).toBeNull();
  });
});

describe('exportPayments (CH-13)', () => {
  it('above the cap: 413 EXPORT_TOO_LARGE, no page read', async () => {
    const db = opsDb();
    const { service } = opsService(db);
    db.client.payment.count = () =>
      Promise.resolve(FINANCE_EXPORT_MAX_ROWS + 1);
    const page = jest.fn();
    db.client.payment.findMany = page;
    const err = await service
      .exportPayments('r-1', {})
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PayloadTooLargeException);
    expect((err as PayloadTooLargeException).getResponse()).toMatchObject({
      code: 'EXPORT_TOO_LARGE',
      details: {
        limit: FINANCE_EXPORT_MAX_ROWS,
        rows: FINANCE_EXPORT_MAX_ROWS + 1,
      },
    });
    expect(page).not.toHaveBeenCalled();
  });

  it('reads pages of 1000 after the last id; Net 0 for money not received', async () => {
    const all = Array.from({ length: 1001 }, (_, i) =>
      opsPayment({
        id: `p-${i}`,
        status: i === 1000 ? 'failed' : 'completed',
        currency: i === 0 ? '' : 'INR',
        tipAmount: 2,
        customerInfo: i === 0 ? { name: 'Asha' } : null,
        order: i === 0 ? { orderType: 'dine_in' } : null,
      }),
    );
    const db = opsDb({ payments: all });
    const { service } = opsService(db);
    const calls: unknown[] = [];
    db.client.payment.findMany = (args: any) => {
      calls.push({ take: args.take, skip: args.skip, cursor: args.cursor });
      const start = args.cursor
        ? all.findIndex((p) => p.id === args.cursor.id) + args.skip
        : 0;
      return Promise.resolve(all.slice(start, start + args.take));
    };
    const r = await service.exportPayments('r-1', {
      method: 'cash',
      status: 'completed',
    });
    expect(calls).toEqual([
      { take: 1000, skip: undefined, cursor: undefined },
      { take: 1000, skip: 1, cursor: { id: 'p-999' } },
    ]);
    expect(r.rows).toHaveLength(1001);
    expect(r.range).toBeNull();
    expect(r.rows[0]).toMatchObject({
      customerName: 'Asha',
      orderType: 'dine_in',
      currency: 'INR',
      amount: 40,
      tipAmount: 2,
      netAmount: 40,
    });
    expect(r.rows[1000]).toMatchObject({
      customerName: '',
      orderType: null,
      tipAmount: 0,
      netAmount: 0,
    });
  });
});

describe('exportPayments refunds (CH-13)', () => {
  it('a completed refund lowers Net; no figures for a row counts as none', async () => {
    const db = opsDb({
      payments: [
        opsPayment({ amount: 40 }),
        opsPayment({ id: 'p-2', amount: 10 }),
      ],
    });
    const { service } = opsService(db);
    (service as any).refundFigures = (
      _b: string,
      rows: Array<{ id: string }>,
    ) =>
      Promise.resolve(
        new Map(
          rows
            .filter((p) => p.id === 'p-1')
            .map((p) => [p.id, { refundedAmount: 15.5 }]),
        ),
      );
    const r = await service.exportPayments('r-1', {
      from: '2026-10-20',
      to: '2026-10-20',
    });
    expect(r.range).not.toBeNull();
    expect(r.rows.map((x) => [x.refundedAmount, x.netAmount])).toEqual([
      [15.5, 24.5],
      [0, 10],
    ]);
  });
});

describe('summaryRange (CH-13)', () => {
  const now = new Date('2026-10-20T06:00:00.000Z');
  it.each([
    [{ from: '2026-10-01', to: '2026-10-05' }, '2026-10-01', '2026-10-05'],
    [{ date: '2026-10-03' }, '2026-10-03', '2026-10-03'],
    [{ period: 'today' }, '2026-10-20', '2026-10-20'],
    [{}, '2026-10-20', '2026-10-20'],
  ])('%j → %s … %s', (query, from, to) => {
    const r = PaymentService.summaryRange(query, 'Asia/Kolkata', now);
    if (from) expect(r.from).toBe(from);
    expect(r.to).toBe(to);
  });

  it('only one of from/to is a 400 (the range path, not today)', () => {
    expect(() =>
      PaymentService.summaryRange({ to: '2026-10-05' }, 'Asia/Kolkata', now),
    ).toThrow('Send both from and to as YYYY-MM-DD dates.');
  });

  it('a rolling period ends on the last whole day', () => {
    const r = PaymentService.summaryRange(
      { period: 'week' },
      'Asia/Kolkata',
      now,
    );
    expect(r.end.getTime()).toBeGreaterThan(r.start.getTime());
    expect(r.to).toBe('2026-10-20');
    // The rolling window, not today alone (as rangeForPeriod draws it).
    // CH-FX3: "week" is the last 7 days including today (14–20 Oct); it
    // used to start on the 13th (8 calendar days).
    expect(r.from).toBe('2026-10-14');
  });

  it('getPaymentSummary skips disputed UPI and other currencies', async () => {
    const db = opsDb({
      payments: [
        opsPayment({ createdAt: new Date() }),
        opsPayment({
          id: 'p-d',
          method: 'upi',
          verification: 'disputed',
          createdAt: new Date(),
        }),
        opsPayment({ id: 'p-u', currency: 'USD', createdAt: new Date() }),
        opsPayment({
          id: 'p-s',
          status: 'pending',
          idempotencyKey: 'self-report:o-1',
          createdAt: new Date(),
        }),
      ],
    });
    const { service } = opsService(db);
    const { summary } = await service.getPaymentSummary('r-1');
    expect(summary).toMatchObject({
      currency: 'INR',
      grossAmount: 40,
      settledCount: 1,
      pendingSelfReportCount: 1,
      pendingSelfReportAmount: 40,
      pendingRefundAmount: 0,
    });
  });
});

describe('payment reads (CH-13)', () => {
  const withPhone = () =>
    opsPayment({ customerInfo: { name: 'Asha', phone: '98' } });

  it('by order: contact hidden unless revealed; only settled money counts', async () => {
    const db = opsDb({
      payments: [
        withPhone(),
        opsPayment({
          id: 'p-2',
          status: 'pending',
          customerInfo: { phone: '1' },
        }),
        opsPayment({ id: 'p-3', customerInfo: null }),
      ],
    });
    const { service } = opsService(db);
    const masked = await service.getPaymentsByOrder('r-1', 'o-1');
    expect(masked.totalPaid).toBe(80);
    expect(masked.payments.map((p) => p.customerInfo)).toEqual([
      { name: 'Asha' },
      {},
      {},
    ]);
    const shown = await service.getPaymentsByOrder('r-1', 'o-1', {
      revealContact: true,
    });
    expect(shown.payments[0].customerInfo).toEqual({
      name: 'Asha',
      phone: '98',
    });
  });

  it('by id: 404 when gone; contact per the caller', async () => {
    const db = opsDb({ payments: [withPhone()] });
    const { service } = opsService(db);
    await expect(service.getPaymentById('r-1', 'nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const r = await service.getPaymentById('r-1', 'p-1');
    expect(r.payment.customerInfo).toEqual({ name: 'Asha' });
    const r2 = await service.getPaymentById('r-1', 'p-1', {
      revealContact: true,
    });
    expect(r2.payment.customerInfo).toEqual({ name: 'Asha', phone: '98' });
  });

  it('the receipt: its stored number and change, else a new number', async () => {
    const order = opsOrder({
      items: [{ name: 'Tea', quantity: 2, basePrice: 10, totalPrice: 20 }],
      pricing: { subtotal: 20, taxAmount: 1, discountAmount: 0, total: 21 },
    });
    const db = opsDb({
      orders: [order],
      payments: [
        opsPayment({ receipt: { receiptNumber: 'R-7', change: 4 } }),
        opsPayment({ id: 'p-2', receipt: null }),
      ],
    });
    const { service } = opsService(db);
    db.client.payment.findFirst = ({ where }: any) =>
      Promise.resolve(
        db.payments.find((p) => p.id === where.id)
          ? {
              ...db.payments.find((p) => p.id === where.id),
              order,
              business: { name: 'Cafe', address: null, contact: null },
            }
          : null,
      );
    const r = await service.generateReceipt('r-1', 'p-1');
    expect(r.receipt).toMatchObject({
      receiptNumber: 'R-7',
      change: 4,
      items: [{ name: 'Tea', quantity: 2, price: 10, total: 20 }],
      subtotal: 20,
      tax: 1,
      total: 21,
      amountPaid: 40,
    });
    expect(r).toMatchObject({ orderNumber: 'ORD-1', paymentNumber: 'PAY-1' });
    const r2 = await service.generateReceipt('r-1', 'p-2');
    expect(r2.receipt.receiptNumber).toMatch(/^RCP-/);
    expect(r2.receipt.change).toBeUndefined();
    await expect(service.generateReceipt('r-1', 'nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('the split preview with no split: the state only', async () => {
    const db = opsDb({
      orders: [
        opsOrder({
          items: [{ id: 'l1', name: 'Tea', quantity: 1, totalPrice: 100 }],
        }),
      ],
    });
    const { service } = opsService(db);
    const r = await service.previewSplit('r-1', { orderId: 'o-1' });
    expect(r).toMatchObject({ share: null, refusal: null });
    expect(r.state).toBeDefined();
  });

  it('the split preview of an unknown order is a 404', async () => {
    const { service } = opsService(opsDb());
    await expect(
      service.previewSplit('r-1', { orderId: 'nope' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a rider collection is found by its namespaced key only', async () => {
    const db = opsDb({
      payments: [opsPayment({ idempotencyKey: 'delivery:d-1:k-1' })],
    });
    const { service } = opsService(db);
    expect(
      await service.findDeliveryCollection('r-1', 'd-1', 'k-1'),
    ).toMatchObject({ id: 'p-1' });
    expect(
      await service.findDeliveryCollection('r-1', 'd-2', 'k-1'),
    ).toBeNull();
  });
});

describe('softDelete (CH-13)', () => {
  const del = (payment: Record<string, unknown>, extras = {}, order = {}) => {
    const db = opsDb(
      {
        orders: [opsOrder({ balanceDue: 0, ...order })],
        payments: [opsPayment(payment)],
      },
      extras,
    );
    return { db, ...opsService(db) };
  };

  it.each([
    [
      { status: 'pending' },
      'Cannot delete a pending payment. Cancel it first.',
    ],
    [
      { status: 'refunded', method: 'aggregator' },
      'A payment to the app stays on the books.',
    ],
    [{ status: 'completed' }, 'This payment still holds money.'],
    [{ status: 'partially_refunded' }, 'This payment still holds money.'],
  ])('%j is refused before any lock', async (p, message) => {
    const { service, db } = del(p);
    await expect(service.softDelete('r-1', 'p-1', 's-1')).rejects.toThrow(
      message,
    );
    expect(db.lockLog).toEqual([]);
  });

  it('unknown payment: 404', async () => {
    const { service } = del({});
    await expect(
      service.softDelete('r-1', 'nope', 's-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('on account with live receipts: 409 under the customer lock', async () => {
    const { service, db } = del(
      { status: 'refunded', method: 'on_account' },
      { allocations: [{ businessId: 'r-1', orderId: 'o-1', voidedAt: null }] },
    );
    const err = await service
      .softDelete('r-1', 'p-1', 's-1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ON_ACCOUNT_CUSTOMER_LOCKED',
    });
    expect(lockCustomerForCredit).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      'c-1',
    );
    expect(db.payments[0].deletedAt).toBeNull();
  });

  it('on account, only voided receipts, no customer: deleted, audited, notified', async () => {
    const { service, db, events } = del(
      { status: 'refunded', method: 'on_account' },
      {
        allocations: [
          { businessId: 'r-1', orderId: 'o-1', voidedAt: new Date() },
        ],
      },
      { customerId: null },
    );
    const r = await service.softDelete('r-1', 'p-1', 's-1', {
      ipAddress: '1.1.1.1',
    });
    expect(r.message).toBe('Payment deleted successfully');
    expect(lockCustomerForCredit).not.toHaveBeenCalled();
    expect(db.payments[0].deletedAt).toBeInstanceOf(Date);
    expect(db.auditLogs.at(-1)).toMatchObject({
      action: 'payment.delete',
      ipAddress: '1.1.1.1',
      details: { status: 'refunded', amount: 40 },
    });
    expect(events).toHaveLength(1);
  });

  // CH-FX3 bug 10 (and bug 2's gap): the status read before the lock may be
  // stale, so it is checked again under the order lock, a pending gateway
  // refund holds the payment, and the delete is scoped to the business and
  // the status checked.
  it('a payment that took money back while it waited for the lock: refused, not deleted (CH-FX3)', async () => {
    const { service, db } = del({ status: 'refunded' });
    db.onLock('orders', () => {
      db.payments[0].status = 'completed';
    });
    await expect(service.softDelete('r-1', 'p-1', 's-1')).rejects.toThrow(
      'This payment still holds money.',
    );
    expect(db.payments[0].deletedAt).toBeNull();
    expect(db.auditLogs).toHaveLength(0);
  });

  it('deleted by someone else while it waited: 404 (CH-FX3)', async () => {
    const { service, db } = del({ status: 'refunded' });
    db.onLock('orders', () => {
      db.payments[0].deletedAt = new Date();
    });
    await expect(
      service.softDelete('r-1', 'p-1', 's-1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(db.auditLogs).toHaveLength(0);
  });

  it('a gateway refund still pending on it: 409 REFUND_IN_PROGRESS (CH-FX3)', async () => {
    const db = opsDb({
      orders: [opsOrder({ balanceDue: 0 })],
      payments: [opsPayment({ status: 'refunded' })],
      refunds: [
        {
          id: 'rf-1',
          paymentId: 'p-1',
          businessId: 'r-1',
          amount: 40,
          status: 'pending',
        },
      ],
    });
    const { service } = opsService(db);
    const err = await service
      .softDelete('r-1', 'p-1', 's-1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'REFUND_IN_PROGRESS',
    });
    expect(db.payments[0].deletedAt).toBeNull();
  });

  it('the delete is scoped to the business and the status checked under the lock (CH-FX3)', async () => {
    const { service, db } = del({ status: 'refunded' });
    const updateMany = jest.spyOn(db.client.payment, 'updateMany');
    await service.softDelete('r-1', 'p-1', 's-1');
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        id: 'p-1',
        businessId: 'r-1',
        status: 'refunded',
        deletedAt: null,
      },
      data: { deletedAt: expect.any(Date) },
    });
    expect(db.payments[0].deletedAt).toBeInstanceOf(Date);
  });
});
