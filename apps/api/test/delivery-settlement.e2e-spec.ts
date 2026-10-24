// QA-5 "delivery closes the order" against a REAL database (pos_test): the
// full cash-on-delivery journey through the real DeliveryService,
// OrderService, PaymentService and CashDrawerService (only the realtime
// gateway, tables, loyalty, inventory and menu are stubbed: no DB rows of
// their own here).
//
// 1. Assign refused before the restaurant accepts the order.
// 2. Accept → assign → rider link → Picked up: the order leaves the KDS
//    (kitchen done, every line served).
// 3. Delivered needs a collection; a wrong amount is refused; the right one
//    makes one cash payment (into the open drawer), issues the invoice and
//    closes the order. A resend of the same collection replays it.
// 4. With the drawer closed, a second COD order's cash lands as late cash in
//    the most recent session (LATE_CASH audit row).
// 5. A failed delivery: the board keeps it in "Needs action", then pickup.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/delivery-settlement.e2e-spec.ts
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { DeliveryService } from 'src/modules/delivery/delivery.service';
import { createPendingDelivery } from 'src/modules/delivery/delivery-record';
import { OrderService } from 'src/modules/order/order.service';
import { PaymentService } from 'src/modules/payment/payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { assignInvoiceNumberInTx } from 'src/modules/tax/utils/invoice-number';
import { deleteTestAuditRows } from './helpers/audit-maintenance';
import { orderServiceWithPacks } from './helpers/order-packs';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const code = (e: unknown) =>
  (e as { getResponse?: () => { code?: string } }).getResponse?.().code;

