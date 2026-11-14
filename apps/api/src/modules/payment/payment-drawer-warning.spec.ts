// Load the real PaymentService + CashDrawerService against the in-memory money
// db (same harness as payment-gateway-refund.spec.ts).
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

import { ConflictException } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import { drawerTotals } from 'src/modules/cash-drawer/cash-drawer.totals';
import { paymentTip, tipFromRequest } from 'src/lib/payments';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

/**
 * Load benchmark bug #5, then QA P0-3: cash taken with no drawer open was left
 * out of every drawer count. Since CQ-3 every business needs a drawer for
 * cash unless its owner opted out (then `drawerRecorded: false`); with none
 * open the API refuses it (409 `CASH_DRAWER_CLOSED`) unless a MANAGER+ records it as late
 * cash in the most recent session. Cash refunds still only warn.
 */

const RESTAURANT = { id: 'r-1', settings: {} };

const pendingOrder = () => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: 100,
  invoiceNumber: null,
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
});

const OPEN_DRAWER = {
  id: 'd-open',
  businessId: 'r-1',
  status: 'open',
};
const CLOSED_DRAWER = {
  id: 'd-closed',
  businessId: 'r-1',
  status: 'closed',
};
const OTHER_BUSINESS_DRAWER = {
  id: 'd-other',
  businessId: 'r-other',
  status: 'closed',
};

function setup(
  cashDrawerSessions: Array<Record<string, unknown>>,
  settings: Record<string, unknown> = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [pendingOrder()],
    restaurants: [{ ...RESTAURANT, settings }],
    cashDrawerSessions,
  });
  const cashDrawer = new CashDrawerService(db.client);
  const service = new PaymentService(
    db.client,
    {
      generateInvoiceNumberInTx: (tx: never, id: string) =>
        assignInvoiceNumberInTx(tx, id),
    } as never,
    cashDrawer,
    {} as never,
    {} as never,
  );
  return { db, service, cashDrawer };
}

const cash = (amount: number, idempotencyKey = 'k-cash') => ({
  orderId: 'o-1',
  amount,
  method: 'cash' as const,
  cashReceived: amount,
  idempotencyKey,
});

