/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- fake-db rows are untyped */
// CH-13: characterisation of the OFF-06 UPI-to-verify and the self-report
// branches the full API suite never reached, before they move into
// payment/verification/:
//  - the to-verify list: device names (only this business's), references;
//  - confirm: the review flag acknowledged only when it is the last open
//    UPI on the order and the flag is raised and not yet reviewed;
//  - dispute: money already refunded from it, the note kept in the audit
//    log only, the race lost (409);
//  - self-report: a bad timestamp, not a self-report, not pending, a stale
//    version, the reject's reason and its freed key.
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

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  opsDb,
  opsOrder,
  opsPayment,
  opsService,
} from '../../../test/helpers/payment-ops-fixtures';

const upi = (over: Record<string, unknown> = {}) =>
  opsPayment({
    id: 'p-u1',
    method: 'upi',
    verification: 'unverified',
    amount: 40,
    ...over,
  });

describe('listUpiToVerify (CH-13)', () => {
  it('names only this business’s devices; reference only when a string', async () => {
    const db = opsDb(
      {
        orders: [
          opsOrder({ offlineRef: 'T1-7', offlineDeviceId: 'd-1' }),
          opsOrder({ id: 'o-2', offlineDeviceId: 'd-x' }),
        ],
        payments: [
          upi({
            order: { offlineRef: 'T1-7', offlineDeviceId: 'd-1' },
            receipt: { upiReference: '4821' },
            clientCapturedAt: new Date('2026-10-20T05:00:00.000Z'),
          }),
          upi({
            id: 'p-u2',
            orderId: 'o-2',
            amount: 'x',
            receipt: { upiReference: 7 },
            order: { offlineRef: null, offlineDeviceId: 'd-x' },
          }),
          upi({ id: 'p-u3', receipt: null, order: null }),
          upi({ id: 'p-v', verification: 'verified' }),
        ],
      },
      {
        devices: [
          { id: 'd-1', businessId: 'r-1', name: 'Till 1' },
          { id: 'd-x', businessId: 'r-2', name: 'Elsewhere' },
        ],
      },
    );
    const { service } = opsService(db);
    const r = await service.listUpiToVerify('r-1');
    expect(r.openCount).toBe(3);
    expect(
      r.items.map((i) => [i.paymentId, i.deviceName, i.upiReference]),
    ).toEqual([
      ['p-u1', 'Till 1', '4821'],
      ['p-u2', null, null],
      ['p-u3', null, null],
    ]);
    expect(r.items[0]).toMatchObject({
      offlineRef: 'T1-7',
      amount: 40,
      capturedAt: '2026-10-20T05:00:00.000Z',
    });
    expect(r.items[1].amount).toBe(0);
    expect(r.items[2]).toMatchObject({ offlineRef: null, capturedAt: null });
    const verified = await service.listUpiToVerify('r-1', 'verified');
    expect(verified.items.map((i) => i.paymentId)).toEqual(['p-v']);
    expect(verified.openCount).toBe(3);
  });

  it('no device on any row: no device read', async () => {
    const db = opsDb({ payments: [upi({ order: { offlineDeviceId: null } })] });
    const read = jest.fn();
    const { service } = opsService(db);
    db.client.device = { findMany: read };
    await service.listUpiToVerify('r-1');
    expect(read).not.toHaveBeenCalled();
  });
});

