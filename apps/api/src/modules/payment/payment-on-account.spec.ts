/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
// RX-31: the `on_account` tender on the in-memory money db (real
// transaction rollback, row locks, the real cash drawer):
//  - it settles and invoices the bill, runs the limit check in the payment's
//    transaction after the order's lock, stamps the due date, and puts
//    nothing in the drawer (drawer variance unaffected);
//  - a refusal from the check rolls the whole payment back;
//  - online only, on its own (no tip, cash, split), never inside a split;
//  - refunded only back onto the account; a return maps to it;
//  - money figures leave it out and report it as a receivable.
jest.mock('src/modules/inventory', () => ({
  RefundRestockService: class RefundRestockService {},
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
const chargeOnAccountTx = jest.fn();
const lockCustomerForCredit = jest.fn();
jest.mock('src/lib/receivables', () => ({
  ...jest.requireActual('src/lib/receivables'),
  chargeOnAccountTx: (...args: unknown[]) => chargeOnAccountTx(...args),
  lockCustomerForCredit: (...args: unknown[]) => lockCustomerForCredit(...args),
}));

import { ConflictException, Logger } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import { foldPaymentSummary } from './payment-summary';
import { drawerTotals } from 'src/modules/cash-drawer/cash-drawer.totals';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const BUSINESS = {
  id: 'r-1',
  timezone: 'Asia/Kolkata',
  settings: {
    tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 4 },
  },
};

const newOrder = (
  id: string,
  total: number,
  customerId: string | null = 'c-1',
) => ({
  id,
  businessId: 'r-1',
  orderNumber: `ORD-${id}`,
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: total,
  invoiceNumber: null,
  customerId,
  dueDate: null,
  pricing: { subtotal: total, taxRate: 0, taxAmount: 0, total },
});

const OPEN_DRAWER = {
  id: 'd-open',
  businessId: 'r-1',
  status: 'open',
  openingAmount: 1000,
};

function setup() {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [newOrder('o-1', 600), newOrder('o-2', 400)],
    payments: [],
    restaurants: [BUSINESS],
    cashDrawerSessions: [OPEN_DRAWER],
  });
  const cashDrawer = new CashDrawerService(db.client);
  const drawerSpy = jest.spyOn(cashDrawer, 'recordTransaction');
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
  return { db, service, drawerSpy };
}

let seq = 0;
const onAccount = (orderId: string, amount: number, extra: object = {}) => ({
  orderId,
  amount,
  method: 'on_account' as const,
  idempotencyKey: `k-oa-${++seq}`,
  ...extra,
});

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'resolved';
  } catch (e: any) {
    return e?.response?.code ?? e?.message;
  }
};

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  chargeOnAccountTx.mockReset();
  lockCustomerForCredit.mockReset();
  lockCustomerForCredit.mockResolvedValue({ id: 'c-1', status: 'active' });
  chargeOnAccountTx.mockResolvedValue({
    dueDate: new Date('2026-11-10T00:00:00.000Z'),
    balanceAfter: 600,
  });
});
afterEach(() => jest.restoreAllMocks());