describe('cash payment with a drawer open', () => {
  it('records into the drawer: drawerRecorded true, no warning', async () => {
    const { db, service, cashDrawer } = setup([OPEN_DRAWER]);
    const spy = jest.spyOn(cashDrawer, 'unrecordedCashWarning');

    const res = await service.createPayment('r-1', 'staff-1', cash(40));

    expect(res).toMatchObject({ drawerRecorded: true });
    expect(res).not.toHaveProperty('drawerWarning');
    expect(db.cashDrawerSessions[0].cashIn).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('cash payment with no drawer open (QA P0-3)', () => {
  const STAFF = { actorRole: 'staff' };
  const MANAGER = { actorRole: 'manager' };
  const codeOf = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      const err = e as {
        getStatus: () => number;
        getResponse: () => { code: string; details?: Record<string, unknown> };
      };
      return { status: err.getStatus(), ...err.getResponse() };
    }
    throw new Error('expected a refusal');
  };

  it('a business that keeps drawers refuses the cash: 409 CASH_DRAWER_CLOSED, nothing written', async () => {
    const { db, service } = setup([CLOSED_DRAWER]);
    const refusal = await codeOf(
      service.createPayment('r-1', 'staff-1', cash(40), STAFF),
    );
    expect(refusal).toMatchObject({
      status: 409,
      code: 'CASH_DRAWER_CLOSED',
      message: expect.stringMatching(/Open the drawer/),
      details: { canRecordLate: false },
    });
    expect(db.payments).toHaveLength(0);
    expect(db.orders[0]).toMatchObject({ balanceDue: 100 });
    expect(db.cashDrawerSessions[0].cashIn).toEqual([]);
  });

  it('a manager is told they may record it late', async () => {
    const { service } = setup([CLOSED_DRAWER]);
    expect(
      await codeOf(service.createPayment('r-1', 'mgr-1', cash(40), MANAGER)),
    ).toMatchObject({
      code: 'CASH_DRAWER_CLOSED',
      details: { canRecordLate: true },
    });
  });

  it('STAFF asking for late cash: 403 LATE_CASH_REQUIRES_MANAGER', async () => {
    const { db, service } = setup([CLOSED_DRAWER]);
    expect(
      await codeOf(
        service.createPayment(
          'r-1',
          'staff-1',
          { ...cash(40), lateCash: true },
          STAFF,
        ),
      ),
    ).toMatchObject({ status: 403, code: 'LATE_CASH_REQUIRES_MANAGER' });
    expect(db.payments).toHaveLength(0);
  });

  it('a manager records it as late cash in the most recent session: expected and variance recomputed', async () => {
    const older = {
      ...CLOSED_DRAWER,
      id: 'd-older',
      openedAt: new Date('2026-10-19T03:00:00Z'),
      openingAmount: 1000,
      cashIn: [],
      cashOut: [],
      expectedAmount: 1000,
      actualAmount: 1000,
      difference: 0,
    };
    const latest = {
      ...CLOSED_DRAWER,
      openedAt: new Date('2026-10-20T03:00:00Z'),
      openingAmount: 500,
      cashIn: [],
      cashOut: [],
      expectedAmount: 500,
      actualAmount: 540,
      difference: 40,
    };
    const { db, service } = setup([older, latest]);
    const res = await service.createPayment(
      'r-1',
      'mgr-1',
      { ...cash(40), lateCash: true },
      MANAGER,
    );
    expect(res).toMatchObject({
      drawerRecorded: true,
      lateCash: { sessionId: 'd-closed' },
      remainingBalance: 60,
    });
    expect(res).not.toHaveProperty('drawerWarning');
    const session = db.cashDrawerSessions.find((c) => c.id === 'd-closed')!;
    expect(session.cashIn).toEqual([
      expect.objectContaining({
        type: 'payment',
        amount: 40,
        paymentId: res.payment.id,
        late: true,
      }),
    ]);
    // The ₹40 over at close was this cash: expected 540, variance 0.
    expect(Number(session.expectedAmount)).toBe(540);
    expect(Number(session.difference)).toBe(0);
    expect(
      db.cashDrawerSessions.find((c) => c.id === 'd-older')!.cashIn,
    ).toEqual([]);
    expect(db.auditLogs).toContainEqual(
      expect.objectContaining({ action: 'LATE_CASH', resourceId: 'd-closed' }),
    );
  });

  it('a close that lands between the check and the payment still refuses (re-checked under the drawer lock)', async () => {
    const { db, service, cashDrawer } = setup([CLOSED_DRAWER]);
    jest.spyOn(cashDrawer, 'hasOpenSession').mockResolvedValue(true);
    expect(
      await codeOf(service.createPayment('r-1', 'staff-1', cash(40), STAFF)),
    ).toMatchObject({ code: 'CASH_DRAWER_CLOSED' });
    // The transaction rolled back: no payment, no balance change.
    expect(db.payments).toHaveLength(0);
    expect(db.orders[0]).toMatchObject({ balanceDue: 100 });
  });

  it('CQ-3: a business that never opened a drawer refuses cash too (required by default), nothing written', async () => {
    // QA R-3/A-7: before CQ-3 this cash went into no drawer and the first
    // close balanced on the float alone.
    const { db, service } = setup([OTHER_BUSINESS_DRAWER]);
    const refusal = await codeOf(
      service.createPayment('r-1', 'staff-1', cash(40), STAFF),
    );
    expect(refusal).toMatchObject({
      status: 409,
      code: 'CASH_DRAWER_CLOSED',
      details: { canRecordLate: false },
    });
    expect(db.payments).toHaveLength(0);
  });

  it('CQ-3: a manager of a brand-new business is not offered late cash (no session to put it in)', async () => {
    const { db, service } = setup([]);
    const refusal = await codeOf(
      service.createPayment(
        'r-1',
        'mgr-1',
        { ...cash(40), lateCash: true },
        MANAGER,
      ),
    );
    expect(refusal).toMatchObject({
      code: 'CASH_DRAWER_CLOSED',
      details: { canRecordLate: false },
    });
    expect(db.payments).toHaveLength(0);
  });

  it('CQ-3: an owner who opted out takes cash with no drawer: flag false, no warning', async () => {
    // Opting out wins over drawer history.
    const { db, service } = setup([CLOSED_DRAWER], {
      cashDrawerRequired: false,
    });

    const res = await service.createPayment('r-1', 'staff-1', cash(40), STAFF);

    expect(res).toMatchObject({ drawerRecorded: false });
    expect(res).not.toHaveProperty('drawerWarning');
    expect(db.payments).toHaveLength(1);
  });

  it('a card payment needs no drawer', async () => {
    const { service } = setup([CLOSED_DRAWER]);
    const res = await service.createPayment(
      'r-1',
      'staff-1',
      {
        orderId: 'o-1',
        amount: 40,
        method: 'card',
        idempotencyKey: 'k-card',
      },
      STAFF,
    );
    expect(res).not.toHaveProperty('drawerRecorded');
    expect(res).not.toHaveProperty('drawerWarning');
  });

  it('a split with a cash part is refused as a whole; a manager can record it late', async () => {
    const { db, service } = setup([
      { ...CLOSED_DRAWER, cashIn: [], cashOut: [], openingAmount: 0 },
    ]);
    const split = (lateCash?: boolean) =>
      ({
        orderId: 'o-1',
        idempotencyKey: lateCash ? 'k-split-late' : 'k-split',
        ...(lateCash && { lateCash }),
        payments: [
          { method: 'cash', amount: 50, cashReceived: 50 },
          { method: 'card', amount: 50 },
        ],
      }) as never;

    expect(
      await codeOf(
        service.createSplitPayment('r-1', 'staff-1', split(), STAFF),
      ),
    ).toMatchObject({ code: 'CASH_DRAWER_CLOSED' });
    expect(db.payments).toHaveLength(0);

    const res = await service.createSplitPayment(
      'r-1',
      'mgr-1',
      split(true),
      MANAGER,
    );
    expect(res).toMatchObject({
      orderPaymentStatus: 'paid',
      remainingBalance: 0,
      drawerRecorded: true,
      lateCash: { sessionId: 'd-closed' },
    });
    expect(db.payments).toHaveLength(2);
    expect(db.cashDrawerSessions[0].cashIn).toEqual([
      expect.objectContaining({ amount: 50, split: true, late: true }),
    ]);
  });

  it('a card-only split carries neither the flag nor a warning', async () => {
    const { service } = setup([CLOSED_DRAWER]);
    const res = await service.createSplitPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      idempotencyKey: 'k-split-card',
      payments: [
        { method: 'card', amount: 50 },
        { method: 'upi', amount: 50 },
      ],
    } as never);
    expect(res).not.toHaveProperty('drawerRecorded');
    expect(res).not.toHaveProperty('drawerWarning');
  });
});

