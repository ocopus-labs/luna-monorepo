// OrderRejectionService with the real OrderService on the in-memory money db
// (same harness as order-approval.spec). The gateway refund itself is
// PaymentService.processRefund (covered by refund-idempotency and
// payment-gateway-refund specs); here it is a fake that records the refund
// on the db the way a completed gateway refund does.
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // The pure helpers the order service reads through the barrel.
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/payment', () => ({
  PaymentService: class PaymentService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import {
  ConflictException,
  HttpException,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { OrderService } from './order.service';
import {
  OrderRejectionService,
  rejectionRefundKey,
} from './order-rejection.service';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';
import { orderServiceWithPacks } from '../../../test/helpers/order-packs';

/**
 * BE-44: rejecting a prepaid pending_approval order refunds it through the
 * original gateway, idempotently, then cancels it; or answers a clear code.
 */

const MANAGER = { role: 'manager' };
const STAFF = { role: 'staff' };

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  orderSource: 'qr',
  status: 'pending_approval',
  paymentStatus: 'paid',
  balanceDue: 0,
  currency: 'INR',
  tableId: null,
  customerId: null,
  invoiceNumber: null,
  items: [
    {
      id: 'i-1',
      menuItemId: 'm-1',
      name: 'Item',
      quantity: 1,
      basePrice: 500,
      totalPrice: 500,
      status: 'pending',
    },
  ],
  pricing: { subtotal: 500, taxAmount: 0, discountAmount: 0, total: 500 },
  discountsApplied: [],
  timestamps: { placedAt: '2026-10-01T00:00:00.000Z' },
  auditTrail: [],
  ...overrides,
});

const gatewayPayment = (overrides: Record<string, unknown> = {}) => ({
  id: 'p-1',
  businessId: 'r-1',
  orderId: 'o-1',
  orderNumber: 'ORD-1',
  paymentNumber: 'PAY-1',
  amount: 500,
  method: 'upi',
  status: 'completed',
  gateway: 'razorpay',
  gatewayType: 'razorpay',
  gatewayPaymentId: 'pay_rzp1',
  ...overrides,
});

const codeOf = (err: any) => err?.getResponse?.()?.code;

