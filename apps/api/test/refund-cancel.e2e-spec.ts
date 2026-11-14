// CQ-5 (cafe A-6, A-16; restaurant-ent RE-8): refund and cancel of a paid
// order against a REAL database (pos_test), through the real Order, Payment,
// Tax, CashDrawer and Analytics services (helpers/golden-services.ts).
//
// The cafe's day: Order 1 (a coffee for the kitchen) paid ₹ by UPI, Order 2
// paid in cash. Order 1 is refunded in full back to UPI, then cancelled.
//
// 1. Before: the dashboard says "Paid by UPI" for part of the day.
// 2. The full refund back to UPI (no reason needed: not cash for a non-cash
//    payment) leaves the order OPEN with payment status `refunded` — the
//    server does not close it; the cancel step does (web: the refund-first
//    list carries on into the cancel).
// 3. Cancel after the full refund: cancelled, its lines cancelled, off the
//    kitchen's active list (no "Late" ticket left behind).
// 4. Dashboard: UPI's share and the method list are net of the refund (0 %,
//    no UPI row); net sales = the cash bill; the hour chart's values add up
//    to net sales; top items no longer count the cancelled coffee.
// 5. An unpaid order adds nothing to the hour chart's money (RE-8).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/refund-cancel.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { AnalyticsService } from 'src/modules/analytics/analytics.service';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const OPEN_ALL_WEEK = Object.fromEntries(
  [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ].map((day) => [day, { open: '00:00', close: '23:59', isClosed: false }]),
);

