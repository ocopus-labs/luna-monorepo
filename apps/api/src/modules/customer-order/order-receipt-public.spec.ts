import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
// CX4: the tracker as the order's detail page (refund started, the delivery
// ETA window) and the printable receipt behind the tracking token, on the
// real CustomerOrderService with plain mocks.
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
jest.mock('src/modules/order/order.service', () => ({
  OrderService: class OrderService {},
}));
jest.mock('src/modules/inventory/stock-availability.service', () => ({
  StockAvailabilityService: class StockAvailabilityService {},
}));

import { HttpException } from '@nestjs/common';
import { CustomerOrderService } from './customer-order.service';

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

const NOW = new Date('2026-10-22T09:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
const none = {} as never;

const orderRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'o-1',
  orderNumber: 'ORD-AB12-9F21',
  dailyNumber: 41,
  businessId: 'r-1',
  status: 'completed',
  paymentStatus: 'paid',
  orderType: 'takeaway',
  orderSource: 'online',
  balanceDue: 0,
  // Stored server figures: the receipt prints these, never recomputes them.
  pricing: {
    subtotal: 400,
    discountAmount: 40,
    taxAmount: 18,
    taxRate: 5,
    deliveryFee: 0,
    total: 378,
    taxBreakdown: { componentTotals: { CGST: 9, SGST: 9 } },
    coupon: { code: 'WELCOME10', discountType: 'percentage', value: 10 },
  },
  discountsApplied: [
    {
      id: 'd-1',
      type: 'percentage',
      value: 10,
      amount: 40,
      code: 'WELCOME10',
      reason: 'Staff note: regular',
    },
  ],
  currency: 'INR',
  timestamps: {},
  trackingToken: 'tok',
  deletedAt: null,
  invoiceNumber: 'INV2627/000123',
  invoicedAt: daysAgo(1),
  suppliedAt: null,
  taxRegime: 'regular',
  staffName: 'Ravi (cashier)',
  customerInfo: {
    trackingToken: 'tok',
    name: 'Asha Rao',
    phone: '+919876543210',
    email: 'asha@example.test',
    paymentMethod: 'razorpay',
  },
  deliveryAddress: 'Flat 4, Shivaji Nagar',
  items: [
    {
      id: 'l-1',
      menuItemId: 'm-1',
      name: 'Paneer tikka',
      translations: {
        hi: { name: 'पनीर टिक्का' },
        mr: { name: 'पनीर टिक्का' },
      },
      quantity: 2,
      basePrice: 180,
      totalPrice: 400,
      status: 'served',
      modifiers: {
        size: { id: 's', name: 'Full', price: 20 },
        specialInstructions: 'Call me on 98765 43210',
      },
    },
    {
      id: 'l-2',
      menuItemId: 'm-2',
      name: 'Lassi',
      quantity: 1,
      basePrice: 80,
      totalPrice: 80,
      status: 'cancelled',
    },
  ],
  table: null,
  tableNumber: null,
  feedback: null,
  createdAt: daysAgo(1.01),
  updatedAt: daysAgo(1),
  estimatedCompletionTime: null,
  actualCompletionTime: daysAgo(1),
  ...overrides,
});

const business = (overrides: Record<string, unknown> = {}) => ({
  name: 'Chai Point',
  slug: 'chai-point',
  logo: null,
  status: 'active',
  timezone: 'Asia/Kolkata',
  address: { street: '12 MG Road', city: 'Pune', state: 'MH', zip: '411001' },
  contact: { phone: '020 1234 5678', email: 'owner@chaipoint.test' },
  businessInfo: { taxId: 'ABCDE1234F' },
  settings: {
    palette: 'graphite',
    tax: { registrationNumber: '27AAPFU0939F1ZV', legalName: 'Chai Point LLP' },
    // The owner shows the phone on guest pages (off by default).
    storefront: { contactVisibility: { phone: true } },
  },
  ...overrides,
});

const payment = (overrides: Record<string, unknown> = {}) => ({
  id: 'p-1',
  paymentNumber: 'PAY-0001',
  method: 'upi',
  status: 'completed',
  amount: 378,
  refunds: [],
  settlementInfo: null,
  deletedAt: null,
  verification: null,
  gatewayTransactionId: 'pay_secret123',
  receipt: { transactionReference: 'UTR998877' },
  tipAmount: 0,
  createdAt: daysAgo(1),
  ...overrides,
});