function setup(
  seed: { orders?: any[]; payments?: any[]; refunds?: any[] } = {},
) {
  const db: FakeMoneyDb = createFakeMoneyDb({
    orders: seed.orders ?? [seedOrder()],
    payments: seed.payments ?? [],
    refunds: seed.refunds ?? [],
    tables: [],
  });
  const orders = orderServiceWithPacks(
    db.client,
    { emitOrderUpdated: jest.fn(), emitOrderCreated: jest.fn() } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {
      reconcile: jest
        .fn()
        .mockResolvedValue({ snapshotted: 0, posted: 0, stockStates: [] }),
      checkLines: jest.fn().mockResolvedValue({ overridden: [] }),
    } as never,
    {
      getPricingMenu(
        this: { getMenu: (b: string) => unknown },
        b: string,
      ): unknown {
        return this.getMenu(b);
      },
      getMenu: jest.fn(),
    } as never,
    { emit: jest.fn() } as never,
    {} as never,
  );
  // A completed gateway refund: Refund row (client key) + payment refunded.
  const refundOk = (
    _b: string,
    paymentId: string,
    staffId: string,
    dto: any,
  ) => {
    const prior = db.refunds.find((r) => r.clientKey === dto.idempotencyKey);
    if (prior) return Promise.resolve({ idempotentReplay: true });
    const p = db.payments.find((x) => x.id === paymentId)!;
    p.refunds = [...(p.refunds ?? []), { amount: dto.amount }];
    const total = p.refunds.reduce((s: number, r: any) => s + r.amount, 0);
    p.status = total >= Number(p.amount) ? 'refunded' : 'partially_refunded';
    db.refunds.push({
      id: `ref-${db.refunds.length + 1}`,
      paymentId,
      businessId: 'r-1',
      amount: dto.amount,
      status: 'completed',
      gateway: dto.refundMethod,
      refundedBy: staffId,
      clientKey: dto.idempotencyKey,
    });
    return Promise.resolve({ message: 'Refund processed successfully' });
  };
  const payments = { processRefund: jest.fn(refundOk) };
  const service = new OrderRejectionService(
    db.client,
    orders,
    payments as never,
  );
  const order = () => db.orders.find((o) => o.id === 'o-1')!;
  return { db, orders, payments, service, order, refundOk };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('BE-44 reject a prepaid order', () => {
  it('refunds the gateway payment in full through its gateway, keyed per order + payment, then cancels', async () => {
    const { service, payments, order, db } = setup({
      payments: [gatewayPayment()],
    });
    const result = await service.reject(
      'r-1',
      'o-1',
      'mgr-1',
      'Out of stock',
      MANAGER,
    );

    expect(payments.processRefund).toHaveBeenCalledTimes(1);
    expect(payments.processRefund).toHaveBeenCalledWith('r-1', 'p-1', 'mgr-1', {
      amount: 500,
      refundMethod: 'razorpay',
      reason: 'Order rejected',
      idempotencyKey: rejectionRefundKey('o-1', 'p-1'),
    });
    expect(order().status).toBe('cancelled');
    expect(result.refunds).toEqual([
      { paymentId: 'p-1', amount: 500, gateway: 'razorpay', replay: false },
    ]);
    expect(db.refunds).toHaveLength(1);
  });

  it('refunds only what each payment still holds (an earlier partial refund is kept)', async () => {
    const { service, payments, order } = setup({
      payments: [
        gatewayPayment({
          status: 'partially_refunded',
          refunds: [{ amount: 120 }],
        }),
        gatewayPayment({
          id: 'p-2',
          amount: 80,
          gateway: 'stripe',
          gatewayType: 'stripe',
          gatewayPaymentId: 'pi_2',
          method: 'card',
        }),
      ],
      orders: [seedOrder({ pricing: { total: 580 } })],
    });
    await service.reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER);
    expect(
      payments.processRefund.mock.calls.map((c) => [
        c[1],
        c[3].amount,
        c[3].refundMethod,
      ]),
    ).toEqual([
      ['p-1', 380, 'razorpay'],
      ['p-2', 80, 'stripe'],
    ]);
    expect(order().status).toBe('cancelled');
  });

  it('an unpaid order is rejected with no refund', async () => {
    const { service, payments, order } = setup({
      orders: [seedOrder({ paymentStatus: 'pending', balanceDue: 500 })],
    });
    const result = await service.reject(
      'r-1',
      'o-1',
      'mgr-1',
      undefined,
      MANAGER,
    );
    expect(payments.processRefund).not.toHaveBeenCalled();
    expect(order().status).toBe('cancelled');
    expect(result).not.toHaveProperty('refunds');
  });

  it('BE-QR-04: STAFF rejects a table-QR dine-in order (unpaid, incl. spam)', async () => {
    const { service, payments, order } = setup({
      orders: [
        seedOrder({
          orderSource: 'customer_qr',
          orderType: 'dine_in',
          paymentStatus: 'pending',
          balanceDue: 500,
        }),
      ],
    });
    await service.reject('r-1', 'o-1', 'u-1', 'spam', STAFF);
    expect(payments.processRefund).not.toHaveBeenCalled();
    expect(order().status).toBe('cancelled');
    expect(order().timestamps.rejectedAsSpam).toBe(true);
  });

  it('BE-QR-04: ACCOUNTANT is refused on a QR order before anything moves', async () => {
    const { service, payments, order } = setup({
      orders: [seedOrder({ orderSource: 'customer_qr', orderType: 'dine_in' })],
      payments: [gatewayPayment()],
    });
    const err = await service
      .reject('r-1', 'o-1', 'u-1', 'spam', { role: 'accountant' })
      .catch((e) => e);
    expect(err.getStatus()).toBe(403);
    expect(codeOf(err)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
    expect(payments.processRefund).not.toHaveBeenCalled();
    expect(order().status).toBe('pending_approval');
    expect(order().timestamps.rejectingAt).toBeUndefined();
  });

  it('BE-QR-04: STAFF is refused on an online order under the lock: nothing claimed or refunded', async () => {
    const { service, payments, order } = setup({
      orders: [seedOrder({ orderSource: 'online', orderType: 'takeaway' })],
      payments: [gatewayPayment()],
    });
    const err = await service
      .reject('r-1', 'o-1', 'u-1', undefined, STAFF)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
    expect(payments.processRefund).not.toHaveBeenCalled();
    expect(order().status).toBe('pending_approval');
    expect(order().timestamps.rejectingAt).toBeUndefined();
  });

  it('STAFF (or no role) is refused before anything moves on a non-QR order', async () => {
    const { service, payments } = setup({ payments: [gatewayPayment()] });
    for (const actor of [STAFF, undefined]) {
      const err = await service
        .reject('r-1', 'o-1', 'u-1', undefined, actor)
        .catch((e) => e);
      expect(codeOf(err)).toBe('ORDER_APPROVAL_REQUIRES_MANAGER');
    }
    expect(payments.processRefund).not.toHaveBeenCalled();
  });

  it('an order already accepted is a 409 and nothing is refunded', async () => {
    const { service, payments, order } = setup({
      orders: [seedOrder({ status: 'active' })],
      payments: [gatewayPayment()],
    });
    const err = await service
      .reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_ALREADY_DECIDED');
    expect(payments.processRefund).not.toHaveBeenCalled();
    expect(order().status).toBe('active');
  });

  it("another tenant's order is not found", async () => {
    const { service, payments } = setup({ payments: [gatewayPayment()] });
    await expect(
      service.reject('r-2', 'o-1', 'mgr-1', undefined, MANAGER),
    ).rejects.toThrow('Order not found');
    expect(payments.processRefund).not.toHaveBeenCalled();
  });

  it('money held outside the gateway (a confirmed UPI report) is 400 REFUND_REQUIRED with those payments; nothing changes', async () => {
    const { service, payments, order } = setup({
      payments: [
        gatewayPayment({
          id: 'p-self',
          gateway: null,
          gatewayType: null,
          gatewayPaymentId: null,
          method: 'upi',
        }),
      ],
    });
    const err = await service
      .reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER)
      .catch((e) => e);
    expect(err.getStatus()).toBe(400);
    expect(codeOf(err)).toBe('REFUND_REQUIRED');
    expect(err.getResponse().details.payments).toEqual([
      { paymentId: 'p-self', amount: 500, method: 'upi' },
    ]);
    expect(payments.processRefund).not.toHaveBeenCalled();
    expect(order().status).toBe('pending_approval');
    expect(order().timestamps.rejectingAt).toBeUndefined();
  });
});

