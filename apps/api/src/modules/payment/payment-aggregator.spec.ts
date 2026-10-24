/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
// AG-02: money paid to Swiggy/Zomato is a receivable settled by the app's
// payout. On the in-memory money db (real transactions, row locks, keys):
// staff can never record it, it never touches a cash drawer, an app order
// is refunded only back to the app, and a 9(5) order never takes a number
// from the tax-invoice series, so it never gets a GST credit note either.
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
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT-TEST',
}));

import { BadRequestException, Logger } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import { settleGatewayPayment } from 'src/lib/payments/gateway-settlement.util';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const RESTAURANT = {
  id: 'r-1',
  timezone: 'Asia/Kolkata',
  settings: {
    tax: {
      enabled: true,
      regime: 'gst_india',
      invoicePrefix: 'INV',
      financialYearStart: 4,
    },
  },
};

/** A Swiggy order as the order create leaves it: paid to the app. */
const appOrder = (over: Record<string, unknown> = {}) => ({
  id: 'o-app',
  businessId: 'r-1',
  orderNumber: 'ORD-APP',
  orderSource: 'aggregator',
  channel: 'swiggy',
  externalOrderId: '4521',
  taxRegime: 'ecom_9_5',
  paymentStatus: 'paid',
  status: 'completed',
  balanceDue: 0,
  invoiceNumber: null,
  invoicedAt: new Date(),
  pricing: { subtotal: 600, taxRate: 0, taxAmount: 0, total: 600 },
  ...over,
});

const appPayment = () => ({
  id: 'p-app',
  businessId: 'r-1',
  orderId: 'o-app',
  orderNumber: 'ORD-APP',
  paymentNumber: 'PAY-APP',
  amount: 600,
  method: 'aggregator',
  status: 'completed',
  refunds: [],
});

function setup(seed: { orders?: any[]; payments?: any[] } = {}) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [appOrder()],
    payments: seed.payments ?? [appPayment()],
    restaurants: [RESTAURANT],
    cashDrawerSessions: [{ id: 'd-open', businessId: 'r-1', status: 'open' }],
  });
  const drawer = {
    recordTransaction: jest.fn().mockResolvedValue(true),
    hasOpenSession: jest.fn().mockResolvedValue(true),
    usesDrawers: jest.fn().mockResolvedValue(true),
    unrecordedCashWarning: jest.fn(),
  };
  const generateInvoiceNumberInTx = jest.fn((tx: never, id: string) =>
    assignInvoiceNumberInTx(tx, id),
  );
  const service = new PaymentService(
    db.client,
    { generateInvoiceNumberInTx } as never,
    drawer as never,
    {} as never,
  );
  return { db, service, drawer, generateInvoiceNumberInTx };
}

const codeOf = (e: unknown) =>
  (e as BadRequestException).getResponse() as { code?: string };

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('"Paid to the app" is never recorded by staff', () => {
  it('a single payment with method aggregator is refused before anything is written', async () => {
    const { db, service, drawer } = setup({
      orders: [
        {
          id: 'o-1',
          businessId: 'r-1',
          orderNumber: 'ORD-1',
          paymentStatus: 'pending',
          status: 'active',
          balanceDue: 100,
          invoiceNumber: null,
          pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
        },
      ],
      payments: [],
    });
    const err = await service
      .createPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        amount: 100,
        method: 'aggregator',
        idempotencyKey: 'k-agg-1',
      } as never)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(codeOf(err)).toMatchObject({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
    });
    expect(db.payments).toHaveLength(0);
    expect(drawer.recordTransaction).not.toHaveBeenCalled();
  });

  it('nor as one row of a split', async () => {
    const { db, service } = setup({
      orders: [
        {
          id: 'o-1',
          businessId: 'r-1',
          orderNumber: 'ORD-1',
          paymentStatus: 'pending',
          status: 'active',
          balanceDue: 100,
          invoiceNumber: null,
          pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
        },
      ],
      payments: [],
    });
    const err = await service
      .createSplitPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        idempotencyKey: 'k-split-agg',
        payments: [
          { amount: 50, method: 'cash', cashReceived: 50 },
          { amount: 50, method: 'aggregator' },
        ],
      } as never)
      .catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
    });
    expect(db.payments).toHaveLength(0);
  });

  it('an app order is born paid: no other tender can be added on top', async () => {
    const { service, drawer } = setup();
    const err = await service
      .createPayment('r-1', 'staff-1', {
        orderId: 'o-app',
        amount: 10,
        method: 'cash',
        cashReceived: 10,
        idempotencyKey: 'k-cash-on-app',
      } as never)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(drawer.recordTransaction).not.toHaveBeenCalled();
  });
});