describe('confirmUpiPayment (CH-13)', () => {
  const flagged = (over: Record<string, unknown> = {}) =>
    opsOrder({
      offlineFlags: ['upi_unverified'],
      offlineReviewedFlags: [],
      balanceDue: '12.345',
      ...over,
    });

  it('the last open UPI acknowledges the order’s flag, audited, and notifies', async () => {
    const db = opsDb({ orders: [flagged()], payments: [upi()] });
    const { service, events } = opsService(db);
    const r = await service.confirmUpiPayment('r-1', 'p-u1', 'u-9');
    expect(r).toEqual({
      paymentId: 'p-u1',
      verification: 'verified',
      orderId: 'o-1',
      balanceDue: 12.35,
      paymentStatus: 'pending',
    });
    expect(db.orders[0]).toMatchObject({
      offlineReviewedFlags: ['upi_unverified'],
      offlineReviewedBy: 'u-9',
    });
    expect(db.auditLogs.at(-1)).toMatchObject({
      action: 'payment.upi_verified',
      details: { orderId: 'o-1', amount: 40 },
    });
    expect(events).toHaveLength(1);
  });

  it.each([
    [
      'another UPI is still open',
      { payments: [upi(), upi({ id: 'p-u2' })] },
      {},
    ],
    ['the flag was never raised', {}, { offlineFlags: [] }],
    [
      'the flag is already reviewed',
      {},
      { offlineReviewedFlags: ['upi_unverified'] },
    ],
    [
      'the order has no flags at all',
      {},
      { offlineFlags: null, offlineReviewedFlags: null },
    ],
  ])('%s: the flag is left alone', async (_n, seed, orderOver) => {
    const db = opsDb({
      orders: [flagged(orderOver)],
      payments: (seed as { payments?: unknown[] }).payments ?? [upi()],
    } as never);
    const before = structuredClone(db.orders[0].offlineReviewedFlags);
    const { service } = opsService(db);
    await service.confirmUpiPayment('r-1', 'p-u1', 'u-9');
    expect(db.orders[0].offlineReviewedFlags).toEqual(before);
    expect(db.orders[0].offlineReviewedBy).toBeUndefined();
  });

  it('unknown payment: 404; already decided: 409 and nothing audited', async () => {
    const db = opsDb({ payments: [upi({ verification: 'verified' })] });
    const { service } = opsService(db);
    await expect(
      service.confirmUpiPayment('r-1', 'nope', 'u-9'),
    ).rejects.toBeInstanceOf(NotFoundException);
    const err = await service
      .confirmUpiPayment('r-1', 'p-u1', 'u-9')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'UPI_VERIFICATION_NOT_PENDING',
    });
    expect(db.auditLogs).toHaveLength(0);
  });
});

