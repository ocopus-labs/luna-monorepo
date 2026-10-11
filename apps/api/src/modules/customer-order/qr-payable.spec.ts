// Stub heavy barrels so the real service loads in isolation (as the other
// customer-order specs do).
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/order/order.service', () => ({
  OrderService: class OrderService {},
}));
jest.mock('src/modules/qr/qr.service', () => ({
  QrService: class QrService {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/subscription/dodo/dodo.service', () => ({
  DodoService: class DodoService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));

import { CustomerOrderService } from './customer-order.service';
import { assertQrOrderPayable } from './qr-order-guard';

/**
 * BE-QR-03 (money-path review): a table-QR order is paid at the end, so no
 * public route starts a payment on it before staff accept it. The tracker
 * hides the buttons; these are the server-side refusals.
 */

const codeOf = (err: any) => err?.getResponse?.()?.code;

const order = (o: Record<string, unknown> = {}) => ({
  id: 'o-1',
  restaurantId: 'r-1',
  orderNumber: 'ORD-1',
  dailyNumber: 4,
  orderSource: 'customer_qr',
  orderType: 'dine_in',
  status: 'pending_approval',
  paymentStatus: 'pending',
  balanceDue: 450,
  currency: 'INR',
  trackingToken: 'tok',
  customerInfo: { name: 'Meera', trackingToken: 'tok' },
  timestamps: {},
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...o,
});

function setup(row: Record<string, unknown>) {
  const prisma = {
    restaurant: {
      findUnique: jest.fn(async () => ({ id: 'r-1', status: 'active' })),
    },
    order: {
      findUnique: jest.fn(async () => row),
      findFirst: jest.fn(async () => row),
      updateMany: jest.fn(async () => ({ count: 1 })),
      update: jest.fn(async () => row),
    },
  };
  const qr = {
    generatePaymentQr: jest.fn(async () => ({
      dataUrl: 'data:image/png;base64,AA',
      upiString: 'upi://pay?am=450',
    })),
  };
  const dodo = {
    isOrderPaymentConfigured: () => true,
    createOrderPaymentCheckout: jest.fn(async () => ({
      checkoutUrl: 'https://checkout.example/x',
      sessionId: 's-1',
    })),
  };
  const service = new CustomerOrderService(
    prisma as never,
    {} as never,
    qr as never,
    {} as never,
    dodo as never,
    {} as never,
  );
  return { service, qr, dodo, prisma };
}

describe('BE-QR-03: no payment starts on a QR order before Accept', () => {
  it('the rule: only a table-QR order waiting for staff is refused', () => {
    expect(() => assertQrOrderPayable(order())).toThrow();
    expect(
      codeOf(
        (() => {
          try {
            assertQrOrderPayable(order());
          } catch (e) {
            return e;
          }
        })(),
      ),
    ).toBe('QR_ORDER_NOT_ACCEPTED');
    for (const status of ['active', 'preparing', 'ready', 'serving']) {
      expect(() => assertQrOrderPayable(order({ status }))).not.toThrow();
    }
    // Online orders keep paying while they wait (gateway-prepaid pickup).
    expect(() =>
      assertQrOrderPayable(order({ orderSource: 'online' })),
    ).not.toThrow();
  });

  it('the UPI QR by tracking token: 409 while waiting, drawn for the balance once accepted', async () => {
    const waiting = setup(order());
    const err = await waiting.service
      .generatePublicPaymentQr('cafe', undefined, undefined, 'tok')
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(codeOf(err)).toBe('QR_ORDER_NOT_ACCEPTED');
    expect(waiting.qr.generatePaymentQr).not.toHaveBeenCalled();

    const accepted = setup(order({ status: 'active' }));
    // A client amount is ignored with a tracking token: the server balance.
    await accepted.service.generatePublicPaymentQr('cafe', 1, undefined, 'tok');
    expect(accepted.qr.generatePaymentQr).toHaveBeenCalledWith(
      'r-1',
      450,
      'Order 4',
    );
  });

  it('the Dodo checkout: 409 while waiting, before anything is marked or created', async () => {
    const prev = process.env.FRONTEND_URL;
    process.env.FRONTEND_URL = 'http://localhost:5185';
    try {
      const waiting = setup(order());
      const err = await waiting.service
        .createDodoPaymentSession(
          'tok',
          'http://localhost:5185/order/track/tok',
        )
        .catch((e) => e);
      expect(codeOf(err)).toBe('QR_ORDER_NOT_ACCEPTED');
      expect(waiting.dodo.createOrderPaymentCheckout).not.toHaveBeenCalled();
      expect(waiting.prisma.order.updateMany).not.toHaveBeenCalled();
      expect(waiting.prisma.order.update).not.toHaveBeenCalled();
    } finally {
      process.env.FRONTEND_URL = prev;
    }
  });
});
