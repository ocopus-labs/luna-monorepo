// QA-5 P0-1: the money a delivery rider collected at the door becomes a real
// payment. The real PaymentService + CashDrawerService run against the
// in-memory money db (same harness as payment-drawer-warning.spec.ts).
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

const codOrder = () => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderType: 'delivery',
  paymentStatus: 'pending',
  status: 'serving',
  balanceDue: 586.96,
  invoiceNumber: null,
  pricing: {
    subtotal: 559.01,
    taxRate: 5,
    taxAmount: 27.95,
    total: 586.96,
  },
});

const OPEN_DRAWER = { id: 'd-open', businessId: 'r-1', status: 'open' };

function setup(cashDrawerSessions: Array<Record<string, unknown>>) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: [codOrder()],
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
  return { db, service };
}

const collect = (
  over: Partial<Parameters<PaymentService['recordDeliveryCollection']>[1]> = {},
) => ({
  orderId: 'o-1',
  deliveryId: 'dl-1',
  driverId: 'drv-1',
  method: 'cash' as const,
  amount: 586.96,
  idempotencyKey: 'key-0001',
  ...over,
});

describe('rider collection: cash (QA-5)', () => {
  it('with a drawer open: one payment, the order paid and invoiced, the cash in the open drawer', async () => {
    const { db, service } = setup([OPEN_DRAWER]);
    const res = await service.recordDeliveryCollection('r-1', collect());

    expect(res).toMatchObject({
      orderPaymentStatus: 'paid',
      remainingBalance: 0,
      drawerRecorded: true,
    });
    expect(db.payments).toHaveLength(1);
    expect(db.payments[0]).toMatchObject({
      method: 'cash',
      status: 'completed',
      // No staff user took it: the rider link did.
      processedBy: null,
      idempotencyKey: 'delivery:dl-1:key-0001',
    });
    expect(Number(db.payments[0].amount)).toBe(586.96);
    expect(db.payments[0].verification ?? null).toBeNull();
    expect(db.payments[0].receipt).toMatchObject({
      collectedBy: 'rider',
      deliveryId: 'dl-1',
    });
    expect(db.orders[0]).toMatchObject({
      paymentStatus: 'paid',
      balanceDue: 0,
    });
    // Invoiced inside the payment's transaction (GST in the return).
    expect(db.orders[0].invoiceNumber).toEqual(expect.any(String));
    expect(db.orders[0].invoicedAt).toEqual(expect.any(Date));
    expect(db.cashDrawerSessions[0].cashIn).toEqual([
      expect.objectContaining({
        type: 'payment',
        amount: 586.96,
        paymentId: db.payments[0].id,
        description: expect.stringMatching(/rider/),
      }),
    ]);
    expect(db.auditLogs).toContainEqual(
      expect.objectContaining({
        action: 'payment.create',
        userId: null,
        details: expect.objectContaining({
          via: 'rider_link',
          deliveryId: 'dl-1',
          driverId: 'drv-1',
        }),
      }),
    );
  });

  it('with no drawer open (a business that keeps drawers): late cash in the most recent session, never refused', async () => {
    const closed = {
      id: 'd-closed',
      businessId: 'r-1',
      status: 'closed',
      openedAt: new Date('2026-10-20T03:00:00Z'),
      openingAmount: 500,
      cashIn: [],
      cashOut: [],
      expectedAmount: 500,
      actualAmount: 500,
      difference: 0,
    };
    const { db, service } = setup([closed]);
    const res = await service.recordDeliveryCollection('r-1', collect());

    expect(res).toMatchObject({
      orderPaymentStatus: 'paid',
      drawerRecorded: true,
      lateCash: { sessionId: 'd-closed' },
    });
    const session = db.cashDrawerSessions[0];
    expect(session.cashIn).toEqual([
      expect.objectContaining({ amount: 586.96, late: true }),
    ]);
    // Expected cash recomputed: the rider still owes the drawer this cash.
    expect(Number(session.expectedAmount)).toBeCloseTo(1086.96, 2);
    // No staff user took it: the audit row names none (FK to users).
    expect(db.auditLogs).toContainEqual(
      expect.objectContaining({
        action: 'LATE_CASH',
        resourceId: 'd-closed',
        userId: null,
        details: expect.objectContaining({ via: 'rider_link' }),
      }),
    );
  });

  it('a business that never used drawers: recorded with no drawer', async () => {
    const { db, service } = setup([]);
    const res = await service.recordDeliveryCollection('r-1', collect());
    expect(res).toMatchObject({
      orderPaymentStatus: 'paid',
      drawerRecorded: false,
    });
    expect(db.payments).toHaveLength(1);
  });
});

