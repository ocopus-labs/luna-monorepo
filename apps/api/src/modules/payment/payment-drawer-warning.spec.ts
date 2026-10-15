// Load the real PaymentService + CashDrawerService against the in-memory money
// db (same harness as payment-gateway-refund.spec.ts).
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('src/modules/tax', () => ({ TaxService: class TaxService {} }));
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
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

/**
 * Load benchmark bug #5: cash taken with no drawer open was left out of every
 * drawer count and nothing told the cashier. The payment must still succeed
 * (drawers are optional), but the response now says so: `drawerRecorded:
 * false` always, plus a ready-to-show `drawerWarning` when the business keeps
 * drawers (has opened one before).
 */

const RESTAURANT = { id: 'r-1', settings: {} };

const pendingOrder = () => ({
  id: 'o-1',
  restaurantId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: 100,
  invoiceNumber: null,
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
});

const OPEN_DRAWER = {
  id: 'd-open',
  restaurantId: 'r-1',
  status: 'open',
};
const CLOSED_DRAWER = {
  id: 'd-closed',
  restaurantId: 'r-1',
  status: 'closed',
};
const OTHER_BUSINESS_DRAWER = {
  id: 'd-other',
  restaurantId: 'r-other',
  status: 'closed',
};

function setup(cashDrawerSessions: Array<Record<string, unknown>>) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [pendingOrder()],
    restaurants: [RESTAURANT],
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

describe('cash payment with no drawer open (bench #5)', () => {
  it('a business that keeps drawers: payment succeeds, flag false, warning CASH_NOT_IN_DRAWER', async () => {
    const { db, service } = setup([CLOSED_DRAWER]);

    const res = await service.createPayment('r-1', 'staff-1', cash(40));

    expect(res).toMatchObject({
      message: 'Payment processed successfully',
      orderPaymentStatus: 'partial',
      remainingBalance: 60,
      drawerRecorded: false,
      drawerWarning: {
        code: 'CASH_NOT_IN_DRAWER',
        message: expect.stringMatching(/No cash drawer is open/),
      },
    });
    expect(db.payments).toHaveLength(1);
    expect(db.payments[0]).toMatchObject({ method: 'cash', amount: 40 });
    expect(db.orders[0]).toMatchObject({ balanceDue: 60 });
    // Nothing was pushed into the closed session.
    expect(db.cashDrawerSessions[0].cashIn).toEqual([]);
  });

  it('a business that never used drawers: payment succeeds, flag false, no warning', async () => {
    // Another business's drawer must not count as this one using drawers.
    const { db, service } = setup([OTHER_BUSINESS_DRAWER]);

    const res = await service.createPayment('r-1', 'staff-1', cash(40));

    expect(res).toMatchObject({ drawerRecorded: false });
    expect(res).not.toHaveProperty('drawerWarning');
    expect(db.payments).toHaveLength(1);
  });

  it('a failing warning lookup never fails the recorded payment', async () => {
    const { db, service, cashDrawer } = setup([CLOSED_DRAWER]);
    jest
      .spyOn(cashDrawer, 'unrecordedCashWarning')
      .mockRejectedValue(new Error('boom'));

    const res = await service.createPayment('r-1', 'staff-1', cash(40));

    expect(res).toMatchObject({ drawerRecorded: false });
    expect(res).not.toHaveProperty('drawerWarning');
    expect(db.payments).toHaveLength(1);
  });

  it('a card payment carries neither the flag nor a warning', async () => {
    const { service } = setup([CLOSED_DRAWER]);
    const res = await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 40,
      method: 'card',
      idempotencyKey: 'k-card',
    });
    expect(res).not.toHaveProperty('drawerRecorded');
    expect(res).not.toHaveProperty('drawerWarning');
  });

  it('a split with a cash part is flagged and warned; the whole split is recorded', async () => {
    const { db, service } = setup([CLOSED_DRAWER]);

    const res = await service.createSplitPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      idempotencyKey: 'k-split',
      payments: [
        { method: 'cash', amount: 50, cashReceived: 50 },
        { method: 'card', amount: 50 },
      ],
    } as never);

    expect(res).toMatchObject({
      orderPaymentStatus: 'paid',
      remainingBalance: 0,
      drawerRecorded: false,
      drawerWarning: { code: 'CASH_NOT_IN_DRAWER' },
    });
    expect(db.payments).toHaveLength(2);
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
    const { db, service } = setup([CLOSED_DRAWER]);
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
    restaurantId: 'r-1',
    orderId: 'o-1',
    orderNumber: 'ORD-1',
    paymentNumber: 'PAY-CASH',
    amount: 100,
    status: 'completed',
    method: 'cash',
  };

  function paidSetup(sessions: Array<Record<string, unknown>>) {
    const db = createFakeMoneyDb({
      orders: [{ ...pendingOrder(), paymentStatus: 'paid', balanceDue: 0 }],
      restaurants: [RESTAURANT],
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

  it('refunds without a warning when the business never used drawers', async () => {
    const { service } = paidSetup([]);
    const res = await service.processRefund('r-1', 'p-cash', 'mgr-1', {
      amount: 30,
      refundMethod: 'cash',
      idempotencyKey: 'rk-2',
    } as never);
    expect(res).toMatchObject({ drawerRecorded: false });
    expect(res).not.toHaveProperty('drawerWarning');
  });
});
