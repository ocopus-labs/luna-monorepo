/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
// ORD-4 on the payment side, on the in-memory money db (real transaction
// rollback, row locks, unique keys, the real credit-note allocator):
//  - R13: `POST payments/:id/refund` keeps its old body but records the
//    server's amount (rounded, checked against what the payment holds); only
//    an over-refund fails, with `REFUND_EXCEEDS_REFUNDABLE`;
//  - a credit note never exceeds what the invoice has left to credit;
//  - the RETURN_REFUNDS port: a return's value spread over several payments
//    (largest holding first), one refund + credit note each, cash out of the
//    drawer, gateway payments refused, all-or-nothing.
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
import type { ReturnRefundRequest } from 'src/lib/orders/returns';

const BUSINESS = {
  id: 'r-1',
  timezone: 'Asia/Kolkata',
  settings: {
    tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 4 },
  },
};

const order = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'paid',
  status: 'completed',
  balanceDue: 0,
  invoiceNumber: 'INV2627/000007',
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
  ...overrides,
});

const payment = (overrides: Record<string, unknown> = {}) => ({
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

function setup(
  seed: { orders?: any[]; payments?: any[]; refunds?: any[] } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [order()],
    payments: seed.payments ?? [payment()],
    refunds: seed.refunds ?? [],
    restaurants: [BUSINESS],
  });
  const drawer = {
    recordTransaction: jest.fn().mockResolvedValue(true),
    hasOpenSession: jest.fn().mockResolvedValue(true),
    usesDrawers: jest.fn().mockResolvedValue(true),
  };
  const service = new PaymentService(
    db.client,
    { generateInvoiceNumberInTx: jest.fn().mockResolvedValue(null) } as never,
    drawer as never,
  );
  return { db, service, drawer };
}

let seq = 0;
const legacy = (amount: number) =>
  ({
    amount,
    reason: 'cold food',
    refundMethod: 'cash',
    idempotencyKey: `legacy-${++seq}`,
  }) as const;

const returnReq = (
  overrides: Partial<ReturnRefundRequest> = {},
): ReturnRefundRequest => ({
  businessId: 'r-1',
  staffId: 'mgr-1',
  orderId: 'o-1',
  // The caller's locked read of the order (the seeded one).
  order: { ...order(), invoicedAt: null },
  returnId: 'ret-1',
  amount: 70,
  // Untaxed goods unless a test says otherwise.
  taxable: overrides.amount ?? 70,
  tax: 0,
  refundMethod: 'original',
  restock: [],
  ...overrides,
});

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('R13: the legacy refund body, recomputed server-side', () => {
  it('keeps working: the old body refunds, with the amount rounded to the paisa', async () => {
    const { db, service } = setup();
    const res = await service.processRefund(
      'r-1',
      'p-1',
      'mgr-1',
      legacy(40.004),
    );
    expect(res.refundAmount).toBe(40);
    expect(Number(db.refunds[0].amount)).toBe(40);
    expect(db.payments[0].refunds[0].amount).toBe(40);
    expect(db.payments[0].status).toBe('partially_refunded');
  });

  it('refunds exactly what is left', async () => {
    const { db, service } = setup();
    await service.processRefund('r-1', 'p-1', 'mgr-1', legacy(60));
    await service.processRefund('r-1', 'p-1', 'mgr-1', legacy(40));
    expect(db.payments[0].status).toBe('refunded');
  });

  it('an over-refund is the only amount error: 400 REFUND_EXCEEDS_REFUNDABLE, nothing written', async () => {
    const { db, service } = setup();
    await service.processRefund('r-1', 'p-1', 'mgr-1', legacy(60));
    await expect(
      service.processRefund('r-1', 'p-1', 'mgr-1', legacy(40.01)),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        code: 'REFUND_EXCEEDS_REFUNDABLE',
        details: { requested: 40.01, refundable: 40 },
      },
    });
    expect(db.refunds).toHaveLength(1);
    expect(db.payments[0].refunds).toHaveLength(1);
  });

  it('a credit note never exceeds what the invoice has left to credit', async () => {
    // A 100 bill already credited 90 (an earlier refund on another payment).
    const { db, service } = setup({
      payments: [
        payment({
          id: 'p-1',
          amount: 100,
          refunds: [{ id: 'old', amount: 90, creditNoteAmount: 90 }],
          status: 'partially_refunded',
        }),
        payment({ id: 'p-2', paymentNumber: 'PAY-2', amount: 50 }),
      ],
      orders: [order({ paymentStatus: 'partially_refunded' })],
    });
    await service.processRefund('r-1', 'p-2', 'mgr-1', legacy(50));
    expect(Number(db.refunds[0].creditNoteAmount)).toBe(10);
  });
});