describe('BE-44 outcomes when the gateway has not answered', () => {
  it('pending at the gateway: 503 GATEWAY_REFUND_PENDING, the order stays waiting and claimed, and cannot be accepted', async () => {
    const { service, payments, order, orders } = setup({
      payments: [gatewayPayment()],
    });
    payments.processRefund.mockRejectedValueOnce(
      new ServiceUnavailableException({
        code: 'GATEWAY_REFUND_PENDING',
        message: 'x',
      }),
    );
    const err = await service
      .reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER)
      .catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(codeOf(err)).toBe('GATEWAY_REFUND_PENDING');
    expect(err.getResponse().details).toMatchObject({
      orderId: 'o-1',
      paymentId: 'p-1',
    });
    expect(order().status).toBe('pending_approval');
    expect(order().timestamps.rejectingAt).toEqual(expect.any(String));

    const accept = await orders
      .acceptQrOrder('r-1', 'o-1', 'mgr-2', MANAGER)
      .catch((e) => e);
    expect(accept.getStatus()).toBe(409);
    expect(codeOf(accept)).toBe('ORDER_ALREADY_DECIDED');
    expect(accept.getResponse().details).toEqual({
      status: 'pending_approval',
      rejecting: true,
    });
  });

  it('an unknown error keeps the claim too (never accept mid-refund)', async () => {
    const { service, payments, order } = setup({
      payments: [gatewayPayment()],
    });
    payments.processRefund.mockRejectedValueOnce(new Error('socket hang up'));
    const err = await service
      .reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER)
      .catch((e) => e);
    expect(codeOf(err)).toBe('GATEWAY_REFUND_PENDING');
    expect(order().timestamps.rejectingAt).toEqual(expect.any(String));
  });

  it('rejecting again later replays the same keyed refund and finishes the cancel', async () => {
    const { service, payments, order, db, refundOk } = setup({
      payments: [gatewayPayment()],
    });
    payments.processRefund.mockRejectedValueOnce(
      new ServiceUnavailableException({
        code: 'GATEWAY_REFUND_PENDING',
        message: 'x',
      }),
    );
    await service
      .reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER)
      .catch(() => undefined);
    // The refund row this reject reserved is still pending (the reconciler
    // hasn't finished it); its own amount is reused for the keyed retry.
    db.refunds.push({
      id: 'ref-pending',
      paymentId: 'p-1',
      businessId: 'r-1',
      amount: 500,
      status: 'pending',
      clientKey: rejectionRefundKey('o-1', 'p-1'),
    });
    payments.processRefund.mockImplementationOnce((b, p, s, dto) => {
      db.refunds = db.refunds.filter((r) => r.id !== 'ref-pending');
      return refundOk(b, p, s, dto);
    });
    const result = await service.reject(
      'r-1',
      'o-1',
      'mgr-1',
      undefined,
      MANAGER,
    );
    expect(payments.processRefund).toHaveBeenLastCalledWith(
      'r-1',
      'p-1',
      'mgr-1',
      expect.objectContaining({
        amount: 500,
        idempotencyKey: rejectionRefundKey('o-1', 'p-1'),
      }),
    );
    expect(order().status).toBe('cancelled');
    expect(result.refunds).toHaveLength(1);
  });

  it('a definitive refusal is 422 GATEWAY_REFUND_FAILED and releases the claim (the order can be accepted)', async () => {
    const { service, payments, order, orders } = setup({
      payments: [gatewayPayment()],
    });
    payments.processRefund.mockRejectedValueOnce(
      new UnprocessableEntityException({
        code: 'GATEWAY_REFUND_FAILED',
        message:
          'Razorpay refused the refund: insufficient balance. Nothing was refunded.',
      }),
    );
    const err = await service
      .reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER)
      .catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(422);
    expect(codeOf(err)).toBe('GATEWAY_REFUND_FAILED');
    expect(order().timestamps.rejectingAt).toBeUndefined();
    await orders.acceptQrOrder('r-1', 'o-1', 'mgr-2', MANAGER);
    expect(order().status).toBe('active');
  });

  it('two managers rejecting together refund once (the second replays the key) and the loser gets 409', async () => {
    const { service, payments, order, db } = setup({
      payments: [gatewayPayment()],
    });
    await service.reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER);
    const err = await service
      .reject('r-1', 'o-1', 'mgr-2', undefined, MANAGER)
      .catch((e) => e);
    expect(codeOf(err)).toBe('ORDER_ALREADY_DECIDED');
    expect(db.refunds).toHaveLength(1);
    expect(payments.processRefund).toHaveBeenCalledTimes(1);
    expect(order().status).toBe('cancelled');
  });
});