function setup(
  order: Record<string, unknown> | null,
  opts: {
    biz?: Record<string, unknown> | null;
    payments?: Record<string, unknown>[];
    refunds?: Record<string, unknown>[];
    delivery?: Record<string, unknown> | null;
  } = {},
) {
  const prisma = {
    order: { findUnique: jest.fn().mockResolvedValue(order) },
    business: {
      findUnique: jest
        .fn()
        .mockResolvedValue(opts.biz === undefined ? business() : opts.biz),
    },
    payment: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue(opts.payments ?? [payment()]),
    },
    delivery: { findFirst: jest.fn().mockResolvedValue(opts.delivery ?? null) },
    refund: { findMany: jest.fn().mockResolvedValue(opts.refunds ?? []) },
  };
  const service = new CustomerOrderService(
    prisma as never,
    none,
    none,
    none,
    { isOrderPaymentConfigured: () => true } as never,
    none,
    { cancelByCustomer: jest.fn() } as never,
  );
  return { service, prisma };
}

const errorOf = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

describe('tracker: refund started (CX4, plan §4.14)', () => {
  it('a live order reads no refunds at all (no extra query on every poll)', async () => {
    const { service, prisma } = setup(
      orderRow({ status: 'preparing', actualCompletionTime: null }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.refund).toBeNull();
    expect(prisma.refund.findMany).not.toHaveBeenCalled();
  });

  it('a cancelled prepaid order shows the refund staff recorded, scoped to the order and its business', async () => {
    const { service, prisma } = setup(
      orderRow({ status: 'cancelled', paymentStatus: 'refunded' }),
      {
        refunds: [
          {
            amount: '300.00',
            status: 'completed',
            refundedAt: new Date('2026-10-21T10:00:00.000Z'),
          },
          {
            amount: '78.00',
            status: 'pending',
            refundedAt: new Date('2026-10-21T11:00:00.000Z'),
          },
        ],
      },
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.refund).toEqual({
      amount: 378,
      startedAt: '2026-10-21T10:00:00.000Z',
      completed: false,
    });
    expect(prisma.refund.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessId: 'r-1',
          // A failed gateway refund is not money going back.
          status: { in: ['pending', 'completed'] },
          // Nor one on a deleted or disputed payment (not on the bill).
          payment: {
            orderId: 'o-1',
            businessId: 'r-1',
            deletedAt: null,
            OR: [{ verification: null }, { verification: { not: 'disputed' } }],
          },
        },
      }),
    );
  });

  it('no refund rows = no refund line', async () => {
    const { service } = setup(orderRow({ status: 'cancelled' }));
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.refund).toBeNull();
  });

  it('CH-2b: the refund total is an exact decimal sum (a float reduce rounded 1.005 down)', async () => {
    const at = new Date('2026-10-21T10:00:00.000Z');
    const { service } = setup(
      orderRow({ status: 'cancelled', paymentStatus: 'refunded' }),
      {
        refunds: [
          { amount: '1.00', status: 'completed', refundedAt: at },
          { amount: '0.005', status: 'completed', refundedAt: at },
        ],
      },
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    // Float: Math.round(1.005 * 100) / 100 is 1.00; half-up decimals: 1.01.
    expect(order.refund).toMatchObject({ amount: 1.01, completed: true });
  });
});