describe('tips (QA P0-5)', () => {
  it('a card tip is stored on its own, outside the amount and the bill; no drawer entry', async () => {
    const { db, service } = setup([OPEN_DRAWER]);
    const res = await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'card',
      tipAmount: 20,
      idempotencyKey: 'k-tip-card',
    });
    expect(res).toMatchObject({
      orderPaymentStatus: 'paid',
      remainingBalance: 0,
    });
    expect(db.payments[0]).toMatchObject({ amount: 100, tipAmount: 20 });
    expect(db.payments[0].receipt).toMatchObject({
      amountPaid: 100,
      tipAmount: 20,
    });
    expect(db.orders[0]).toMatchObject({
      balanceDue: 0,
      paymentStatus: 'paid',
    });
    expect(db.cashDrawerSessions[0].cashIn).toEqual([]);
  });

  it('a cash tip is in the drawer (expected cash) but reported apart from sales; change is net of it', async () => {
    const { db, service } = setup([
      { ...OPEN_DRAWER, cashIn: [], cashOut: [], openingAmount: 0 },
    ]);
    const res = await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'cash',
      cashReceived: 200,
      tipAmount: 30,
      idempotencyKey: 'k-tip-cash',
    });
    expect(res.change).toBe(70);
    expect(db.payments[0]).toMatchObject({ amount: 100, tipAmount: 30 });
    expect(db.cashDrawerSessions[0].cashIn).toEqual([
      expect.objectContaining({
        amount: 130,
        tip: 30,
        paymentId: res.payment.id,
      }),
    ]);
    const totals = drawerTotals(db.cashDrawerSessions[0] as never);
    expect(totals).toMatchObject({
      salesTotal: 100,
      tipsTotal: 30,
      tipsCount: 1,
      expectedAmount: 130,
    });
  });

  it('cash short of the bill plus the tip is refused', async () => {
    const { service } = setup([OPEN_DRAWER]);
    await expect(
      service.createPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        amount: 100,
        method: 'cash',
        cashReceived: 110,
        tipAmount: 20,
        idempotencyKey: 'k-tip-short',
      }),
    ).rejects.toThrow(/Cash received is less/);
  });

  it('paymentTip reads the column, else the receipt of an older row', () => {
    expect(paymentTip({ tipAmount: '12.50', receipt: { tipAmount: 99 } })).toBe(
      12.5,
    );
    expect(paymentTip({ tipAmount: 0, receipt: { tipAmount: 15 } })).toBe(15);
    expect(paymentTip({ tipAmount: null, receipt: null })).toBe(0);
    expect(tipFromRequest(-5)).toBe(0);
    expect(tipFromRequest(10.004)).toBe(10);
  });
});