describe('BE-44 review: the claim is only released when nothing went back', () => {
  const pendingKeyed = (paymentId = 'p-1', amount = 500) => ({
    id: `ref-${paymentId}`,
    paymentId,
    businessId: 'r-1',
    amount,
    status: 'pending',
    clientKey: rejectionRefundKey('o-1', paymentId),
  });

  it('a second reject with another reason sends the identical refund body (same key, same fingerprint)', async () => {
    const { service, payments } = setup({ payments: [gatewayPayment()] });
    payments.processRefund.mockRejectedValueOnce(
      new ServiceUnavailableException({
        code: 'GATEWAY_REFUND_PENDING',
        message: 'x',
      }),
    );
    await service
      .reject('r-1', 'o-1', 'mgr-1', 'Kitchen closed', MANAGER)
      .catch(() => undefined);
    await service.reject('r-1', 'o-1', 'mgr-2', 'Out of stock', MANAGER);
    const bodies = payments.processRefund.mock.calls.map((c) => c[3]);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
  });

  it('a 4xx while this reject has a pending keyed refund keeps the claim (no accept mid-refund)', async () => {
    const { service, payments, order, orders } = setup({
      payments: [gatewayPayment()],
      refunds: [pendingKeyed()],
    });
    payments.processRefund.mockRejectedValueOnce(
      new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'x',
      }),
    );
    await service
      .reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER)
      .catch(() => undefined);
    expect(order().timestamps.rejectingAt).toEqual(expect.any(String));
    const accept = await orders
      .acceptQrOrder('r-1', 'o-1', 'mgr-2', MANAGER)
      .catch((e) => e);
    expect(codeOf(accept)).toBe('ORDER_ALREADY_DECIDED');
    expect(order().status).toBe('pending_approval');
  });

  it('two gateway payments: P1 refunded, P2 refused → the claim stays (P1 already went back)', async () => {
    const { service, payments, order, refundOk } = setup({
      orders: [seedOrder({ pricing: { total: 580 } })],
      payments: [
        gatewayPayment(),
        gatewayPayment({
          id: 'p-2',
          amount: 80,
          gateway: 'stripe',
          gatewayType: 'stripe',
          gatewayPaymentId: 'pi_2',
        }),
      ],
    });
    payments.processRefund
      .mockImplementationOnce(refundOk)
      .mockRejectedValueOnce(
        new UnprocessableEntityException({
          code: 'GATEWAY_REFUND_FAILED',
          message: 'Stripe refused the refund.',
        }),
      );
    const err = await service
      .reject('r-1', 'o-1', 'mgr-1', undefined, MANAGER)
      .catch((e) => e);
    expect(codeOf(err)).toBe('GATEWAY_REFUND_FAILED');
    expect(order().timestamps.rejectingAt).toEqual(expect.any(String));
    expect(order().status).toBe('pending_approval');
  });
});

