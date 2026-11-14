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

import { PaymentService } from './payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import { attachOrderCustomer } from 'src/modules/order/customer/attach-customer';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

/**
 * QA P2-8: loyalty is earned by the payment that settles the bill, inside
 * its transaction, so a cafe that never taps Complete still earns. The earn
 * itself is idempotent on `earn:<orderId>` (completion adds nothing more).
 */

const order = (over: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  customerId: 'c-1',
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: 100,
  invoiceNumber: null,
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
  ...over,
});

function setup(o = order()) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [o],
    restaurants: [{ id: 'r-1', settings: {} }],
  });
  let inTx = 0;
  const realTx = db.client.$transaction.bind(db.client);
  db.client.$transaction = ((fn: (tx: unknown) => Promise<unknown>) =>
    realTx(async (tx: unknown) => {
      inTx += 1;
      try {
        return await fn(tx);
      } finally {
        inTx -= 1;
      }
    })) as never;
  const earns: Array<Record<string, unknown> & { inTx: boolean }> = [];
  const loyalty = {
    earnOnCompletionTx: jest.fn((_tx: unknown, _b: string, o: object) => {
      earns.push({ ...o, inTx: inTx > 0 });
      return Promise.resolve();
    }),
  };
  const service = new PaymentService(
    db.client,
    {
      generateInvoiceNumberInTx: (tx: never, id: string) =>
        assignInvoiceNumberInTx(tx, id),
    } as never,
    new CashDrawerService(db.client),
    undefined,
    undefined,
    undefined,
    undefined,
    loyalty as never,
  );
  return { db, service, loyalty, earns };
}

const card = (amount: number, key: string) => ({
  orderId: 'o-1',
  amount,
  method: 'card' as const,
  idempotencyKey: key,
});

describe('loyalty earned on settlement (QA P2-8)', () => {
  it('a partial payment earns nothing; the payment that settles it earns, in its transaction', async () => {
    const { service, loyalty, earns } = setup();
    await service.createPayment('r-1', 'staff-1', card(40, 'k-1'));
    expect(loyalty.earnOnCompletionTx).not.toHaveBeenCalled();

    await service.createPayment('r-1', 'staff-1', card(60, 'k-2'));
    expect(earns).toEqual([
      expect.objectContaining({
        id: 'o-1',
        customerId: 'c-1',
        status: 'active',
        paymentStatus: 'paid',
        inTx: true,
      }),
    ]);
  });

  it('a split that settles the bill earns', async () => {
    const { service, earns } = setup();
    await service.createSplitPayment('r-1', 'staff-1', {
      orderId: 'o-1',
      idempotencyKey: 'k-split',
      payments: [
        { method: 'card', amount: 50 },
        { method: 'upi', amount: 50 },
      ],
    } as never);
    expect(earns).toHaveLength(1);
    expect(earns[0]).toMatchObject({ paymentStatus: 'paid', inTx: true });
  });

  it('a walk-in (no customer) earns nothing', async () => {
    const { service, loyalty } = setup(order({ customerId: null }));
    await service.createPayment('r-1', 'staff-1', card(100, 'k-3'));
    expect(loyalty.earnOnCompletionTx).not.toHaveBeenCalled();
  });

  it('CQ-26: a customer attached at the till before paying earns on settlement', async () => {
    const { db, service, earns } = setup(
      order({ customerId: null, orderSource: 'online' }),
    );
    // The attach, on the same rows, under the lock the payment also takes.
    await attachOrderCustomer(
      {
        actor: { businessId: 'r-1' as never, userId: 'staff-1' as never },
        orderId: 'o-1' as never,
        customerId: 'c-9',
      },
      {
        withLockedOrder: ((_b: string, _o: string, fn: Function) =>
          db.client.$transaction((tx: any) =>
            tx.order
              .findFirst({ where: { id: 'o-1', businessId: 'r-1' } })
              .then((row: unknown) =>
                fn(
                  {
                    ...tx,
                    customer: {
                      findFirst: jest.fn().mockResolvedValue({ id: 'c-9' }),
                    },
                  },
                  row,
                ),
              ),
          )) as never,
        gateway: { emitOrderUpdated: jest.fn() },
      },
    );
    await service.createPayment('r-1', 'staff-1', card(100, 'k-4'));
    expect(earns).toEqual([
      expect.objectContaining({
        id: 'o-1',
        customerId: 'c-9',
        paymentStatus: 'paid',
        inTx: true,
      }),
    ]);
  });
});
