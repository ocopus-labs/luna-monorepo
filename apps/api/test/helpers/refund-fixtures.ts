/* eslint-disable @typescript-eslint/no-unsafe-argument -- the fake db's client is untyped */
/**
 * CH-12: shared fixtures for the refund characterisation specs. A business
 * with GST invoicing, an invoiced order and a payment on it, all on the
 * in-memory money db (`fake-money-db`), and the real `PaymentService` built
 * over it with stub gateways, drawer and (optional) stock returns.
 */
import { PaymentService } from 'src/modules/payment/payment.service';
import { createFakeMoneyDb, type FakeMoneyDb } from './fake-money-db';

type Row = Record<string, unknown>;

export const REFUND_BUSINESS = {
  id: 'r-1',
  timezone: 'Asia/Kolkata',
  settings: {
    tax: { enabled: true, invoicePrefix: 'INV', financialYearStart: 4 },
  },
};

/** A paid, invoiced order of 100 (no tax), customer c-1. */
export function refundOrder(overrides: Row = {}): Row {
  return {
    id: 'o-1',
    businessId: 'r-1',
    orderNumber: 'ORD-1',
    paymentStatus: 'paid',
    status: 'completed',
    balanceDue: 0,
    invoiceNumber: 'INV2627/000007',
    customerId: 'c-1',
    currency: 'INR',
    pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
    ...overrides,
  };
}

/** A settled payment of 100 on o-1 (cash unless overridden). */
export function refundPayment(overrides: Row = {}): Row {
  return {
    id: 'p-1',
    businessId: 'r-1',
    orderId: 'o-1',
    orderNumber: 'ORD-1',
    paymentNumber: 'PAY-1',
    amount: 100,
    method: 'cash',
    status: 'completed',
    currency: 'INR',
    refunds: [],
    ...overrides,
  };
}

/** The same payment as settled through Razorpay (it has the gateway's id). */
export function razorpayPayment(overrides: Row = {}): Row {
  return refundPayment({
    method: 'upi',
    gateway: 'razorpay',
    gatewayType: 'razorpay',
    gatewayPaymentId: 'pay_rzp_1',
    ...overrides,
  });
}

/** Optional collaborators of the service under test. */
export interface RefundServiceOptions {
  razorpay?: unknown;
  stripe?: unknown;
  restock?: unknown;
}

/** A Razorpay stub that finds nothing and creates `rfnd_1`. */
export function razorpayStub() {
  return {
    findRefundByKeyForBusiness: jest.fn().mockResolvedValue(null),
    createRefundForBusiness: jest
      .fn()
      .mockResolvedValue({ id: 'rfnd_1', status: 'processed' }),
  };
}

/** The money db seeded with one order and the given payments and refunds. */
export function refundDb(seed: {
  orders?: Row[];
  payments?: Row[];
  refunds?: Row[];
}): FakeMoneyDb {
  return createFakeMoneyDb({
    orders: seed.orders ?? [refundOrder()],
    payments: seed.payments ?? [refundPayment()],
    refunds: seed.refunds ?? [],
    restaurants: [REFUND_BUSINESS],
  });
}

/** The real service over `db`, with a drawer that always records. */
export function refundService(
  db: FakeMoneyDb,
  options: RefundServiceOptions = {},
) {
  const drawer = {
    recordTransaction: jest.fn().mockResolvedValue(true),
    unrecordedCashWarning: jest.fn().mockResolvedValue(undefined),
  };
  const service = new PaymentService(
    db.client,
    { generateInvoiceNumberInTx: jest.fn().mockResolvedValue(null) } as never,
    drawer as never,
    options.razorpay as never,
    options.stripe as never,
    undefined,
    options.restock as never,
  );
  return { service, drawer };
}

let keySeq = 0;

/** A refund body with a fresh client idempotency key. */
export function refundBody(
  amount: number,
  refundMethod: string,
  extra: Row = {},
) {
  return {
    amount,
    reason: 'returned',
    refundMethod,
    idempotencyKey: `ch12-key-${++keySeq}`,
    ...extra,
  } as never;
}