describe('RETURN_REFUNDS: refundReturnTx', () => {
  const twoPayments = () =>
    setup({
      payments: [
        payment({ id: 'p-cash', amount: 60, method: 'cash' }),
        payment({
          id: 'p-upi',
          paymentNumber: 'PAY-2',
          amount: 40,
          method: 'upi',
        }),
      ],
    });

  it('spreads the value over the payments, largest first: one refund each, ONE credit note for the return (QA-F1 RCP-5)', async () => {
    const { db, service, drawer } = twoPayments();
    const out = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(tx, returnReq({ amount: 70 })),
    );
    expect(out.refunds.map((r) => [r.paymentId, r.amount, r.method])).toEqual([
      ['p-cash', 60, 'cash'],
      ['p-upi', 10, 'upi'],
    ]);
    // One return, one note: the first refund carries it, the other none.
    expect(out.refunds.map((r) => r.creditNoteNumber)).toEqual([
      expect.stringMatching(/^INV\d{4}\/C000001$/),
      null,
    ]);
    // The note is the whole return's value; one number off the series.
    expect(db.refunds.map((r) => Number(r.creditNoteAmount))).toEqual([70, 0]);
    expect(db.noteCounters.map((c) => c.lastNumber)).toEqual([1]);
    // The payments' refund entries say the same (Σ credited = the return).
    expect(
      db.payments.map((p) => p.refunds.map((e: any) => e.creditNoteAmount)),
    ).toEqual([[70], [0]]);
    expect(drawer.recordTransaction).toHaveBeenCalledTimes(1);
    expect(drawer.recordTransaction.mock.calls[0][1]).toMatchObject({
      type: 'refund',
      amount: 60,
      paymentId: 'p-cash',
    });
    expect(out.drawerRecorded).toBe(true);
    expect(out.orderPaymentStatus).toBe('partially_refunded');
    const audits = db.auditLogs.filter((a) => a.action === 'payment.refund');
    expect(audits.map((a) => a.details.salesReturnId)).toEqual([
      'ret-1',
      'ret-1',
    ]);
  });

  it('refuses a value above what the payments hold, writing nothing', async () => {
    const { db, service, drawer } = twoPayments();
    await expect(
      db.client.$transaction((tx: any) =>
        service.refundReturnTx(tx, returnReq({ amount: 100.01 })),
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'RETURN_EXCEEDS_REFUNDABLE',
        details: { value: 100.01, refundable: 100 },
      },
    });
    expect(db.refunds).toHaveLength(0);
    expect(drawer.recordTransaction).not.toHaveBeenCalled();
  });

  it('a payment refunded earlier holds less: the return goes to the others first', async () => {
    const { db, service } = setup({
      payments: [
        payment({
          id: 'p-cash',
          amount: 60,
          refunds: [{ id: 'old', amount: 50, creditNoteAmount: 50 }],
          status: 'partially_refunded',
        }),
        payment({
          id: 'p-upi',
          paymentNumber: 'PAY-2',
          amount: 40,
          method: 'upi',
        }),
      ],
    });
    const out = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(tx, returnReq({ amount: 45 })),
    );
    expect(out.refunds.map((r) => [r.paymentId, r.amount])).toEqual([
      ['p-upi', 40],
      ['p-cash', 5],
    ]);
  });

  it('refuses an online gateway payment for an `original` return (422), all-or-nothing', async () => {
    const { db, service } = setup({
      payments: [
        payment({
          id: 'p-rzp',
          method: 'upi',
          gateway: 'razorpay',
          gatewayType: 'razorpay',
          gatewayPaymentId: 'pay_1',
        }),
      ],
    });
    await expect(
      db.client.$transaction((tx: any) =>
        service.refundReturnTx(tx, returnReq({ amount: 30 })),
      ),
    ).rejects.toMatchObject({
      status: 422,
      response: { code: 'RETURN_GATEWAY_REFUND_UNSUPPORTED' },
    });
    expect(db.refunds).toHaveLength(0);
  });

  it('cash for a non-cash payment needs a reason, then refunds in cash with the warning', async () => {
    const { db, service, drawer } = setup({
      payments: [payment({ id: 'p-upi', method: 'upi' })],
    });
    await expect(
      db.client.$transaction((tx: any) =>
        service.refundReturnTx(
          tx,
          returnReq({ amount: 30, refundMethod: 'cash' }),
        ),
      ),
    ).rejects.toMatchObject({
      response: { code: 'REFUND_CASH_REASON_REQUIRED' },
    });
    const out = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(
        tx,
        returnReq({ amount: 30, refundMethod: 'cash', reason: 'no UPI' }),
      ),
    );
    expect(out.cashForNonCash).toBe('upi');
    expect(out.refunds[0].method).toBe('cash');
    expect(drawer.recordTransaction).toHaveBeenCalledTimes(1);
  });

  it('a failure after the first refund rolls every refund and credit note back', async () => {
    const { db, service, drawer } = twoPayments();
    drawer.recordTransaction.mockRejectedValueOnce(new Error('drawer down'));
    await expect(
      db.client.$transaction((tx: any) =>
        service.refundReturnTx(tx, returnReq({ amount: 70 })),
      ),
    ).rejects.toThrow('drawer down');
    expect(db.refunds).toHaveLength(0);
    expect(db.payments.every((p) => p.refunds.length === 0)).toBe(true);
    expect(db.noteCounters.every((c) => c.lastNumber === 0)).toBe(true);
  });

  it('B1: the one credit note carries the returned lines’ own taxable value and tax (QA-F1 RCP-5)', async () => {
    const { db, service } = twoPayments();
    // A 5 % shirt returned from a bill that also had an 18 % jacket: 66.67 + 3.33.
    await db.client.$transaction((tx: any) =>
      service.refundReturnTx(
        tx,
        returnReq({ amount: 70, taxable: 66.67, tax: 3.33 }),
      ),
    );
    const rows = db.refunds.map((r) => [
      Number(r.amount),
      Number(r.creditNoteTaxable),
      Number(r.creditNoteTax),
    ]);
    // The whole return on the note's refund; the other refund only settles.
    expect(rows).toEqual([
      [60, 66.67, 3.33],
      [10, 0, 0],
    ]);
    expect(rows.reduce((s, r) => s + r[2], 0)).toBeCloseTo(3.33, 2);
  });

  it('QA-F1 RCP-5: a split-tender return as exchange credit is one note, numbered once; the next return takes the next number', async () => {
    // The QA case: ₹1,000 cash + ₹619.10 card, returned whole as credit.
    const { db, service } = setup({
      orders: [
        order({
          pricing: {
            subtotal: 1541.9,
            taxRate: 5,
            taxAmount: 77.2,
            total: 1619.1,
          },
        }),
      ],
      payments: [
        payment({ id: 'p-cash', amount: 1000, method: 'cash' }),
        payment({
          id: 'p-card',
          paymentNumber: 'PAY-2',
          amount: 619.1,
          method: 'card',
        }),
      ],
    });
    const out = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(
        tx,
        returnReq({
          amount: 1619.1,
          taxable: 1541.9,
          tax: 77.2,
          refundMethod: 'exchange_credit',
          order: {
            ...order({ pricing: { total: 1619.1 } }),
            invoicedAt: null,
          },
        }),
      ),
    );
    expect(out.creditAmount).toBe(1619.1);
    expect(out.refunds.map((r) => r.method)).toEqual([
      'exchange_credit',
      'exchange_credit',
    ]);
    const numbered = out.refunds.filter((r) => r.creditNoteNumber);
    expect(numbered).toHaveLength(1);
    expect(
      db.refunds.map((r) => [
        Number(r.amount),
        Number(r.creditNoteAmount),
        Number(r.creditNoteTaxable),
        Number(r.creditNoteTax),
      ]),
    ).toEqual([
      [1000, 1619.1, 1541.9, 77.2],
      [619.1, 0, 0, 0],
    ]);
    expect(db.noteCounters.map((c) => c.lastNumber)).toEqual([1]);
  });

  it('QA-F1 RCP-5: on an invoice already partly credited, the one note is capped and its split scaled; the other refund stays 0', async () => {
    // A ₹100 invoice with ₹50 credited earlier (a note on the cash payment):
    // a ₹70 split-tender return can only credit the ₹50 left.
    const { db, service } = setup({
      payments: [
        payment({
          id: 'p-cash',
          amount: 60,
          refunds: [{ id: 'old', amount: 0, creditNoteAmount: 50 }],
        }),
        payment({
          id: 'p-upi',
          paymentNumber: 'PAY-2',
          amount: 40,
          method: 'upi',
        }),
      ],
    });
    await db.client.$transaction((tx: any) =>
      service.refundReturnTx(
        tx,
        returnReq({ amount: 70, taxable: 66.67, tax: 3.33 }),
      ),
    );
    expect(
      db.refunds.map((r) => [
        Number(r.creditNoteAmount),
        Number(r.creditNoteTaxable),
        Number(r.creditNoteTax),
        r.creditNoteNumber ? 'numbered' : null,
      ]),
    ).toEqual([
      // 50 / 70 of the returned lines' tax, rounded first.
      [50, 47.62, 2.38, 'numbered'],
      [0, 0, 0, null],
    ]);
  });

  it('QA-F1 RCP-5: the series stays gapless across returns (one number each)', async () => {
    const { db, service } = twoPayments();
    const first = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(tx, returnReq({ amount: 70, returnId: 'ret-1' })),
    );
    const second = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(tx, returnReq({ amount: 30, returnId: 'ret-2' })),
    );
    const numbers = [...first.refunds, ...second.refunds]
      .map((r) => r.creditNoteNumber)
      .filter(Boolean);
    expect(numbers).toEqual([
      expect.stringMatching(/\/C000001$/),
      expect.stringMatching(/\/C000002$/),
    ]);
  });

  it('S2: an `original` return spends the in-transaction payments before a gateway one', async () => {
    const { db, service } = setup({
      payments: [
        payment({
          id: 'p-rzp',
          amount: 60,
          method: 'upi',
          gateway: 'razorpay',
          gatewayType: 'razorpay',
          gatewayPaymentId: 'pay_1',
        }),
        payment({ id: 'p-cash', paymentNumber: 'PAY-2', amount: 40 }),
      ],
    });
    const out = await db.client.$transaction((tx: any) =>
      service.refundReturnTx(tx, returnReq({ amount: 30 })),
    );
    expect(out.refunds.map((r) => [r.paymentId, r.amount])).toEqual([
      ['p-cash', 30],
    ]);
    // More than the cash holds reaches the gateway payment: refused.
    await expect(
      db.client.$transaction((tx: any) =>
        service.refundReturnTx(
          tx,
          returnReq({ amount: 20, returnId: 'ret-2' }),
        ),
      ),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_GATEWAY_REFUND_UNSUPPORTED' },
    });
  });

  it('a pending gateway refund on any payment of the bill is a 409 REFUND_IN_PROGRESS, nothing written', async () => {
    const { db, service } = setup({
      refunds: [
        {
          id: 'rf-pending',
          paymentId: 'p-1',
          businessId: 'r-1',
          amount: 10,
          status: 'pending',
          reason: '',
          method: 'razorpay',
          refundedBy: 'mgr-1',
          refundedAt: new Date(),
        },
      ],
    });
    await expect(
      db.client.$transaction((tx: any) =>
        service.refundReturnTx(tx, returnReq({ amount: 30 })),
      ),
    ).rejects.toMatchObject({ response: { code: 'REFUND_IN_PROGRESS' } });
    expect(db.refunds).toHaveLength(1);
  });

  it('creditNoteSplit scales the split only when the invoice had less left to credit', () => {
    expect(PaymentService.creditNoteSplit(100, 100, 95.24, 4.76)).toEqual({
      creditNoteTaxable: 95.24,
      creditNoteTax: 4.76,
    });
    expect(PaymentService.creditNoteSplit(50, 100, 95.24, 4.76)).toEqual({
      creditNoteTaxable: 47.62,
      creditNoteTax: 2.38,
    });
  });
});
