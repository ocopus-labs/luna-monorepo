import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// Stub heavy barrels so the real CustomerOrderService loads in isolation.
// BND-3b: the services import these barrels; keep them to the names used.
jest.mock('src/modules/order', () =>
  require('../../../test/helpers/customer-order-barrels').orderBarrel(),
);
jest.mock('src/modules/tax', () =>
  require('../../../test/helpers/customer-order-barrels').taxBarrel(),
);
jest.mock('src/modules/subscription', () =>
  require('../../../test/helpers/customer-order-barrels').subscriptionBarrel(),
);
jest.mock('src/modules/inventory', () =>
  require('../../../test/helpers/customer-order-barrels').inventoryBarrel(),
);
jest.mock('src/modules/payment', () =>
  require('../../../test/helpers/customer-order-barrels').paymentBarrel(),
);
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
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
jest.mock('src/modules/tax/utils/tax-calculator', () => ({
  calculateTaxForOrder: jest.fn(),
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  assertBusinessPubliclyUsable: jest.requireActual(
    'src/lib/common/utils/access-cache.util',
  ).assertBusinessPubliclyUsable,
  normalizePhone: (p: string) => p,
  generateOrderNumber: () => 'ORD-TEST',
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
}));

import { BadRequestException } from '@nestjs/common';
import { CustomerOrderService } from './customer-order.service';
import {
  createFakeMoneyDb,
  type FakeMoneyDb,
} from '../../../test/helpers/fake-money-db';

// Pricing v3 P4: the guest plan gates read the cached access state; these
// fixtures have no subscription tables, so every feature is granted here.
jest.mock('src/lib/billing/guest-feature', () => {
  const testing = jest.requireActual<typeof GuestFeatureTesting>(
    'src/lib/billing/guest-feature.testing',
  );
  return {
    ...jest.requireActual<object>('src/lib/billing/guest-feature'),
    loadGuestFeatureState: jest.fn(() =>
      Promise.resolve(testing.grantedGuestAccess()),
    ),
  };
});

/**
 * Money-path tests for C3 (+ review items M1, M2, LOW): a customer's
 * self-reported payment is unverified and must never settle the order. State
 * assertions against an in-memory db that enforces the idempotency unique key.
 */

const KEY = 'self-report:o-1';

const seedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  businessId: 'r-1',
  orderNumber: 'ORD-1',
  // Self-report is an online-order path; table QR refuses it (BE-QR-03).
  orderSource: 'online',
  orderType: 'takeaway',
  paymentStatus: 'pending',
  status: 'pending',
  currency: 'INR',
  balanceDue: 300,
  pricing: { subtotal: 280, taxAmount: 20, total: 300 },
  trackingToken: 'tok',
  customerInfo: { trackingToken: 'tok' },
  items: [],
  ...overrides,
});

function setup(
  seed: {
    orders?: any[];
    payments?: any[];
    settings?: Record<string, unknown>;
  } = {},
  qrCheckout = false,
) {
  const db = createFakeMoneyDb({
    orders: seed.orders ?? [seedOrder()],
    payments: seed.payments ?? [],
    // The tracker reads the business (suspended check, BE-PUB-07).
    restaurants: [
      {
        id: 'r-1',
        name: 'Cafe',
        slug: 'cafe',
        status: 'active',
        settings: seed.settings ?? {},
      },
    ],
  });
  // The service resolves the token on the unique `trackingToken` column.
  db.client.order.findUnique = ({ where }: any) =>
    Promise.resolve(
      structuredClone(
        db.orders.find((o) => o.trackingToken === where.trackingToken) ?? null,
      ),
    );
  const none = {} as never;
  const service = new CustomerOrderService(
    db.client,
    none,
    none,
    none,
    { isOrderPaymentConfigured: () => qrCheckout } as never,
    none,
  );
  return { db, service };
}

const theOrder = (db: FakeMoneyDb) => db.orders[0];
const reports = (db: FakeMoneyDb) =>
  db.payments.filter((p) => String(p.idempotencyKey).startsWith(KEY));