describe('refunds of an app order go back to the app', () => {
  it('a cash refund of an app payment is refused: no money leaves the drawer', async () => {
    const { db, service, drawer } = setup();
    const err = await service
      .processRefund('r-1', 'p-app', 'mgr-1', {
        amount: 100,
        reason: 'item missing',
        refundMethod: 'cash',
        idempotencyKey: 'rf-cash-app',
      } as never)
      .catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
    });
    expect(db.refunds).toHaveLength(0);
    expect(drawer.recordTransaction).not.toHaveBeenCalled();
  });

  it('a refund back to the app is recorded, touches no drawer and gets no credit-note number', async () => {
    const { db, service, drawer } = setup();
    await service.processRefund('r-1', 'p-app', 'mgr-1', {
      amount: 100,
      reason: 'item missing',
      refundMethod: 'aggregator',
      idempotencyKey: 'rf-app-1',
    } as never);
    expect(db.refunds).toHaveLength(1);
    expect(db.refunds[0]).toMatchObject({
      method: 'aggregator',
      status: 'completed',
      amount: 100,
    });
    // No tax invoice was issued for a 9(5) supply, so there is nothing to credit.
    expect(db.refunds[0].creditNoteNumber ?? null).toBeNull();
    expect(drawer.recordTransaction).not.toHaveBeenCalled();
    expect(db.orders[0]).toMatchObject({ paymentStatus: 'partially_refunded' });
  });

  it('only an app payment can be refunded "to the app"', async () => {
    const { db, service } = setup({
      orders: [
        {
          ...appOrder({
            id: 'o-1',
            orderSource: 'pos',
            channel: null,
            externalOrderId: null,
            taxRegime: 'regular',
            invoiceNumber: 'INV/2026-27/0001',
          }),
        },
      ],
      payments: [
        { ...appPayment(), id: 'p-1', orderId: 'o-1', method: 'cash' },
      ],
    });
    const err = await service
      .processRefund('r-1', 'p-1', 'mgr-1', {
        amount: 50,
        reason: 'x',
        refundMethod: 'aggregator',
        idempotencyKey: 'rf-agg-on-cash',
      } as never)
      .catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
    });
    expect(db.refunds).toHaveLength(0);
  });

  it('assertRefundMethod: the payment and the refund method must agree', () => {
    expect(() =>
      PaymentService.assertRefundMethod('aggregator', 'aggregator'),
    ).not.toThrow();
    expect(() =>
      PaymentService.assertRefundMethod('cash', 'cash'),
    ).not.toThrow();
    expect(() =>
      PaymentService.assertRefundMethod('upi', 'other'),
    ).not.toThrow();
    for (const [paid, refund] of [
      ['aggregator', 'cash'],
      ['aggregator', 'card'],
      ['aggregator', 'other'],
      ['card', 'aggregator'],
    ]) {
      expect(() => PaymentService.assertRefundMethod(paid, refund)).toThrow(
        BadRequestException,
      );
    }
  });
});

