// CH-FX1: the latent payment bugs CH-11 reported (and preserved).
//  5. A split's cash change and its "cash short" check round like a single
//     payment's.
//  6. Only the request-key constraints mean "already processed".
//  7. Cash received 0 means "not stated" (the exact amount) on single, split
//     and instant-sale tenders alike: the till never sends 0 (an empty
//     keypad is sent as nothing, i.e. exact).
// The real PaymentService + CashDrawerService on the in-memory money db (as
// payment-drawer-warning.spec).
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

import { BadRequestException, ConflictException } from '@nestjs/common';
import { PaymentService } from './payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import { createFakeMoneyDb } from '../../../test/helpers/fake-money-db';
import {
  assertInstantSaleTender,
  cashChangeOf,
  isIdempotencyConflict,
} from './tenders';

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

function setup() {
  const db = createFakeMoneyDb({
    orders: [pendingOrder()],
    restaurants: [{ id: 'r-1', settings: {} }],
    cashDrawerSessions: [{ id: 'd-open', businessId: 'r-1', status: 'open' }],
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

/** A split of the 100 bill: a cash part and the rest on card. */
const split = (cash: { amount: number; cashReceived?: number }) =>
  ({
    orderId: 'o-1',
    idempotencyKey: 'k-split',
    payments: [
      { method: 'cash', ...cash },
      { method: 'card', amount: Math.round((100 - cash.amount) * 100) / 100 },
    ],
  }) as never;

/** A P2002 as Prisma 7 + adapter-pg reports it (probed on pos_test). */
const uniqueClash = (index: string) =>
  Object.assign(new Error(`Unique constraint failed on ${index}`), {
    code: 'P2002',
    meta: {
      driverAdapterError: {
        name: 'DriverAdapterError',
        cause: {
          originalCode: '23505',
          kind: 'UniqueConstraintViolation',
          constraint: { index },
          table: 'payments',
        },
      },
      modelName: 'Payment',
    },
  });

describe('CH-FX1 (5): split cash rounds like a single payment', () => {
  it('the change is stored to the paisa (0.10, never 0.09999…)', async () => {
    const { db, service } = setup();
    await service.createSplitPayment(
      'r-1',
      'staff-1',
      split({ amount: 0.2, cashReceived: 0.3 }),
    );
    const cashRow = db.payments.find((p) => p.method === 'cash');
    expect(cashRow?.receipt.change).toBe(0.1);
  });

  it('cash equal to a float-dusty amount is not "short"', async () => {
    const { db, service } = setup();
    await service.createSplitPayment(
      'r-1',
      'staff-1',
      split({ amount: 0.1 + 0.2, cashReceived: 0.3 }),
    );
    expect(db.payments).toHaveLength(2);
    expect(
      db.payments.find((p) => p.method === 'cash')?.receipt.change,
    ).toBeUndefined();
  });

  it('cash that really falls short is still refused, nothing written', async () => {
    const { db, service } = setup();
    await expect(
      service.createSplitPayment(
        'r-1',
        'staff-1',
        split({ amount: 50, cashReceived: 40 }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(db.payments).toHaveLength(0);
  });
});

describe('CH-FX1 (7): cash received 0 is "not stated", everywhere', () => {
  it('cashChangeOf: 0 and absent are not stated; a stated amount rounds', () => {
    expect(cashChangeOf(0, 50)).toBeNull();
    expect(cashChangeOf(undefined, 50)).toBeNull();
    expect(cashChangeOf(null, 50)).toBeNull();
    expect(cashChangeOf(0.3, 0.2)).toBe(0.1);
    expect(cashChangeOf(100, 90, 5)).toBe(5);
    expect(cashChangeOf(40, 50)).toBe(-10);
  });

  it('a split cash part with 0 received is taken as exact (was 400 "short")', async () => {
    const { db, service } = setup();
    await service.createSplitPayment(
      'r-1',
      'staff-1',
      split({ amount: 50, cashReceived: 0 }),
    );
    const cashRow = db.payments.find((p) => p.method === 'cash');
    expect(cashRow?.receipt.change).toBeUndefined();
  });

  it('a single cash payment with 0 received is taken as exact (unchanged)', async () => {
    const { db, service } = setup();
    await service.createPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'cash',
      cashReceived: 0,
      idempotencyKey: 'k-single',
    } as never);
    expect(db.payments).toHaveLength(1);
  });

  it('an instant-sale cash tender with 0 received passes (was 400 "short"); short cash does not', () => {
    expect(() =>
      assertInstantSaleTender(
        { method: 'cash', amount: 50, cashReceived: 0 },
        undefined,
      ),
    ).not.toThrow();
    expect(() =>
      assertInstantSaleTender(
        { method: 'cash', amount: 50, cashReceived: 40 },
        undefined,
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      assertInstantSaleTender(
        { method: 'cash', amount: 50, cashReceived: 50, tipAmount: 5 },
        undefined,
      ),
    ).toThrow(BadRequestException);
  });
});

describe('CH-FX1 (6): only the request-key constraints mean "already processed"', () => {
  it.each([
    ['payments_business_id_idempotency_key_key', true],
    ['refunds_business_id_client_key_key', true],
    ['payments_pkey', true],
    ['payments_payment_number_key', false],
    ['orders_business_id_invoice_number_key', false],
    ['refunds_business_id_credit_note_number_key', false],
  ])('%s → %s', (index, conflict) => {
    expect(isIdempotencyConflict(uniqueClash(index))).toBe(conflict);
  });

  it.each([
    ['refunds_business_id_idempotency_key_key', true],
    ['sync_commands_pkey', true],
    ['orders_business_id_idempotency_key_key', false],
    ['order_rounds_business_id_idempotency_key_key', false],
    ['orders_pkey', false],
    ['business_id_idempotency_key_key', false],
  ])(
    'CH-6b: a request key counts only on payments, refunds, sync_commands: %s → %s',
    (index, conflict) => {
      expect(isIdempotencyConflict(uniqueClash(index))).toBe(conflict);
    },
  );

  it('CH-6b: the `target` form naming another model is not a request key', () => {
    const clash = (modelName: string) => ({
      code: 'P2002',
      meta: { modelName, target: ['business_id', 'idempotency_key'] },
    });
    expect(isIdempotencyConflict(clash('Order'))).toBe(false);
    expect(isIdempotencyConflict(clash('Refund'))).toBe(true);
  });

  it('the `target` field-list form too; never a non-P2002', () => {
    const target = (fields: string[]) => ({
      code: 'P2002',
      meta: { target: fields },
    });
    expect(
      isIdempotencyConflict(target(['business_id', 'idempotency_key'])),
    ).toBe(true);
    expect(isIdempotencyConflict(target(['id']))).toBe(true);
    expect(isIdempotencyConflict(target(['payment_number']))).toBe(false);
    expect(isIdempotencyConflict({ code: 'P2025' })).toBe(false);
    expect(isIdempotencyConflict(null)).toBe(false);
  });

  it('createPayment: a payment-number clash with no winner is rethrown, not 409 "already processed"', async () => {
    const { db, service } = setup();
    const clash = uniqueClash('payments_payment_number_key');
    jest.spyOn(db.client, '$transaction').mockRejectedValue(clash);
    await expect(
      service.createPayment('r-1', 'staff-1', {
        orderId: 'o-1',
        amount: 100,
        method: 'card',
        idempotencyKey: 'k-pn',
      } as never),
    ).rejects.toBe(clash);
  });

  it('createSplitPayment: a payment-number clash is rethrown; the key clash is still 409', async () => {
    const { db, service } = setup();
    const clash = uniqueClash('payments_payment_number_key');
    const spy = jest.spyOn(db.client, '$transaction').mockRejectedValue(clash);
    await expect(
      service.createSplitPayment('r-1', 'staff-1', split({ amount: 50 })),
    ).rejects.toBe(clash);
    spy.mockRejectedValue(
      uniqueClash('payments_business_id_idempotency_key_key'),
    );
    await expect(
      service.createSplitPayment('r-1', 'staff-1', split({ amount: 50 })),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