describe('rider collection: UPI (QA-5)', () => {
  it('is a UPI payment marked to verify, settling the order, nothing in the drawer', async () => {
    const { db, service } = setup([OPEN_DRAWER]);
    const res = await service.recordDeliveryCollection(
      'r-1',
      collect({ method: 'upi', idempotencyKey: 'key-upi-1' }),
    );
    expect(res).toMatchObject({ orderPaymentStatus: 'paid' });
    expect(db.payments[0]).toMatchObject({
      method: 'upi',
      verification: 'unverified',
    });
    expect(db.cashDrawerSessions[0].cashIn ?? []).toEqual([]);
    // It shows up in Payments › UPI to verify.
    const list = await service.listUpiToVerify('r-1');
    expect(list.openCount).toBe(1);
    expect(list.items[0]).toMatchObject({
      paymentId: db.payments[0].id,
      verification: 'unverified',
    });
  });
});

describe('rider collection: amounts and retries (QA-5)', () => {
  it('more than the balance due is refused, nothing written', async () => {
    const { db, service } = setup([OPEN_DRAWER]);
    await expect(
      service.recordDeliveryCollection('r-1', collect({ amount: 600 })),
    ).rejects.toThrow(/exceeds balance due/);
    expect(db.payments).toHaveLength(0);
    expect(db.orders[0].balanceDue).toBe(586.96);
  });

  it('an offline retry with the same key replays: one payment, one drawer entry, one invoice number', async () => {
    const { db, service } = setup([OPEN_DRAWER]);
    const first = await service.recordDeliveryCollection('r-1', collect());
    const invoice = db.orders[0].invoiceNumber;
    const again = await service.recordDeliveryCollection('r-1', collect());

    expect(again).toMatchObject({
      idempotentReplay: true,
      payment: { id: first.payment.id },
    });
    expect(db.payments).toHaveLength(1);
    expect(db.cashDrawerSessions[0].cashIn).toHaveLength(1);
    expect(db.orders[0].invoiceNumber).toBe(invoice);
    expect(
      await service.findDeliveryCollection('r-1', 'dl-1', 'key-0001'),
    ).toMatchObject({ id: first.payment.id });
  });

  it('the same key with another body is refused (409)', async () => {
    const { db, service } = setup([OPEN_DRAWER]);
    await service.recordDeliveryCollection('r-1', collect());
    await expect(
      service.recordDeliveryCollection('r-1', collect({ method: 'upi' })),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(db.payments).toHaveLength(1);
  });

  it('keys are per delivery: the same client key on another delivery is another collection', () => {
    expect(PaymentService.deliveryCollectionKey('dl-1', 'k')).not.toBe(
      PaymentService.deliveryCollectionKey('dl-2', 'k'),
    );
  });
});

describe('rider collection: concurrent resends (QA-5 money review)', () => {
  it('a send that committed while this one waited on the order lock is replayed, not refused', async () => {
    const { db, service } = setup([OPEN_DRAWER]);
    const first = await service.recordDeliveryCollection('r-1', collect());
    // The race window: this send's pre-check ran before the other committed.
    jest.spyOn(db.client.payment, 'findFirst').mockResolvedValueOnce(null);
    const again = await service.recordDeliveryCollection('r-1', collect());
    expect(again).toMatchObject({
      idempotentReplay: true,
      payment: { id: first.payment.id },
    });
    expect(db.payments).toHaveLength(1);
    expect(db.cashDrawerSessions[0].cashIn).toHaveLength(1);
  });
});
