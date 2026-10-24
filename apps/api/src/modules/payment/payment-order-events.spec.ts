// BE-ORD-03: payment writes announce the order after they commit, and the
// order listener turns that into `order:updated` for the business room.
// payment.service imports RefundRestockService from the inventory barrel,
// which loads controllers/guards the stubbed src/lib/common lacks.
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
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { PaymentService } from './payment.service';
import {
  ORDER_MONEY_CHANGED_EVENT,
  OrderMoneyChangedEvent,
} from 'src/lib/events/order.events';
import { OrderEventListener } from 'src/lib/events/order.listener';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  paymentStatus: 'pending',
  status: 'active',
  balanceDue: 100,
  pricing: { subtotal: 100, taxRate: 0, taxAmount: 0, total: 100 },
  ...overrides,
});

function setup(seed: { orders?: any[]; payments?: any[] } = {}) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [seedOrder()],
    payments: seed.payments ?? [],
    refunds: [],
  });
  const emitter = { emit: jest.fn() };
  const service = new PaymentService(
    db.client,
    {
      generateInvoiceNumber: jest.fn().mockRejectedValue(new Error('off')),
    } as never,
    {
      recordTransaction: jest.fn(),
      hasOpenSession: jest.fn().mockResolvedValue(false),
      usesDrawers: jest.fn().mockResolvedValue(false),
    } as never,
    undefined,
    undefined,
    emitter as never,
  );
  return { db, service, emitter };
}

const emitted = (emitter: { emit: jest.Mock }) =>
  emitter.emit.mock.calls
    .filter(([name]) => name === ORDER_MONEY_CHANGED_EVENT)
    .map(([, e]) => e as OrderMoneyChangedEvent);

describe('BE-ORD-03 payment writes emit order.money_changed after commit', () => {
  it('a cash payment announces its order', async () => {
    const { service, emitter } = setup();
    await service.createPayment('r-1', 'u-1', {
      orderId: 'o-1',
      amount: 100,
      method: 'cash',
      idempotencyKey: 'pay-key-0001',
    } as never);
    expect(emitted(emitter)).toEqual([
      expect.objectContaining({
        businessId: 'r-1',
        orderId: 'o-1',
        cause: 'payment',
      }),
    ]);
  });

  it('a refused payment (overpay) emits nothing', async () => {
    const { service, emitter } = setup();
    await expect(
      service.createPayment('r-1', 'u-1', {
        orderId: 'o-1',
        amount: 500,
        method: 'cash',
        idempotencyKey: 'pay-key-0002',
      } as never),
    ).rejects.toBeDefined();
    expect(emitted(emitter)).toEqual([]);
  });

  it('a cash refund announces its order once; its keyed retry (replay) emits nothing new', async () => {
    const { service, emitter } = setup({
      orders: [seedOrder({ paymentStatus: 'paid', balanceDue: 0 })],
      payments: [
        {
          id: 'p-1',
          businessId: 'r-1',
          orderId: 'o-1',
          orderNumber: 'ORD-1',
          paymentNumber: 'PAY-1',
          amount: 100,
          method: 'cash',
          status: 'completed',
          refunds: [],
        },
      ],
    });
    const body = {
      amount: 30,
      reason: 'cold',
      refundMethod: 'cash',
      idempotencyKey: 'rf-key-0001',
    } as never;
    await service.processRefund('r-1', 'p-1', 'u-1', body);
    await service.processRefund('r-1', 'p-1', 'u-1', body);
    expect(emitted(emitter)).toEqual([
      expect.objectContaining({ orderId: 'o-1', cause: 'refund' }),
    ]);
  });

  it('works without an emitter (no throw)', async () => {
    const db = createFakeMoneyDb({ orders: [seedOrder()], payments: [] });
    const service = new PaymentService(
      db.client,
      {
        generateInvoiceNumber: jest.fn().mockRejectedValue(new Error('off')),
      } as never,
      {
        recordTransaction: jest.fn(),
        hasOpenSession: jest.fn().mockResolvedValue(false),
        usesDrawers: jest.fn().mockResolvedValue(false),
      } as never,
    );
    await expect(
      service.createPayment('r-1', 'u-1', {
        orderId: 'o-1',
        amount: 100,
        method: 'cash',
        idempotencyKey: 'pay-key-0003',
      } as never),
    ).resolves.toBeDefined();
  });
});

describe('OrderEventListener.handleOrderMoneyChanged', () => {
  const make = (prisma: any) => {
    const gateway = { emitOrderUpdated: jest.fn() };
    const listener = new OrderEventListener(
      gateway as never,
      {} as never,
      prisma as never,
    );
    return { listener, gateway };
  };

  it('re-reads the order tenant-scoped and emits order:updated', async () => {
    const order = { id: 'o-1', businessId: 'r-1', status: 'active' };
    const findFirst = jest.fn().mockResolvedValue(order);
    const { listener, gateway } = make({ order: { findFirst } });
    await listener.handleOrderMoneyChanged(
      new OrderMoneyChangedEvent('r-1', 'o-1', 'payment'),
    );
    expect(findFirst.mock.calls[0][0].where).toEqual({
      id: 'o-1',
      businessId: 'r-1',
    });
    expect(gateway.emitOrderUpdated).toHaveBeenCalledWith('r-1', order);
  });

  it('resolves the order from a payment id, within the tenant', async () => {
    const payFind = jest.fn().mockResolvedValue({ orderId: 'o-9' });
    const orderFind = jest.fn().mockResolvedValue({ id: 'o-9' });
    const { listener, gateway } = make({
      payment: { findFirst: payFind },
      order: { findFirst: orderFind },
    });
    await listener.handleOrderMoneyChanged(
      new OrderMoneyChangedEvent('r-1', null, 'refund', 'p-1'),
    );
    expect(payFind.mock.calls[0][0].where).toEqual({
      id: 'p-1',
      businessId: 'r-1',
    });
    expect(gateway.emitOrderUpdated).toHaveBeenCalledWith('r-1', {
      id: 'o-9',
    });
  });

  it('a payment from another tenant (not found) emits nothing', async () => {
    const { listener, gateway } = make({
      payment: { findFirst: jest.fn().mockResolvedValue(null) },
      order: { findFirst: jest.fn() },
    });
    await listener.handleOrderMoneyChanged(
      new OrderMoneyChangedEvent('r-1', null, 'refund', 'p-x'),
    );
    expect(gateway.emitOrderUpdated).not.toHaveBeenCalled();
  });

  it('never throws when the read fails', async () => {
    const { listener } = make({
      order: { findFirst: jest.fn().mockRejectedValue(new Error('db down')) },
    });
    await expect(
      listener.handleOrderMoneyChanged(
        new OrderMoneyChangedEvent('r-1', 'o-1', 'payment'),
      ),
    ).resolves.toBeUndefined();
  });
});