describe('idempotency is unchanged', () => {
  it('a retried cash payment (same key) replays the first, with one payment and no second drawer entry (F2)', async () => {
    const { db, service } = setup([OPEN_DRAWER]);
    const first = await service.createPayment(
      'r-1',
      'staff-1',
      cash(40, 'k-retry'),
    );

    const retry = await service.createPayment(
      'r-1',
      'staff-1',
      cash(40, 'k-retry'),
    );
    expect(retry).toMatchObject({
      idempotentReplay: true,
      payment: { id: first.payment.id },
      remainingBalance: 60,
    });

    // The same key with another body is a client bug: refused.
    await expect(
      service.createPayment('r-1', 'staff-1', cash(30, 'k-retry')),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(db.payments).toHaveLength(1);
    expect(db.cashDrawerSessions[0].cashIn).toHaveLength(1);
    expect(db.orders[0]).toMatchObject({ balanceDue: 60 });
  });

  it('a retried split (same key) is refused and nothing is duplicated', async () => {
    const { db, service } = setup([OPEN_DRAWER]);
    const split = {
      orderId: 'o-1',
      idempotencyKey: 'k-split-retry',
      payments: [
        { method: 'cash', amount: 20, cashReceived: 20 },
        { method: 'card', amount: 20 },
      ],
    } as never;
    await service.createSplitPayment('r-1', 'staff-1', split);

    await expect(
      service.createSplitPayment('r-1', 'staff-1', split),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(db.payments).toHaveLength(2);
    expect(db.orders[0]).toMatchObject({ balanceDue: 60 });
  });
});

describe('cash refund with no drawer open', () => {
  const paidCash = {
    id: 'p-cash',
    businessId: 'r-1',
    orderId: 'o-1',
    orderNumber: 'ORD-1',
    paymentNumber: 'PAY-CASH',
    amount: 100,
    status: 'completed',
    method: 'cash',
  };

  function paidSetup(
    sessions: Array<Record<string, unknown>>,
    settings: Record<string, unknown> = {},
  ) {
    const db = createFakeMoneyDb({
      orders: [{ ...pendingOrder(), paymentStatus: 'paid', balanceDue: 0 }],
      restaurants: [{ ...RESTAURANT, settings }],
      payments: [paidCash],
      cashDrawerSessions: sessions,
    });
    const service = new PaymentService(
      db.client,
      {
        generateInvoiceNumberInTx: (tx: never, id: string) =>
          assignInvoiceNumberInTx(tx, id),
      } as never,
      new CashDrawerService(db.client),
      {} as never,
      {} as never,
    );
    return { db, service };
  }

  it('refunds, and warns when the business keeps drawers', async () => {
    const { db, service } = paidSetup([CLOSED_DRAWER]);
    const res = await service.processRefund('r-1', 'p-cash', 'mgr-1', {
      amount: 30,
      refundMethod: 'cash',
      idempotencyKey: 'rk-1',
    } as never);
    expect(res).toMatchObject({
      refundAmount: 30,
      drawerRecorded: false,
      drawerWarning: {
        code: 'CASH_NOT_IN_DRAWER',
        message: expect.stringMatching(/refund/),
      },
    });
    expect(db.refunds[0]).toMatchObject({ status: 'completed' });
  });

  it('CQ-3: a cash refund with no drawer warns even before any drawer was opened', async () => {
    const { service } = paidSetup([]);
    const res = await service.processRefund('r-1', 'p-cash', 'mgr-1', {
      amount: 30,
      refundMethod: 'cash',
      idempotencyKey: 'rk-2',
    } as never);
    expect(res).toMatchObject({
      drawerRecorded: false,
      drawerWarning: { code: 'CASH_NOT_IN_DRAWER' },
    });
  });

  it('refunds without a warning when the owner opted out of drawers', async () => {
    const { service } = paidSetup([], { cashDrawerRequired: false });
    const res = await service.processRefund('r-1', 'p-cash', 'mgr-1', {
      amount: 30,
      refundMethod: 'cash',
      idempotencyKey: 'rk-3',
    } as never);
    expect(res).toMatchObject({ drawerRecorded: false });
    expect(res).not.toHaveProperty('drawerWarning');
  });
});

describe('refunding a card / UPI payment in cash (QA P2-13)', () => {
  const paid = (method: string) => ({
    id: `p-${method}`,
    businessId: 'r-1',
    orderId: 'o-1',
    orderNumber: 'ORD-1',
    paymentNumber: `PAY-${method}`,
    amount: 100,
    status: 'completed',
    method,
  });
  function refundSetup(method: string) {
    const db = createFakeMoneyDb({
      orders: [{ ...pendingOrder(), paymentStatus: 'paid', balanceDue: 0 }],
      restaurants: [RESTAURANT],
      payments: [paid(method)],
      cashDrawerSessions: [
        { ...OPEN_DRAWER, cashIn: [], cashOut: [], openingAmount: 500 },
      ],
    });
    const service = new PaymentService(
      db.client,
      {
        generateInvoiceNumberInTx: (tx: never, id: string) =>
          assignInvoiceNumberInTx(tx, id),
      } as never,
      new CashDrawerService(db.client),
      {} as never,
      {} as never,
    );
    return { db, service };
  }

  it.each(['card', 'upi'])(
    'a %s payment refunded in cash needs a reason (400 REFUND_CASH_REASON_REQUIRED), nothing written',
    async (method) => {
      const { db, service } = refundSetup(method);
      const err = await service
        .processRefund('r-1', `p-${method}`, 'mgr-1', {
          amount: 30,
          refundMethod: 'cash',
          reason: '   ',
          idempotencyKey: `rk-${method}-1`,
        } as never)
        .then(
          () => null,
          (e: { getStatus: () => number; getResponse: () => unknown }) => e,
        );
      expect(err?.getStatus()).toBe(400);
      expect(err?.getResponse()).toMatchObject({
        code: 'REFUND_CASH_REASON_REQUIRED',
        details: { paidBy: method },
      });
      expect(db.refunds).toHaveLength(0);
      expect(db.cashDrawerSessions[0].cashOut).toEqual([]);
    },
  );

  it('with a reason it refunds, takes the cash out of the drawer, warns and audits', async () => {
    const { db, service } = refundSetup('card');
    const res = await service.processRefund('r-1', 'p-card', 'mgr-1', {
      amount: 30,
      refundMethod: 'cash',
      reason: 'Card machine down, guest wanted cash',
      idempotencyKey: 'rk-card-2',
    } as never);
    expect(res).toMatchObject({
      refundAmount: 30,
      drawerRecorded: true,
      refundWarning: { code: 'REFUND_CASH_FOR_NON_CASH', paidBy: 'card' },
    });
    expect(db.cashDrawerSessions[0].cashOut).toEqual([
      expect.objectContaining({ type: 'refund', amount: 30 }),
    ]);
    expect(
      db.auditLogs.find((a) => a.action === 'payment.refund')?.details,
    ).toMatchObject({ cashForNonCash: { paidBy: 'card' } });
  });

  it('a cash payment refunded in cash, or a card refunded to the card, carries no warning', async () => {
    const { service } = refundSetup('card');
    const res = await service.processRefund('r-1', 'p-card', 'mgr-1', {
      amount: 10,
      refundMethod: 'card',
      idempotencyKey: 'rk-card-3',
    } as never);
    expect(res).not.toHaveProperty('refundWarning');
    expect(PaymentService.isCashRefundOfNonCash('cash', 'cash')).toBe(false);
    expect(PaymentService.isCashRefundOfNonCash('aggregator', 'cash')).toBe(
      false,
    );
    expect(PaymentService.isCashRefundOfNonCash('wallet', 'cash')).toBe(true);
  });
});