describe('BE-POS-06 review: cancelling never drops a charge that may have taken money', () => {
  it('STAFF cancelling an order with an armed gateway attempt is refused (a manager clears it, audited)', async () => {
    const { db, orders, order } = setup({
      orders: [
        seedOrder({
          status: 'active',
          paymentStatus: 'pending',
          balanceDue: 500,
        }),
      ],
    });
    db.gatewayAttempts.push({
      id: 'ga-1',
      businessId: 'r-1',
      orderId: 'o-1',
      gateway: 'stripe',
      reference: 'pi_1',
      amount: 500,
      state: 'armed',
    });
    const err = await orders
      .updateOrderStatus(
        'r-1',
        'o-1',
        'u-1',
        { status: 'cancelled' } as never,
        STAFF,
      )
      .catch((e) => e);
    expect(codeOf(err)).toBe('GATEWAY_ATTEMPT_PENDING');
    expect(order().status).toBe('active');
    expect(db.gatewayAttempts).toHaveLength(1);
  });

  it('an unarmed attempt goes with the cancel', async () => {
    const { db, orders, order } = setup({
      orders: [
        seedOrder({
          status: 'active',
          paymentStatus: 'pending',
          balanceDue: 500,
        }),
      ],
    });
    db.gatewayAttempts.push({
      id: 'ga-1',
      businessId: 'r-1',
      orderId: 'o-1',
      gateway: 'stripe',
      reference: 'pi_1',
      amount: 500,
      state: 'created',
    });
    await orders.updateOrderStatus(
      'r-1',
      'o-1',
      'u-1',
      { status: 'cancelled' } as never,
      STAFF,
    );
    expect(order().status).toBe('cancelled');
    expect(db.gatewayAttempts).toHaveLength(0);
  });
});