describe('CustomerOrderService.createCustomerPayment (self-report)', () => {
  it('records a pending report and never settles the order — even with a reference', async () => {
    const { db, service } = setup();

    const result = await service.createCustomerPayment('tok', {
      amount: 300,
      method: 'upi',
      transactionReference: 'UTR123456',
    });

    expect(result.status).toBe('pending_verification');
    expect(reports(db)).toHaveLength(1);
    expect(reports(db)[0]).toMatchObject({
      businessId: 'r-1',
      orderId: 'o-1',
      status: 'pending',
      amount: 300,
      gatewayTransactionId: 'UTR123456',
      idempotencyKey: KEY,
      processedAt: null,
    });
    expect(theOrder(db)).toMatchObject({
      paymentStatus: 'pending',
      balanceDue: 300,
    });
  });

  it('M1: uses the balance due, not the order total, for a partly paid order', async () => {
    const { db, service } = setup({
      orders: [seedOrder({ paymentStatus: 'partial', balanceDue: 120 })],
    });

    await expect(
      service.createCustomerPayment('tok', { amount: 300, method: 'upi' }),
    ).rejects.toThrow('does not match the amount due');

    await service.createCustomerPayment('tok', { amount: 120, method: 'upi' });
    expect(reports(db)[0].amount).toBe(120);
    expect(theOrder(db).paymentStatus).toBe('partial');
  });

  it('M2: rejects cash and gateway methods', async () => {
    const { db, service } = setup();

    for (const method of ['cash', 'razorpay', 'stripe', 'other', 'bogus']) {
      await expect(
        service.createCustomerPayment('tok', { amount: 300, method }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(db.payments).toHaveLength(0);
  });

  it('a repeat report updates the open row instead of piling up', async () => {
    const { db, service } = setup();

    await service.createCustomerPayment('tok', {
      amount: 300,
      method: 'upi',
      transactionReference: 'UTR-1',
    });
    const second = await service.createCustomerPayment('tok', {
      amount: 300,
      method: 'bank_transfer',
      transactionReference: 'UTR-2',
    });

    expect(reports(db)).toHaveLength(1);
    // Bank transfer is stored as the order method `net_banking` (Q5).
    expect(reports(db)[0]).toMatchObject({
      method: 'net_banking',
      gatewayTransactionId: 'UTR-2',
      status: 'pending',
    });
    expect(second.payment.id).toBe(reports(db)[0].id);
    expect(theOrder(db).paymentStatus).toBe('pending');
  });

  it('refuses to overwrite a report staff already confirmed', async () => {
    const { db, service } = setup({
      payments: [
        {
          id: 'p-done',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 300,
          status: 'completed',
          idempotencyKey: KEY,
        },
      ],
    });

    await expect(
      service.createCustomerPayment('tok', { amount: 300, method: 'upi' }),
    ).rejects.toThrow('already been recorded');
    expect(db.payments[0].status).toBe('completed');
  });

  it('a report rejected by staff (closed key) does not block a fresh report', async () => {
    const { db, service } = setup({
      payments: [
        {
          id: 'p-rejected',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 300,
          status: 'cancelled',
          idempotencyKey: `${KEY}:closed:abc`,
        },
      ],
    });

    await service.createCustomerPayment('tok', { amount: 300, method: 'upi' });

    expect(db.payments).toHaveLength(2);
    expect(db.payments.find((p) => p.idempotencyKey === KEY).status).toBe(
      'pending',
    );
  });

  it('LOW: a soft-deleted prior report holding the key is moved aside, not a raw 500', async () => {
    const { db, service } = setup({
      payments: [
        {
          id: 'p-deleted',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 300,
          status: 'pending',
          idempotencyKey: KEY,
          deletedAt: new Date('2026-09-01T00:00:00Z'),
        },
      ],
    });

    const result = await service.createCustomerPayment('tok', {
      amount: 300,
      method: 'upi',
    });

    expect(result.status).toBe('pending_verification');
    const deleted = db.payments.find((p) => p.id === 'p-deleted');
    expect(deleted.idempotencyKey).not.toBe(KEY);
    const live = db.payments.find((p) => p.idempotencyKey === KEY);
    expect(live).toMatchObject({ status: 'pending', deletedAt: null });
  });

  it('resolves a concurrent duplicate submission (P2002) onto the existing row', async () => {
    const { db, service } = setup();
    const realCreate = db.client.payment.create;
    db.client.payment.create = (args: any) => {
      // The other submission's insert lands between our lookup and insert.
      db.payments.push({
        id: 'p-raced',
        businessId: 'r-1',
        orderId: 'o-1',
        amount: 300,
        status: 'pending',
        idempotencyKey: KEY,
        refunds: [],
        deletedAt: null,
        updatedAt: new Date(),
      });
      return realCreate(args);
    };

    const result = await service.createCustomerPayment('tok', {
      amount: 300,
      method: 'upi',
    });

    expect(result.payment.id).toBe('p-raced');
    expect(reports(db)).toHaveLength(1);
  });

  it('rejects paid and cancelled orders', async () => {
    const paid = setup({ orders: [seedOrder({ paymentStatus: 'paid' })] });
    await expect(
      paid.service.createCustomerPayment('tok', { amount: 300, method: 'upi' }),
    ).rejects.toThrow('Order is already paid');

    const cancelled = setup({ orders: [seedOrder({ status: 'cancelled' })] });
    await expect(
      cancelled.service.createCustomerPayment('tok', {
        amount: 300,
        method: 'upi',
      }),
    ).rejects.toThrow('cancelled');
  });
});

describe('Q5: self-report is UPI or bank transfer only', () => {
  it.each(['card', 'wallet', 'cash', 'razorpay'])(
    'refuses %s and records nothing',
    async (method) => {
      const { db, service } = setup();
      await expect(
        service.createCustomerPayment('tok', { amount: 300, method }),
      ).rejects.toThrow('UPI or bank transfer');
      expect(reports(db)).toHaveLength(0);
    },
  );
});

describe('CustomerOrderService.getOrderByToken — tracker flags', () => {
  it('an unpaid order waiting for the restaurant can be cancelled and self-reported', async () => {
    const { service } = setup({
      orders: [seedOrder({ status: 'pending_approval' })],
    });
    const { order } = await service.getOrderByToken('tok');
    expect(order).toMatchObject({
      canCancel: true,
      canSelfReport: true,
      // No Dodo configured in this setup.
      canPayOnline: false,
      balanceDue: 300,
      currency: 'INR',
      isTerminal: false,
      expired: false,
    });
  });

  it('carries no customer contact details or address (anonymous bearer view)', async () => {
    const { service } = setup({
      orders: [
        seedOrder({
          status: 'pending_approval',
          customerInfo: {
            trackingToken: 'tok',
            name: 'Asha',
            phone: '+919876543210',
            email: 'asha@example.test',
            paymentMethod: 'cash',
          },
          deliveryAddress: '12 100 Feet Rd, Indiranagar',
        }),
      ],
    });
    const view = await service.getOrderByToken('tok');
    const text = JSON.stringify(view);
    for (const pii of [
      'Asha',
      '+919876543210',
      'asha@example.test',
      '100 Feet Rd',
    ]) {
      expect(text).not.toContain(pii);
    }
    expect(view.order).not.toHaveProperty('customerInfo');
    expect(view.order.paymentMethod).toBe('cash');
  });

  it('an open self-report hides cancel and a second report', async () => {
    const { service } = setup({
      orders: [seedOrder({ status: 'pending_approval' })],
      payments: [
        {
          id: 'p-self',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 300,
          status: 'pending',
          idempotencyKey: KEY,
        },
      ],
    });
    const { order } = await service.getOrderByToken('tok');
    expect(order).toMatchObject({
      paymentAwaitingVerification: true,
      canCancel: false,
      canSelfReport: false,
    });
  });

  it('an accepted or partly paid order cannot be cancelled by the customer', async () => {
    const accepted = setup({ orders: [seedOrder({ status: 'active' })] });
    expect(
      (await accepted.service.getOrderByToken('tok')).order.canCancel,
    ).toBe(false);
    const partial = setup({
      orders: [
        seedOrder({
          status: 'pending_approval',
          paymentStatus: 'partial',
          balanceDue: 100,
        }),
      ],
    });
    expect((await partial.service.getOrderByToken('tok')).order.canCancel).toBe(
      false,
    );
  });
});

describe('CustomerOrderService.getOrderByToken — awaiting verification flag', () => {
  const withReport = (orderOverrides: Record<string, unknown> = {}) =>
    setup({
      orders: [seedOrder(orderOverrides)],
      payments: [
        {
          id: 'p-self',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 300,
          status: 'pending',
          idempotencyKey: KEY,
        },
      ],
    });

  it('is true while a self-report is open', async () => {
    const { service } = withReport();
    const { order } = await service.getOrderByToken('tok');
    expect(order.paymentAwaitingVerification).toBe(true);
  });

  it('is false on a cancelled order', async () => {
    const { service } = withReport({ status: 'cancelled' });
    const { order } = await service.getOrderByToken('tok');
    expect(order.paymentAwaitingVerification).toBe(false);
  });

  it('is false on a paid order', async () => {
    const { service } = withReport({ paymentStatus: 'paid' });
    const { order } = await service.getOrderByToken('tok');
    expect(order.paymentAwaitingVerification).toBe(false);
  });
});

describe('BE-QR-03: table-QR orders are paid at the end, not self-reported', () => {
  const qr = (o: Record<string, unknown> = {}) =>
    seedOrder({
      orderSource: 'customer_qr',
      orderType: 'dine_in',
      tableNumber: '4',
      status: 'pending_approval',
      createdAt: new Date(),
      updatedAt: new Date(),
      ...o,
    });

  it.each(['pending_approval', 'active', 'preparing', 'serving'])(
    'refuses self-report on a %s QR order: 409 SELF_REPORT_NOT_AVAILABLE, nothing recorded',
    async (status) => {
      const { db, service } = setup({ orders: [qr({ status })] });
      const err = await service
        .createCustomerPayment('tok', { amount: 300, method: 'upi' })
        .catch((e) => e);
      expect(err.getStatus()).toBe(409);
      expect(err.getResponse()).toMatchObject({
        code: 'SELF_REPORT_NOT_AVAILABLE',
      });
      expect(reports(db)).toHaveLength(0);
      expect(theOrder(db)).toMatchObject({
        paymentStatus: 'pending',
        balanceDue: 300,
      });
    },
  );

  it('an online order still self-reports (kept until that flow is reviewed)', async () => {
    const { db, service } = setup({
      orders: [seedOrder({ status: 'pending_approval' })],
    });
    const result = await service.createCustomerPayment('tok', {
      amount: 300,
      method: 'upi',
    });
    expect(result.status).toBe('pending_verification');
    expect(reports(db)).toHaveLength(1);
  });

  it('the QR tracker never offers self-report, nor a deadline', async () => {
    for (const status of ['pending_approval', 'active', 'ready']) {
      const { service } = setup({ orders: [qr({ status })] }, true);
      const { order } = await service.getOrderByToken('tok');
      expect(order.canSelfReport).toBe(false);
      expect(order.expiresAt).toBeNull();
      expect(order).not.toHaveProperty('prepayRequired');
    }
  });

  it('pay online shows on a QR order only once accepted', async () => {
    const waiting = setup({ orders: [qr()] }, true);
    expect((await waiting.service.getOrderByToken('tok')).order).toMatchObject({
      canPayOnline: false,
      canCancel: true,
    });
    for (const status of ['active', 'preparing', 'ready', 'serving']) {
      const accepted = setup({ orders: [qr({ status })] }, true);
      const { order } = await accepted.service.getOrderByToken('tok');
      expect(order.canPayOnline).toBe(true);
      expect(order.canCancel).toBe(false);
    }
    // Online orders keep pay-online while waiting (unchanged).
    const online = setup(
      { orders: [seedOrder({ status: 'pending_approval' })] },
      true,
    );
    expect(
      (await online.service.getOrderByToken('tok')).order.canPayOnline,
    ).toBe(true);
  });

  it('Pay by UPI shows on a QR order from Accepted, only with UPI set up', async () => {
    const UPI = { upi: { enabled: true, vpa: 'cafe@okhdfc' } };
    const waiting = setup({ orders: [qr()], settings: UPI });
    expect((await waiting.service.getOrderByToken('tok')).order.canPayUpi).toBe(
      false,
    );
    const accepted = setup({
      orders: [qr({ status: 'active' })],
      settings: UPI,
    });
    expect(
      (await accepted.service.getOrderByToken('tok')).order.canPayUpi,
    ).toBe(true);
    const noVpa = setup({
      orders: [qr({ status: 'active' })],
      settings: { upi: { enabled: true, vpa: ' ' } },
    });
    expect((await noVpa.service.getOrderByToken('tok')).order.canPayUpi).toBe(
      false,
    );
    const paid = setup({
      orders: [qr({ status: 'active', paymentStatus: 'paid', balanceDue: 0 })],
      settings: UPI,
    });
    expect((await paid.service.getOrderByToken('tok')).order.canPayUpi).toBe(
      false,
    );
    const online = setup({
      orders: [seedOrder({ status: 'active' })],
      settings: UPI,
    });
    expect((await online.service.getOrderByToken('tok')).order.canPayUpi).toBe(
      false,
    );
  });

  it('a legacy open self-report on a QR order is still shown as awaiting staff', async () => {
    const { service } = setup({
      orders: [qr()],
      payments: [
        {
          id: 'p-self',
          businessId: 'r-1',
          orderId: 'o-1',
          amount: 300,
          method: 'upi',
          status: 'pending',
          idempotencyKey: KEY,
          deletedAt: null,
          createdAt: new Date(),
        },
      ],
    });
    const { order } = await service.getOrderByToken('tok');
    expect(order.paymentAwaitingVerification).toBe(true);
    // Nothing is known to be paid, so the guest can't cancel under it.
    expect(order.canCancel).toBe(false);
  });
});