describe('RX-31 on account at the till', () => {
  it('settles and invoices the bill, checks the limit after the order lock, stamps the due date, no drawer entry', async () => {
    const { db, service, drawerSpy } = setup();
    const res = await service.createPayment(
      'r-1',
      'staff-1',
      onAccount('o-1', 600),
      { actorRole: 'staff' },
    );
    expect(res.orderPaymentStatus).toBe('paid');
    expect(drawerSpy).not.toHaveBeenCalled();
    expect(
      (res as { drawerRecorded?: boolean }).drawerRecorded,
    ).toBeUndefined();
    const order = db.orders.find((o) => o.id === 'o-1')!;
    expect(order.invoiceNumber).toMatch(/^INV/);
    expect(order.dueDate).toEqual(new Date('2026-11-10T00:00:00.000Z'));
    expect(chargeOnAccountTx).toHaveBeenCalledTimes(1);
    expect(chargeOnAccountTx.mock.calls[0][1]).toMatchObject({
      businessId: 'r-1',
      orderId: 'o-1',
      customerId: 'c-1',
      amount: 600,
      existingDueDate: null,
      timeZone: 'Asia/Kolkata',
      role: 'staff',
    });
    // The order's lock was taken before the check ran.
    expect(db.lockLog[0]).toBe('orders');
    const p = db.payments.find((x) => x.id === res.payment.id)!;
    expect(p.method).toBe('on_account');
    // The drawer's expected cash is untouched.
    const session = db.cashDrawerSessions.find((s) => s.id === 'd-open')!;
    expect(drawerTotals(session as never).expectedAmount).toBe(1000);
  });

  it('a refusal from the limit check rolls the payment back', async () => {
    const { db, service } = setup();
    chargeOnAccountTx.mockRejectedValueOnce(
      new ConflictException({ code: 'ON_ACCOUNT_LIMIT_EXCEEDED' }),
    );
    expect(
      await codeOf(service.createPayment('r-1', 's', onAccount('o-1', 600))),
    ).toBe('ON_ACCOUNT_LIMIT_EXCEEDED');
    expect(db.payments).toHaveLength(0);
    expect(db.orders.find((o) => o.id === 'o-1')!.paymentStatus).toBe(
      'pending',
    );
  });

  it('carries no tip, cash handed over or split share; never offline; never inside a split', async () => {
    const { service } = setup();
    expect(
      await codeOf(
        service.createPayment(
          'r-1',
          's',
          onAccount('o-1', 600, { tipAmount: 10 }),
        ),
      ),
    ).toBe('ON_ACCOUNT_TENDER_INVALID');
    expect(
      await codeOf(
        service.createPayment(
          'r-1',
          's',
          onAccount('o-1', 600, { cashReceived: 600 }),
        ),
      ),
    ).toBe('ON_ACCOUNT_TENDER_INVALID');
    expect(
      await codeOf(
        service.createPayment('r-1', 's', onAccount('o-1', 600), undefined, {
          online: false,
          fields: {},
        } as never),
      ),
    ).toBe('ON_ACCOUNT_OFFLINE_NOT_ALLOWED');
    expect(
      await codeOf(
        service.createSplitPayment('r-1', 's', {
          orderId: 'o-1',
          idempotencyKey: 'k-split-oa',
          payments: [
            { method: 'cash', amount: 300 },
            { method: 'on_account', amount: 300 },
          ],
        } as never),
      ),
    ).toBe('ON_ACCOUNT_TENDER_INVALID');
    expect(chargeOnAccountTx).not.toHaveBeenCalled();
  });

  it('only the whole balance goes on account (the bill is invoiced with it)', async () => {
    const { db, service } = setup();
    expect(
      await codeOf(service.createPayment('r-1', 's', onAccount('o-1', 300))),
    ).toBe('ON_ACCOUNT_TENDER_INVALID');
    expect(chargeOnAccountTx).not.toHaveBeenCalled();
    expect(db.payments).toHaveLength(0);
  });

  it('a refund back onto the account takes the customer lock after the order and payment locks', async () => {
    const { db, service } = setup();
    const res = await service.createPayment('r-1', 's', onAccount('o-1', 600));
    db.lockLog.length = 0;
    await service.processRefund('r-1', res.payment.id, 'mgr-1', {
      amount: 100,
      refundMethod: 'on_account',
      reason: 'Returned one',
      idempotencyKey: 'k-oa-refund-1',
    } as never);
    expect(lockCustomerForCredit).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      'c-1',
    );
    expect(db.lockLog[0]).toBe('orders');
    const refund = db.refunds.find((r) => r.paymentId === res.payment.id)!;
    expect(refund.method).toBe('on_account');
    // No money left the drawer.
    const session = db.cashDrawerSessions.find((x) => x.id === 'd-open')!;
    expect(drawerTotals(session as never).expectedAmount).toBe(1000);
  });

  it('a refunded on-account payment with receipts applied stays (checked inside the delete transaction)', async () => {
    const { db, service } = setup();
    const res = await service.createPayment('r-1', 's', onAccount('o-1', 600));
    await service.processRefund('r-1', res.payment.id, 'mgr-1', {
      amount: 600,
      refundMethod: 'on_account',
      reason: 'Returned all',
      idempotencyKey: 'k-oa-refund-all',
    } as never);
    const count = jest.fn().mockResolvedValue(1);
    (db.client as any).customerReceiptAllocation = { count };
    lockCustomerForCredit.mockClear();
    expect(
      await codeOf(service.softDelete('r-1', res.payment.id, 'mgr-1')),
    ).toBe('ON_ACCOUNT_CUSTOMER_LOCKED');
    expect(count).toHaveBeenCalledWith({
      where: {
        businessId: 'r-1',
        orderId: 'o-1',
        receipt: { voidedAt: null },
      },
    });
    expect(lockCustomerForCredit).toHaveBeenCalledWith(
      expect.anything(),
      'r-1',
      'c-1',
    );
    expect(
      db.payments.find((x) => x.id === res.payment.id)!.deletedAt ?? null,
    ).toBeNull();
  });

  it('is refunded only back onto the account; a return gives on-account value back to the account', () => {
    expect(() =>
      PaymentService.assertRefundMethod('on_account', 'on_account'),
    ).not.toThrow();
    for (const [paid, back] of [
      ['on_account', 'cash'],
      ['on_account', 'card'],
      ['cash', 'on_account'],
    ]) {
      let code = 'ok';
      try {
        PaymentService.assertRefundMethod(paid, back);
      } catch (e: any) {
        code = e.response.code;
      }
      expect([paid, back, code]).toEqual([
        paid,
        back,
        'ON_ACCOUNT_REFUND_TO_ACCOUNT',
      ]);
    }
    for (const asked of ['original', 'cash', 'exchange_credit']) {
      expect(PaymentService.returnRefundMethodFor('on_account', asked)).toBe(
        'on_account',
      );
    }
    expect(PaymentService.returnRefundMethodFor('cash', 'original')).toBe(
      'cash',
    );
  });
});

describe('RX-31 money figures', () => {
  it('on account is a receivable beside the money: never in gross, net or byMethod', () => {
    const s = foldPaymentSummary({
      from: '2026-10-01',
      to: '2026-10-01',
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      asOf: '2026-10-01',
      payments: [
        { method: 'cash', status: 'completed', count: 1, amountMinor: 50_000 },
        {
          method: 'on_account',
          status: 'completed',
          count: 2,
          amountMinor: 120_000,
        },
        {
          method: 'on_account',
          status: 'partially_refunded',
          count: 1,
          amountMinor: 30_000,
        },
      ],
      refunds: [{ method: 'on_account', count: 1, amountMinor: 10_000 }],
      selfReport: { count: 0, amountMinor: 0 },
      pendingRefundMinor: 0,
    });
    expect(s.grossAmount).toBe(500);
    expect(s.netAmount).toBe(500);
    expect(s.refundedAmount).toBe(0);
    expect(s.settledCount).toBe(1);
    expect(
      (s.byMethod as Record<string, { gross: number }>).on_account.gross,
    ).toBe(0);
    expect(s.receivable).toEqual({
      count: 3,
      onAccount: 1500,
      refunds: 100,
      net: 1400,
    });
  });
});