d('QA-5 delivery closes the order on pos_test', () => {
  let prisma: PrismaService;
  let delivery: DeliveryService;
  let orders: OrderService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const driverIds = [randomUUID(), randomUUID()];
  const drawerId = randomUUID();
  const TOTAL = 586.96;

  async function placeCod(n: number) {
    const id = randomUUID();
    await prisma.order.create({
      data: {
        id,
        orderNumber: `QA5-${run}-${n}`,
        businessId,
        orderType: 'delivery',
        orderSource: 'online',
        status: 'pending_approval',
        paymentStatus: 'pending',
        balanceDue: TOTAL,
        customerInfo: { name: 'Guest', paymentMethod: 'cash' },
        items: [
          {
            id: randomUUID(),
            menuItemId: 'm-1',
            name: 'Butter Chicken',
            quantity: 1,
            basePrice: TOTAL,
            totalPrice: TOTAL,
            status: 'pending',
          },
        ],
        pricing: {
          subtotal: 559.01,
          taxRate: 5,
          taxAmount: 27.95,
          total: TOTAL,
        },
        timestamps: { placedAt: new Date().toISOString() },
        auditTrail: [],
      },
    });
    await prisma.$transaction((tx) =>
      createPendingDelivery(tx, {
        businessId,
        orderId: id,
        customerName: 'Guest',
        customerPhone: '+919800000001',
        customerAddress: '12 MG Road, Pune',
        deliveryFee: 40,
        feeTax: 2,
        estimatedMinutes: 20,
        prepMinutes: 15,
        location: { lat: 18.52, lng: 73.85 },
      }),
    );
    const row = await prisma.delivery.findFirstOrThrow({
      where: { orderId: id, businessId },
    });
    return { orderId: id, deliveryId: row.id };
  }

  const accept = (orderId: string) =>
    prisma.order.updateMany({
      where: { id: orderId, businessId },
      data: { status: 'active' },
    });
  const tokenOf = (u: string) => u.split('/').pop()!;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    const drawers = new CashDrawerService(prisma);
    const payments = new PaymentService(
      prisma,
      {
        generateInvoiceNumberInTx: (tx: never, id: string) =>
          assignInvoiceNumberInTx(tx, id),
      } as never,
      drawers,
    );
    orders = orderServiceWithPacks(
      prisma,
      {
        emitOrderUpdated: () => undefined,
        emitItemStatusChanged: () => undefined,
        emitOrderCreated: () => undefined,
        emitOrderCompleted: () => undefined,
      } as never,
      { checkOrderLimit: async () => ({ allowed: true }) } as never,
      {
        findByIdOrFail: async () => null,
        startSession: async () => undefined,
        endSession: async () => undefined,
      } as never,
      {
        earnOnCompletionTx: async () => undefined,
        releaseRedemptionTx: async () => 0,
      } as never,
      { getSettings: async () => ({ enabled: false }) } as never,
      {
        reconcile: async () => ({ snapshotted: 0, posted: 0, stockStates: [] }),
        checkLines: async () => ({ overridden: [] }),
      } as never,
      {
        getPricingMenu(
          this: { getMenu: (b: string) => unknown },
          b: string,
        ): unknown {
          return this.getMenu(b);
        },
        getMenu: async () => ({ items: [], categories: [] }),
      } as never,
      { emit: () => true } as never,
      {} as never,
    );
    delivery = new DeliveryService(
      prisma,
      undefined,
      undefined,
      orders,
      payments,
    );
    await prisma.user.create({
      data: { id: ownerId, email: `qa5-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `QA5 ${run}`,
        slug: `qa5-${run}`,
        ownerId,
        timezone: 'Asia/Kolkata',
        address: {},
        contact: {},
        businessInfo: {},
        settings: {
          tax: {
            enabled: true,
            regime: 'gst_india',
            invoicePrefix: 'INV',
            financialYearStart: 4,
          },
        },
        enabledFeatures: ['delivery'],
      },
    });
    await prisma.deliveryDriver.createMany({
      data: driverIds.map((id, i) => ({
        id,
        businessId,
        name: `Rider ${i}`,
        phone: `+9198000001${10 + i}`,
        status: 'available',
      })),
    });
    await prisma.cashDrawerSession.create({
      data: {
        id: drawerId,
        businessId,
        openedById: ownerId,
        status: 'open',
        openingAmount: 1000,
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    const where = { businessId };
    await prisma.payment.deleteMany({ where });
    await prisma.delivery.deleteMany({ where });
    await prisma.deliveryDriver.deleteMany({ where });
    await prisma.cashDrawerSession.deleteMany({ where });
    await prisma.order.deleteMany({ where });
    await prisma.invoiceCounter.deleteMany({ where });
    await prisma
      .$executeRawUnsafe(
        `DELETE FROM sales_day_dirty WHERE business_id = $1`,
        businessId,
      )
      .catch(() => undefined);
    await deleteTestAuditRows(prisma, [businessId]);
    await prisma.business.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('the full COD journey ends closed, paid, invoiced, in the drawer, off the KDS', async () => {
    const { orderId, deliveryId } = await placeCod(1);

    // 1. Not before acceptance.
    const early = await delivery
      .assignDelivery(businessId, orderId, driverIds[0], ownerId)
      .catch((e: unknown) => e);
    expect(code(early)).toBe('DELIVERY_ORDER_NOT_ACCEPTED');
    expect(
      (
        await prisma.deliveryDriver.findUniqueOrThrow({
          where: { id: driverIds[0] },
        })
      ).status,
    ).toBe('available');

    // 2. Accept, assign, rider link, picked up = kitchen done.
    await accept(orderId);
    await delivery.assignDelivery(businessId, orderId, driverIds[0], ownerId);
    const { url: link } = await delivery.issueRiderLink(
      businessId,
      deliveryId,
      ownerId,
    );
    const token = tokenOf(link);
    expect((await delivery.riderJob(token)).order.collect).toEqual({
      amount: '586.96',
      currency: 'INR',
    });
    await delivery.riderMove(token, 'picked_up');
    const cooking = await prisma.order.findFirstOrThrow({
      where: { id: orderId, businessId },
    });
    expect(cooking.status).toBe('serving');
    expect(
      (cooking.items as Array<{ status: string }>).every(
        (i) => i.status === 'served',
      ),
    ).toBe(true);
    await delivery.riderMove(token, 'in_transit');

    // 3. Delivered needs the collection, at the right amount.
    expect(
      code(await delivery.riderMove(token, 'delivered').catch((e) => e)),
    ).toBe('DELIVERY_COLLECTION_REQUIRED');
    const key = randomUUID();
    expect(
      code(
        await delivery
          .riderMove(token, 'delivered', undefined, new Date(), {
            method: 'cash',
            amount: '500.00',
            idempotencyKey: key,
          })
          .catch((e) => e),
      ),
    ).toBe('DELIVERY_COLLECTION_MISMATCH');
    expect(await prisma.payment.count({ where: { orderId } })).toBe(0);

    const collected = {
      method: 'cash' as const,
      amount: '586.96',
      idempotencyKey: key,
    };
    const done = await delivery.riderMove(
      token,
      'delivered',
      undefined,
      new Date(),
      collected,
    );
    expect(done.state).toBe('ended');
    // The offline queue resends it: replayed, not paid twice.
    await delivery.riderMove(
      token,
      'delivered',
      undefined,
      new Date(),
      collected,
    );

    const order = await prisma.order.findFirstOrThrow({
      where: { id: orderId, businessId },
    });
    expect(order).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
    expect(Number(order.balanceDue)).toBe(0);
    expect(order.invoiceNumber).toMatch(/^INV/);
    expect(order.invoicedAt).toBeInstanceOf(Date);

    const pays = await prisma.payment.findMany({ where: { orderId } });
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({
      method: 'cash',
      status: 'completed',
      processedBy: null,
      idempotencyKey: `delivery:${deliveryId}:${key}`,
    });
    expect(Number(pays[0].amount)).toBe(TOTAL);

    const drawer = await prisma.cashDrawerSession.findUniqueOrThrow({
      where: { id: drawerId },
    });
    expect(drawer.cashIn).toEqual([
      expect.objectContaining({ paymentId: pays[0].id, amount: TOTAL }),
    ]);

    const row = await prisma.delivery.findUniqueOrThrow({
      where: { id: deliveryId },
    });
    expect(row.status).toBe('delivered');
    expect(
      (
        await prisma.deliveryDriver.findUniqueOrThrow({
          where: { id: driverIds[0] },
        })
      ).status,
    ).toBe('available');
  });

  it('with the drawer closed, the rider’s cash is late cash in the last session', async () => {
    await prisma.cashDrawerSession.update({
      where: { id: drawerId },
      data: {
        status: 'closed',
        closedAt: new Date(),
        closedById: ownerId,
        expectedAmount: 1586.96,
        actualAmount: 1586.96,
        difference: 0,
      },
    });
    const { orderId, deliveryId } = await placeCod(2);
    await accept(orderId);
    await delivery.assignDelivery(businessId, orderId, driverIds[1], ownerId);
    const token = tokenOf(
      (await delivery.issueRiderLink(businessId, deliveryId, ownerId)).url,
    );
    await delivery.riderMove(token, 'picked_up');
    await delivery.riderMove(token, 'in_transit');
    await delivery.riderMove(token, 'delivered', undefined, new Date(), {
      method: 'cash',
      amount: '586.96',
      idempotencyKey: randomUUID(),
    });
    const order = await prisma.order.findFirstOrThrow({
      where: { id: orderId, businessId },
    });
    expect(order).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
    const drawer = await prisma.cashDrawerSession.findUniqueOrThrow({
      where: { id: drawerId },
    });
    const late = (drawer.cashIn as Array<Record<string, unknown>>).filter(
      (c) => c.late === true,
    );
    expect(late).toHaveLength(1);
    // The rider still owes the drawer this cash: variance recomputed.
    expect(Number(drawer.expectedAmount)).toBeCloseTo(1586.96 + TOTAL, 2);
    const audit = await prisma.auditLog.findFirst({
      where: { businessId, action: 'LATE_CASH' },
    });
    expect(audit).not.toBeNull();
  });

  it('two sends of the same collection at once (the queue after a timeout): one payment', async () => {
    const { orderId, deliveryId } = await placeCod(4);
    await accept(orderId);
    const free = await prisma.deliveryDriver.findFirstOrThrow({
      where: { businessId, status: 'available' },
    });
    await delivery.assignDelivery(businessId, orderId, free.id, ownerId);
    const token = tokenOf(
      (await delivery.issueRiderLink(businessId, deliveryId, ownerId)).url,
    );
    await delivery.riderMove(token, 'picked_up');
    await delivery.riderMove(token, 'in_transit');
    const collected = {
      method: 'upi' as const,
      amount: '586.96',
      idempotencyKey: randomUUID(),
    };
    const results = await Promise.allSettled([
      delivery.riderMove(token, 'delivered', undefined, new Date(), collected),
      delivery.riderMove(token, 'delivered', undefined, new Date(), collected),
    ]);
    // Neither send is a money refusal (a lost move race is a 409 the page refreshes on).
    for (const r of results) {
      if (r.status === 'rejected') {
        expect(code(r.reason)).toBe('DELIVERY_INVALID_TRANSITION');
      }
    }
    const pays = await prisma.payment.findMany({ where: { orderId } });
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({
      method: 'upi',
      verification: 'unverified',
    });
    const order = await prisma.order.findFirstOrThrow({
      where: { id: orderId, businessId },
    });
    expect(order).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
  });

  it('a failed delivery stays in Needs action until staff decide; pickup clears it', async () => {
    const { orderId, deliveryId } = await placeCod(3);
    await accept(orderId);
    await delivery.assignDelivery(businessId, orderId, driverIds[0], ownerId);
    const token = tokenOf(
      (await delivery.issueRiderLink(businessId, deliveryId, ownerId)).url,
    );
    await delivery.riderMove(token, 'picked_up');
    await delivery.riderMove(token, 'failed', { code: 'unreachable' });
    let board = await delivery.getBoard(businessId);
    expect(board.deliveries.find((x) => x.id === deliveryId)).toMatchObject({
      needsAction: true,
      status: 'failed',
    });
    expect(board.recent.some((x) => x.id === deliveryId)).toBe(false);
    // The order is off the KDS (kitchen done at pick-up) and still open.
    expect(
      (
        await prisma.order.findFirstOrThrow({
          where: { id: orderId, businessId },
        })
      ).status,
    ).toBe('serving');

    await delivery.switchToPickup(businessId, deliveryId, ownerId);
    board = await delivery.getBoard(businessId);
    expect(board.deliveries.some((x) => x.id === deliveryId)).toBe(false);
    expect(board.recent.find((x) => x.id === deliveryId)).toMatchObject({
      resolution: 'pickup',
      needsAction: false,
    });
  });
});