describe('tracker: delivery ETA window (CX4, plan §4.11)', () => {
  it('ready time + the zone minutes, as a window', async () => {
    const { service } = setup(
      orderRow({
        status: 'preparing',
        orderType: 'delivery',
        actualCompletionTime: null,
        createdAt: new Date('2026-10-22T08:40:00.000Z'),
        estimatedCompletionTime: new Date('2026-10-22T09:02:00.000Z'),
      }),
      {
        delivery: {
          trackingToken: 'dt',
          status: 'pending',
          latitude: null,
          longitude: null,
          estimatedMinutes: 25,
          pickedUpAt: null,
          driver: null,
        },
      },
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    // 09:02 + 25 = 09:27 → 09:25–09:40.
    expect(order.deliveryEta).toEqual({
      from: '2026-10-22T09:25:00.000Z',
      to: '2026-10-22T09:40:00.000Z',
    });
  });

  it('none for a counter order', async () => {
    const { service } = setup(
      orderRow({ status: 'preparing', actualCompletionTime: null }),
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.deliveryEta).toBeNull();
  });
});

describe('GET public/order/track/:token/receipt (CX4)', () => {
  it('prints the stored server figures: lines, tax lines, discount, total, payments', async () => {
    const { service } = setup(orderRow());
    const r = await service.getReceiptByToken('tok', NOW);
    expect(r.pricing).toMatchObject({
      subtotal: 400,
      discountAmount: 40,
      couponCode: 'WELCOME10',
      taxAmount: 18,
      taxLines: [
        { name: 'CGST', amount: 9 },
        { name: 'SGST', amount: 9 },
      ],
      total: 378,
    });
    // A cancelled line is not on the bill.
    expect(r.lines).toEqual([
      {
        name: 'Paneer tikka',
        translations: {
          hi: { name: 'पनीर टिक्का' },
          mr: { name: 'पनीर टिक्का' },
        },
        quantity: 2,
        unitPrice: 200,
        totalPrice: 400,
        modifiers: ['Full'],
        removals: [],
      },
    ]);
    expect(r.payments).toEqual([
      {
        method: 'upi',
        amount: 378,
        refundedAmount: 0,
        paidAt: daysAgo(1).toISOString(),
      },
    ]);
    expect(r.totals).toMatchObject({ paid: 378, netPaid: 378, balanceDue: 0 });
    expect(r.order).toMatchObject({
      orderNumber: 'ORD-AB12-9F21',
      callNumber: '41',
      invoice: {
        number: 'INV2627/000123',
        invoicedAt: daysAgo(1).toISOString(),
        suppliedAt: null,
      },
      tableNumber: null,
    });
  });

  it('the seller: legal name, a GSTIN only when it is one (never a PAN), address, business phone', async () => {
    const { service } = setup(orderRow());
    const { business: b } = await service.getReceiptByToken('tok', NOW);
    expect(b).toMatchObject({
      name: 'Chai Point',
      legalName: 'Chai Point LLP',
      gstin: '27AAPFU0939F1ZV',
      address: '12 MG Road, Pune, MH, 411001',
      phone: '020 1234 5678',
    });

    // The phone only when the owner shows it on guest pages (off by default);
    // the address always on a tax invoice, else per the same setting.
    const hidden = setup(orderRow({ invoiceNumber: null, invoicedAt: null }), {
      biz: business({
        settings: {
          palette: 'graphite',
          storefront: { contactVisibility: { address: false } },
        },
      }),
    });
    const r3 = await hidden.service.getReceiptByToken('tok', NOW);
    expect(r3.business.phone).toBeNull();
    expect(r3.business.address).toBeNull();
    expect(JSON.stringify(r3)).not.toContain('020 1234 5678');
    const invoiced = setup(orderRow(), {
      biz: business({
        settings: {
          palette: 'graphite',
          storefront: { contactVisibility: { address: false } },
        },
      }),
    });
    const r4 = await invoiced.service.getReceiptByToken('tok', NOW);
    expect(r4.business.address).toBe('12 MG Road, Pune, MH, 411001');
    expect(r4.business.phone).toBeNull();

    const pan = setup(orderRow(), {
      biz: business({ settings: { palette: 'graphite' } }),
    });
    const r2 = await pan.service.getReceiptByToken('tok', NOW);
    expect(r2.business.gstin).toBeNull();
    expect(JSON.stringify(r2)).not.toContain('ABCDE1234F');
  });

  it('carries no guest contact, note, staff name, payment ids, gateway refs or discount reasons', async () => {
    const { service } = setup(orderRow());
    const json = JSON.stringify(await service.getReceiptByToken('tok', NOW));
    for (const secret of [
      'Asha',
      '+919876543210',
      'asha@example.test',
      'Shivaji Nagar',
      '98765 43210',
      'Ravi',
      'p-1',
      'PAY-0001',
      'pay_secret123',
      'UTR998877',
      'Staff note',
      'owner@chaipoint.test',
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  it('a declined or disputed payment is not on the bill', async () => {
    const { service } = setup(orderRow({ paymentStatus: 'partial' }), {
      payments: [
        payment({ id: 'p-a', status: 'failed', amount: 378 }),
        payment({ id: 'p-b', amount: 100, verification: 'disputed' }),
        payment({ id: 'p-c', amount: 200 }),
      ],
    });
    const r = await service.getReceiptByToken('tok', NOW);
    expect(r.payments.map((p) => p.amount)).toEqual([200]);
  });

  it('reads payments scoped to the order and its business', async () => {
    const { service, prisma } = setup(orderRow());
    await service.getReceiptByToken('tok', NOW);
    expect(prisma.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orderId: 'o-1', businessId: 'r-1', deletedAt: null },
      }),
    );
  });

  it('an unknown or deleted token is a 404; nothing else is read', async () => {
    const missing = setup(null);
    expect(
      (
        await errorOf(missing.service.getReceiptByToken('nope', NOW))
      ).getStatus(),
    ).toBe(404);
    expect(missing.prisma.payment.findMany).not.toHaveBeenCalled();

    const deleted = setup(orderRow({ deletedAt: daysAgo(2) }));
    expect(
      (
        await errorOf(deleted.service.getReceiptByToken('tok', NOW))
      ).getStatus(),
    ).toBe(404);
  });

  it('a link past tracker retention is 410 with no order data', async () => {
    const { service, prisma } = setup(
      orderRow({ actualCompletionTime: daysAgo(40) }),
    );
    const err = await errorOf(service.getReceiptByToken('tok', NOW));
    expect(err.getStatus()).toBe(410);
    expect(JSON.stringify(err.getResponse())).not.toContain('378');
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
  });

  it('a suspended business is 403, a deleted one 404', async () => {
    const s = setup(orderRow(), { biz: business({ status: 'suspended' }) });
    expect(
      (await errorOf(s.service.getReceiptByToken('tok', NOW))).getStatus(),
    ).toBe(403);
    const d = setup(orderRow(), { biz: business({ status: 'deleted' }) });
    expect(
      (await errorOf(d.service.getReceiptByToken('tok', NOW))).getStatus(),
    ).toBe(404);
  });

  it('a bill before invoicing has no invoice block; an app order (s.9(5)) never does', async () => {
    const bill = setup(orderRow({ invoiceNumber: null, invoicedAt: null }));
    expect(
      (await bill.service.getReceiptByToken('tok', NOW)).order.invoice,
    ).toBeNull();
    const app = setup(orderRow({ taxRegime: 'ecom_9_5' }));
    expect(
      (await app.service.getReceiptByToken('tok', NOW)).order.invoice,
    ).toBeNull();
  });

  it('a refund started shows on the receipt too', async () => {
    const { service } = setup(orderRow({ paymentStatus: 'refunded' }), {
      refunds: [
        {
          amount: '378.00',
          status: 'completed',
          refundedAt: new Date('2026-10-21T12:00:00.000Z'),
        },
      ],
    });
    const r = await service.getReceiptByToken('tok', NOW);
    expect(r.refund).toEqual({
      amount: 378,
      startedAt: '2026-10-21T12:00:00.000Z',
      completed: true,
    });
  });
});

describe('tracker: the rider after the order ends (CX4)', () => {
  const delivery = (status: string) => ({
    trackingToken: 'dt',
    status,
    latitude: null,
    longitude: null,
    estimatedMinutes: 20,
    pickedUpAt: null,
    driver: { name: 'Sunil', phone: '+919811112222' },
  });

  it('shows the rider while the delivery is on its way', async () => {
    const { service } = setup(
      orderRow({
        status: 'serving',
        orderType: 'delivery',
        actualCompletionTime: null,
      }),
      { delivery: delivery('in_transit') },
    );
    const { order } = await service.getOrderByToken('tok', NOW);
    expect(order.courier).toEqual({ name: 'Sunil', phone: '+919811112222' });
  });

  it('drops the rider once delivered or the order ended', async () => {
    for (const [row, d] of [
      [
        orderRow({
          status: 'serving',
          orderType: 'delivery',
          actualCompletionTime: null,
        }),
        delivery('delivered'),
      ],
      [
        orderRow({ status: 'completed', orderType: 'delivery' }),
        delivery('in_transit'),
      ],
    ] as const) {
      const { service } = setup(row, { delivery: d });
      const { order } = await service.getOrderByToken('tok', NOW);
      expect(order.courier).toBeNull();
      expect(JSON.stringify(order)).not.toContain('+919811112222');
    }
  });
});