const MENU = {
  categories: [
    { id: 'c-hot', name: 'Hot drinks', requiresKitchen: true, isActive: true },
    { id: 'c-cold', name: 'Bottled', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-coffee',
      categoryId: 'c-hot',
      name: 'Cappuccino',
      price: 180,
      isAvailable: true,
    },
    {
      id: 'm-water',
      categoryId: 'c-cold',
      name: 'Water',
      price: 20,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

d('CQ-5 refund then cancel of a paid UPI order on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let analytics: AnalyticsService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const drawerId = randomUUID();
  const owner = { role: 'restaurant_owner', userId: ownerId };

  let upiOrderId = '';
  let upiPaymentId = '';
  let upiTotal = 0;
  let cashTotal = 0;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    analytics = new AnalyticsService(
      prisma,
      s.payments,
      s.drawers,
      {} as never,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `cq5-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `CQ-5 Cafe ${run}`,
        slug: `cq5-${run}`,
        type: 'cafe',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'menu', 'kds', 'analytics'],
        settings: {
          businessHours: OPEN_ALL_WEEK,
          tax: {
            enabled: true,
            regime: 'gst_india',
            regionCode: '27',
            defaultTaxRate: 5,
            invoicePrefix: 'INV',
            financialYearStart: 4,
          },
        },
      },
    });
    await prisma.businessUser.create({
      data: { businessId, userId: ownerId, role: 'restaurant_owner' },
    });
    const menu = await seedCatalogFromBlob(prisma, businessId, MENU);
    await recordMenuRevision(prisma, businessId, menu.revision, MENU);
    await prisma.cashDrawerSession.create({
      data: {
        id: drawerId,
        businessId,
        openedById: ownerId,
        status: 'open',
        openingAmount: 1000,
      },
    });

    const order = async (
      key: string,
      menuItemId: string,
      name: string,
      basePrice: number,
    ) => {
      const res = await s.orders.createOrder(
        businessId,
        ownerId,
        'Owner',
        {
          orderType: 'takeaway',
          idempotencyKey: `cq5-${key}-${run}`,
          items: [{ menuItemId, name, quantity: 1, basePrice }],
        } as never,
        { actorRole: 'restaurant_owner' },
      );
      return res.order.id;
    };
    const pay = async (orderId: string, method: 'upi' | 'cash') => {
      const row = await prisma.order.findFirstOrThrow({
        where: { id: orderId, businessId },
      });
      const amount = Number(row.balanceDue);
      await s.payments.createSplitPayment(businessId, ownerId, {
        orderId,
        idempotencyKey: `cq5-pay-${orderId}`,
        payments: [
          method === 'cash'
            ? { method, amount, cashReceived: amount }
            : { method, amount },
        ],
      });
      return amount;
    };

    upiOrderId = await order('upi', 'm-coffee', 'Cappuccino', 180);
    await s.orders.printKot(businessId, upiOrderId, ownerId);
    upiTotal = await pay(upiOrderId, 'upi');
    const cashOrderId = await order('cash', 'm-water', 'Water', 20);
    cashTotal = await pay(cashOrderId, 'cash');
    upiPaymentId = (
      await prisma.payment.findFirstOrThrow({
        where: { orderId: upiOrderId, businessId },
      })
    ).id;
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId])).toEqual({});
    await prisma.$disconnect();
  });

  /** The kitchen display's read (`GET …/orders/active?excludePendingApproval`). */
  const kitchen = async () => {
    const res = (await s.orders.getActiveOrders(businessId, undefined, {
      excludePendingApproval: true,
    })) as unknown as { orders: Array<{ id: string }> };
    return res.orders.map((o) => o.id);
  };
  const overview = () =>
    analytics.getOverview(businessId, {}, 'restaurant_owner');

  it('1. before: UPI holds part of the day, the coffee is on the kitchen list', async () => {
    const o = await overview();
    expect(o.figures.paidBy.method).toBe('upi');
    expect(o.figures.paidBy.amount).toBe(upiTotal);
    expect(o.figures.paidBy.total).toBe(upiTotal + cashTotal);
    expect(o.figures.methods.map((m) => m.method).sort()).toEqual([
      'cash',
      'upi',
    ]);
    expect(await kitchen()).toContain(upiOrderId);
  });

  it('2. a full refund back to UPI leaves the order open, refunded', async () => {
    const res = await s.payments.processRefund(
      businessId,
      upiPaymentId,
      ownerId,
      {
        amount: upiTotal,
        refundMethod: 'upi',
        idempotencyKey: `cq5-refund-${run}`,
      } as never,
    );
    expect(res).toMatchObject({ orderPaymentStatus: 'refunded' });
    const row = await prisma.order.findFirstOrThrow({
      where: { id: upiOrderId, businessId },
    });
    expect(row.paymentStatus).toBe('refunded');
    expect(row.status).not.toBe('cancelled');
    // Still on the kitchen's list until it is cancelled: the web carries on
    // from the refund into the cancel (CQ-5).
    expect(await kitchen()).toContain(upiOrderId);
  });

  it('3. cancel after the full refund: cancelled, lines cancelled, off the kitchen list', async () => {
    await s.orders.updateOrderStatus(
      businessId,
      upiOrderId,
      ownerId,
      { status: 'cancelled', reason: 'Order cancelled' } as never,
      owner,
    );
    const row = await prisma.order.findFirstOrThrow({
      where: { id: upiOrderId, businessId },
    });
    expect(row.status).toBe('cancelled');
    const lines = row.items as unknown as Array<{ status: string }>;
    expect(lines.every((l) => l.status === 'cancelled')).toBe(true);
    expect(await kitchen()).not.toContain(upiOrderId);
  });

  it('4. dashboard: paid-by and methods net of the refund; hours add up to net sales', async () => {
    const o = await overview();
    expect(o.figures.netSales.value).toBe(cashTotal);
    expect(o.figures.paidBy).toMatchObject({
      method: 'upi',
      amount: 0,
      total: cashTotal,
      share: 0,
    });
    expect(o.figures.methods).toEqual([{ method: 'cash', amount: cashTotal }]);
    const hourSum = o.hours.reduce((a, h) => a + h.value, 0);
    expect(Math.round(hourSum * 100) / 100).toBe(o.figures.netSales.value);
    expect(o.topItems.items.map((i) => i.name)).not.toContain('Cappuccino');
  });

  it('5. an unpaid order adds no money to the hour chart (RE-8)', async () => {
    await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'takeaway',
        idempotencyKey: `cq5-unpaid-${run}`,
        items: [
          {
            menuItemId: 'm-coffee',
            name: 'Cappuccino',
            quantity: 3,
            basePrice: 180,
          },
        ],
      } as never,
      { actorRole: 'restaurant_owner' },
    );
    const o = await overview();
    const hourSum = o.hours.reduce((a, h) => a + h.value, 0);
    expect(Math.round(hourSum * 100) / 100).toBe(o.figures.netSales.value);
    expect(o.figures.netSales.value).toBe(cashTotal);
    // …though it is an order placed in its hour (the cancelled one is not).
    expect(o.hours.reduce((a, h) => a + h.orders, 0)).toBe(2);
  });
});