describe('disputeUpiPayment (CH-13)', () => {
  // CH-FX3: the refunded check moved under the order lock (it ran before
  // it, and a refund committing while we waited went unseen).
  it('money already refunded from it: 409, checked under the order lock (CH-FX3)', async () => {
    const db = opsDb({
      payments: [upi({ refunds: [{ amount: 1, status: 'completed' }] })],
    });
    const { service } = opsService(db);
    await expect(
      service.disputeUpiPayment('r-1', 'p-u1', 'u-9'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(db.lockLog).toEqual(['orders']);
    expect(db.payments[0].verification).toBe('unverified');
  });

  it('a refund that commits while it waits for the lock: 409, nothing disputed (CH-FX3)', async () => {
    const db = opsDb({ payments: [upi()] });
    db.onLock('orders', () => {
      db.payments[0].refunds = [{ amount: 5, status: 'completed' }];
    });
    const { service } = opsService(db);
    const err = await service
      .disputeUpiPayment('r-1', 'p-u1', 'u-9')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'UPI_VERIFICATION_NOT_PENDING',
    });
    expect(db.payments[0].verification).toBe('unverified');
    expect(db.auditLogs).toHaveLength(0);
  });

  it('the note (trimmed) stays in the audit log; the order is flagged once', async () => {
    const db = opsDb({
      orders: [
        opsOrder({
          offlineFlags: ['z_flag', 'upi_disputed'],
          auditTrail: null,
        }),
      ],
      payments: [upi({ status: 'completed' })],
    });
    const { service } = opsService(db);
    const r = await service.disputeUpiPayment(
      'r-1',
      'p-u1',
      'u-9',
      '  no money  ',
    );
    expect(r).toMatchObject({
      paymentId: 'p-u1',
      verification: 'disputed',
      orderId: 'o-1',
    });
    expect(db.orders[0].offlineFlags).toEqual(['upi_disputed', 'z_flag']);
    expect(db.orders[0].auditTrail).toHaveLength(1);
    expect(JSON.stringify(db.orders[0].auditTrail)).not.toContain('no money');
    expect(db.auditLogs.at(-1)).toMatchObject({
      action: 'payment.upi_disputed',
      details: { amount: 40, note: 'no money' },
    });
  });

  it('an order with no flags yet gets just upi_disputed', async () => {
    const db = opsDb({
      orders: [opsOrder({ offlineFlags: null })],
      payments: [upi()],
    });
    const { service } = opsService(db);
    await service.disputeUpiPayment('r-1', 'p-u1', 'u-9');
    expect(db.orders[0].offlineFlags).toEqual(['upi_disputed']);
  });

  it('a blank note is left out; a lost race is a 409; unknown is a 404', async () => {
    const db = opsDb({
      payments: [upi(), upi({ id: 'p-v', verification: 'verified' })],
    });
    const { service } = opsService(db);
    await service.disputeUpiPayment('r-1', 'p-u1', 'u-9', '   ');
    expect(db.auditLogs.at(-1).details).not.toHaveProperty('note');
    await expect(
      service.disputeUpiPayment('r-1', 'p-v', 'u-9'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.disputeUpiPayment('r-1', 'nope', 'u-9'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('self-reported payments (CH-13)', () => {
  const report = (over: Record<string, unknown> = {}) =>
    opsPayment({
      id: 'p-sr',
      method: 'upi',
      status: 'pending',
      amount: 40,
      idempotencyKey: 'self-report:o-1',
      gatewayTransactionId: 'UTR-1',
      ...over,
    });
  const setup = (over: Record<string, unknown> = {}, orderOver = {}) => {
    const db = opsDb({
      orders: [opsOrder(orderOver)],
      payments: [report(over)],
    });
    const at = (db.payments[0].updatedAt as Date | undefined)?.toISOString();
    return { db, at: at ?? new Date(0).toISOString(), ...opsService(db) };
  };

  it('a bad timestamp is a 400 before any read', async () => {
    const { service } = setup();
    await expect(
      service.confirmSelfReportedPayment('r-1', 'p-sr', 's-1', 'not-a-date'),
    ).rejects.toThrow('expectedUpdatedAt must be a timestamp');
    await expect(
      service.rejectSelfReportedPayment('r-1', 'p-sr', 's-1', 'nope'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('not a self-report (other key, or none) is a 404; not pending is a 400', async () => {
    const other = setup({ idempotencyKey: 'gw:1' });
    await expect(
      other.service.confirmSelfReportedPayment('r-1', 'p-sr', 's-1', other.at),
    ).rejects.toThrow('Self-reported payment not found');
    const done = setup({ status: 'completed' });
    await expect(
      done.service.rejectSelfReportedPayment('r-1', 'p-sr', 's-1', done.at),
    ).rejects.toThrow(
      'Only pending self-reported payments can be confirmed or rejected',
    );
  });

  it('confirm at a stale version is a 409 and rolls back', async () => {
    const { service, db } = setup();
    await expect(
      service.confirmSelfReportedPayment(
        'r-1',
        'p-sr',
        's-1',
        '2020-01-01T00:00:00.000Z',
      ),
    ).rejects.toThrow('This payment changed or was already processed');
    expect(db.payments[0].status).toBe('pending');
    expect(db.auditLogs).toHaveLength(0);
  });

  it('confirm: processed while we waited for the lock is a 409', async () => {
    const { service, db, at } = setup();
    db.onLock('orders', () => {
      db.payments[0].status = 'completed';
    });
    await expect(
      service.confirmSelfReportedPayment('r-1', 'p-sr', 's-1', at),
    ).rejects.toThrow('Payment has already been processed');
  });

  it('a part-paying confirm: no invoice, no earn, audited with the reference', async () => {
    const earn = jest.fn();
    const db = opsDb({ payments: [report()] });
    const { service, events } = opsService(db, {
      loyalty: { earnOnCompletionTx: earn },
    });
    const at = (db.payments[0].updatedAt as Date).toISOString();
    const r = await service.confirmSelfReportedPayment(
      'r-1',
      'p-sr',
      's-1',
      at,
      {
        ipAddress: '1.1.1.1',
      },
    );
    expect(r).toMatchObject({
      message: 'Payment confirmed',
      orderPaymentStatus: 'partial',
      remainingBalance: 60,
      payment: { id: 'p-sr', status: 'completed', processedBy: 's-1' },
    });
    expect(db.orders[0].invoiceNumber).toBeNull();
    expect(earn).not.toHaveBeenCalled();
    expect(db.auditLogs.at(-1)).toMatchObject({
      action: 'payment.self_report_confirm',
      ipAddress: '1.1.1.1',
      details: { amount: 40, method: 'upi', transactionReference: 'UTR-1' },
    });
    expect(db.auditLogs.at(-1).details).not.toHaveProperty('invoiceNumber');
    expect(events).toHaveLength(1);
  });

  it('a settling confirm invoices and earns', async () => {
    const earn = jest.fn().mockResolvedValue(undefined);
    const db = opsDb({
      orders: [opsOrder({ balanceDue: 40, auditTrail: null })],
      payments: [report()],
    });
    const { service } = opsService(db, {
      loyalty: { earnOnCompletionTx: earn },
    });
    const at = (db.payments[0].updatedAt as Date).toISOString();
    const r = await service.confirmSelfReportedPayment(
      'r-1',
      'p-sr',
      's-1',
      at,
    );
    expect(r.orderPaymentStatus).toBe('paid');
    expect(db.orders[0]).toMatchObject({
      invoiceNumber: 'INV2627/000001',
      paymentStatus: 'paid',
      balanceDue: 0,
    });
    expect(db.orders[0].auditTrail[0].details).toMatchObject({
      confirmedSelfReport: true,
      invoiceNumber: 'INV2627/000001',
    });
    expect(earn).toHaveBeenCalledTimes(1);
  });

  // CH-FX3 bug 8: like a split or single payment that settles the bill, a
  // settling confirm clears the order's unarmed gateway attempts; an armed
  // one (the gateway may have taken money) stays to guard the order.
  const attempt = (id: string, state: string, orderId = 'o-1') => ({
    id,
    businessId: 'r-1',
    orderId,
    state,
    reference: `ref-${id}`,
  });

  it('a settling confirm clears the unarmed gateway attempts, keeps an armed one (CH-FX3)', async () => {
    const db = opsDb({
      orders: [opsOrder({ balanceDue: 40, auditTrail: null })],
      payments: [report()],
    });
    db.gatewayAttempts.push(
      attempt('ga-c', 'created'),
      attempt('ga-a', 'armed'),
      attempt('ga-x', 'created', 'o-other'),
    );
    const { service } = opsService(db);
    const at = (db.payments[0].updatedAt as Date).toISOString();
    const r = await service.confirmSelfReportedPayment(
      'r-1',
      'p-sr',
      's-1',
      at,
    );
    expect(r.orderPaymentStatus).toBe('paid');
    expect(db.gatewayAttempts.map((a) => String(a.id)).sort()).toEqual([
      'ga-a',
      'ga-x',
    ]);
  });

  it('a part-paying confirm leaves the gateway attempts alone (CH-FX3)', async () => {
    const db = opsDb({ payments: [report()] });
    db.gatewayAttempts.push(attempt('ga-c', 'created'));
    const { service } = opsService(db);
    const at = (db.payments[0].updatedAt as Date).toISOString();
    await service.confirmSelfReportedPayment('r-1', 'p-sr', 's-1', at);
    expect(db.gatewayAttempts).toHaveLength(1);
  });

  it('reject: cancelled with the reason, the key closed; stale is a 409', async () => {
    const { service, db, at, events } = setup();
    const r = await service.rejectSelfReportedPayment(
      'r-1',
      'p-sr',
      's-1',
      at,
      'nothing arrived',
      { userAgent: 'ua' },
    );
    expect(r.message).toBe('Payment rejected');
    expect(db.payments[0]).toMatchObject({
      status: 'cancelled',
      settlementInfo: { closedReason: 'rejected', reason: 'nothing arrived' },
    });
    expect(db.payments[0].idempotencyKey).not.toBe('self-report:o-1');
    expect(db.auditLogs.at(-1)).toMatchObject({
      action: 'payment.self_report_reject',
      userAgent: 'ua',
      details: { reason: 'nothing arrived', transactionReference: 'UTR-1' },
    });
    expect(events).toHaveLength(1);
    const again = setup();
    await expect(
      again.service.rejectSelfReportedPayment(
        'r-1',
        'p-sr',
        's-1',
        '2020-01-01T00:00:00.000Z',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reject without a reason leaves it out', async () => {
    const { service, db, at } = setup();
    await service.rejectSelfReportedPayment('r-1', 'p-sr', 's-1', at);
    expect(db.payments[0].settlementInfo).not.toHaveProperty('reason');
    expect(db.auditLogs.at(-1).details).not.toHaveProperty('reason');
  });
});