describe('an app order can never reopen for till money (review B1)', () => {
  it('a reopened app order (pending) still takes no cash, and the drawer is untouched', async () => {
    const { db, service, drawer } = setup({
      orders: [
        appOrder({
          paymentStatus: 'pending',
          status: 'active',
          balanceDue: 600,
          invoicedAt: null,
        }),
      ],
      payments: [],
    });
    const err = await service
      .createPayment('r-1', 'staff-1', {
        orderId: 'o-app',
        amount: 600,
        method: 'cash',
        cashReceived: 600,
        idempotencyKey: 'k-cash-reopen',
      } as never)
      .catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
    });
    expect(db.payments).toHaveLength(0);
    expect(drawer.recordTransaction).not.toHaveBeenCalled();
  });

  it('nor a split', async () => {
    const { db, service } = setup({
      orders: [
        appOrder({
          paymentStatus: 'pending',
          status: 'active',
          balanceDue: 600,
        }),
      ],
      payments: [],
    });
    const err = await service
      .createSplitPayment('r-1', 'staff-1', {
        orderId: 'o-app',
        idempotencyKey: 'k-split-reopen',
        payments: [
          { amount: 300, method: 'cash', cashReceived: 300 },
          { amount: 300, method: 'upi' },
        ],
      } as never)
      .catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
    });
    expect(db.payments).toHaveLength(0);
  });

  it("a refunded payment to the app can't be deleted (that would reopen the order)", async () => {
    const { db, service } = setup({
      payments: [{ ...appPayment(), status: 'refunded' }],
    });
    const err = await service
      .softDelete('r-1', 'p-app', 'mgr-1')
      .catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({
      code: 'AGGREGATOR_PAYMENT_NOT_MANUAL',
    });
    expect(db.payments[0].deletedAt ?? null).toBeNull();
    expect(db.orders[0]).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
    });
  });
});

describe('invoice numbers: a 9(5) order never takes one', () => {
  it('a gateway capture that settles an ecom_9_5 order assigns no number', async () => {
    const db = createFakeMoneyDb({
      orders: [
        appOrder({
          paymentStatus: 'pending',
          status: 'active',
          balanceDue: 600,
          invoicedAt: null,
          auditTrail: [],
        }),
      ],
    });
    const assign = jest.fn().mockResolvedValue('INV/2026-27/0099');
    const outcome = await settleGatewayPayment(db.client as never, {
      businessId: 'r-1',
      orderId: 'o-app',
      idempotencyKey: 'rzp-app-1',
      gateway: 'razorpay',
      amount: 600,
      currency: 'INR',
      method: 'upi',
      settledVia: 'webhook',
      performedBy: 'razorpay',
      paymentNumber: 'PAY-RZP-1',
      assignInvoiceNumber: assign,
    });
    expect(outcome).toMatchObject({ kind: 'applied', invoiceNumber: null });
    expect(assign).not.toHaveBeenCalled();
    expect(db.orders[0].invoiceNumber ?? null).toBeNull();
  });

  it('the same capture on a regular order does take the next number', async () => {
    const db = createFakeMoneyDb({
      orders: [
        appOrder({
          id: 'o-1',
          orderSource: 'pos',
          channel: null,
          externalOrderId: null,
          taxRegime: 'regular',
          paymentStatus: 'pending',
          status: 'active',
          balanceDue: 600,
          invoicedAt: null,
          auditTrail: [],
        }),
      ],
    });
    const assign = jest.fn().mockResolvedValue('INV/2026-27/0099');
    await settleGatewayPayment(db.client as never, {
      businessId: 'r-1',
      orderId: 'o-1',
      idempotencyKey: 'rzp-pos-1',
      gateway: 'razorpay',
      amount: 600,
      currency: 'INR',
      method: 'upi',
      settledVia: 'webhook',
      performedBy: 'razorpay',
      paymentNumber: 'PAY-RZP-2',
      assignInvoiceNumber: assign,
    });
    expect(assign).toHaveBeenCalledTimes(1);
    expect(db.orders[0].invoiceNumber).toBe('INV/2026-27/0099');
  });

  it('a regular order settled at the till takes the next number', async () => {
    const { db, service, generateInvoiceNumberInTx } = setup({
      orders: [
        appOrder({
          id: 'o-1',
          orderSource: 'pos',
          channel: null,
          externalOrderId: null,
          taxRegime: 'regular',
          paymentStatus: 'pending',
          status: 'active',
          balanceDue: 600,
          invoicedAt: null,
        }),
      ],
      payments: [],
    });
    await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 600,
      method: 'upi',
      idempotencyKey: 'k-upi-pos',
    } as never);
    expect(generateInvoiceNumberInTx).toHaveBeenCalledTimes(1);
    expect(db.orders[0].invoiceNumber).toMatch(/^INV/);
  });
});
