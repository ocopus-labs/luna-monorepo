// ORD-2 golden net: the restaurant table and delivery side-effects of an
// order against a REAL database (pos_test), through the real Order and Table
// services and the delivery pack. It freezes what seat, transfer, merge,
// split, cancel and a delivery order write (table rows, sessions, audit rows,
// the delivery row) and how many statements each issues, so moving those
// side-effects out of `order.service` behind lifecycle hooks (ORD-2) is
// judged against the numbers the code had before the move.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/golden-tables.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { countQueries, describeStatements } from './helpers/query-count';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { OrderLifecycleHooks } from 'src/modules/order/order-lifecycle-hooks';
import type { OrderLifecycleHook } from 'src/lib/orders/order-lifecycle';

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
    { id: 'c-food', name: 'Food', requiresKitchen: true, isActive: true },
  ],
  items: [
    {
      id: 'm-dosa',
      categoryId: 'c-food',
      name: 'Masala Dosa',
      price: 149,
      isAvailable: true,
    },
    {
      id: 'm-idli',
      categoryId: 'c-food',
      name: 'Idli',
      price: 60,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

/**
 * Statements each step issued before ORD-2 moved the table and delivery
 * side-effects behind hooks (measured on pos_test at origin/dev 18c69e6e).
 * A changed number here is a behaviour change: say why in the PR.
 */
const EXPECTED_COUNTS: Record<string, number> = {
  'POST orders (dine-in, seats T1)': 21,
  'POST orders (dine-in, seats T2)': 21,
  'POST orders/:id/transfer (T1 → T3)': 17,
  'POST orders/:id/merge (T2 into T3)': 30,
  // CH-FX2: 31 (was 32): the unlocked preview read is gone; the checks run
  // on the order read under its lock.
  'POST orders/:id/split (one line → T4)': 31,
  'PATCH orders/:id/status cancelled (frees T4)': 23,
  'POST orders (delivery, pending delivery row)': 20,
  'POST orders/:id/items/:itemId/cancel last line (frees T1)': 24,
  'PATCH orders/:id/status completed unpaid (frees T2)': 17,
  'POST orders/:id/recall (re-seats T2)': 11,
  'POST orders/:id/kot (dine-in, no PIN)': 7,
  'POST orders/:id/accept QR (seats T4)': 13,
};

d('ORD-2 golden tables and delivery on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const t = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  // Another tenant and its table (ORD-11: never usable from this business).
  const otherBusinessId = randomUUID();
  const foreignTableId = randomUUID();
  const counted: Record<string, number> = {};

  let orderA = '';
  let orderB = '';
  let orderC = '';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `golden-t-${run}@example.test`,
        name: 'Owner',
      },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `Golden Tables ${run}`,
        slug: `golden-t-${run}`,
        type: 'restaurant',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: [
          'pos',
          'orders',
          'menu',
          'kds',
          'tables',
          'delivery',
          'qr-ordering',
        ],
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
          ordering: { selfOrderEnabled: true, qrRequireSeated: false },
        },
      },
    });
    await prisma.businessFeatureGrant.create({
      data: {
        businessId,
        slug: 'qr-ordering',
        source: 'grandfather',
        expiresAt: new Date(Date.now() + 90 * 86_400_000),
        createdBy: 'test:ord-2',
      },
    });
    await prisma.businessUser.create({
      data: { businessId, userId: ownerId, role: 'restaurant_owner' },
    });
    // CAT-7a: the catalog is rows only.
    const menu = await seedCatalogFromBlob(prisma, businessId, MENU);
    await recordMenuRevision(prisma, businessId, menu.revision, MENU);
    for (const [i, id] of t.entries()) {
      await prisma.table.create({
        data: {
          id,
          businessId,
          tableNumber: `T${i + 1}`,
          displayName: `Table ${i + 1}`,
          capacity: 4,
          position: { x: i * 100, y: 0 },
          settings: {},
          qrToken: `qr${run}t${i}`,
        },
      });
    }
    await prisma.business.create({
      data: {
        id: otherBusinessId,
        name: `Golden Other ${run}`,
        slug: `golden-t2-${run}`,
        type: 'restaurant',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'tables'],
        settings: {},
      },
    });
    await prisma.table.create({
      data: {
        id: foreignTableId,
        businessId: otherBusinessId,
        tableNumber: 'X1',
        displayName: 'Other 1',
        capacity: 2,
        position: { x: 0, y: 0 },
        settings: {},
        qrToken: `qr${run}x1`,
      },
    });
    // Warm-up: the day counter's first insert takes another path.
    await s.orders.createOrder(businessId, ownerId, 'Owner', {
      orderType: 'takeaway',
      items: [
        { menuItemId: 'm-idli', name: 'Idli', quantity: 1, basePrice: 60 },
      ],
    } as never);
  });

  afterAll(async () => {
    if (!prisma) return;
    process.stdout.write(
      `ORD-2 table query counts: ${JSON.stringify(counted)}\n`,
    );
    await purgeBusinesses(prisma, [businessId, otherBusinessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId, otherBusinessId])).toEqual({});
    await prisma.$disconnect();
  });

  /** Count `fn`; the counts are checked together in the last test. */
  const sql: Record<string, string> = {};
  async function counting<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const { result, count, statements } = await countQueries(fn);
    counted[name] = count;
    sql[name] = describeStatements(statements);
    return result;
  }

  const table = (id: string) =>
    prisma.table.findFirstOrThrow({
      where: { id, businessId },
      select: { status: true, currentSession: true },
    });
  const session = async (id: string) =>
    (await table(id)).currentSession as Record<string, unknown> | null;
  const audits = (action: string) =>
    prisma.auditLog.findMany({
      where: { businessId, action },
      orderBy: { createdAt: 'asc' },
      select: { resource: true, resourceId: true, details: true },
    });
  const dineIn = (tableId: string, key: string) =>
    ({
      orderType: 'dine_in',
      tableId,
      idempotencyKey: `golden-t-${run}-${key}`,
      items: [
        {
          menuItemId: 'm-dosa',
          name: 'Masala Dosa',
          quantity: 1,
          basePrice: 149,
        },
        { menuItemId: 'm-idli', name: 'Idli', quantity: 2, basePrice: 60 },
      ],
    }) as never;

  it('1. a dine-in order seats its table in the order transaction', async () => {
    const a = await counting('POST orders (dine-in, seats T1)', () =>
      s.orders.createOrder(businessId, ownerId, 'Owner', dineIn(t[0], 'a'), {
        actorRole: 'restaurant_owner',
      }),
    );
    orderA = a.order.id;
    expect(a.order.table).toMatchObject({ tableNumber: 'T1' });
    expect(await table(t[0])).toMatchObject({ status: 'occupied' });
    expect(await session(t[0])).toMatchObject({
      orderId: orderA,
      orderNumber: a.order.orderNumber,
      staffId: ownerId,
      staffName: 'Owner',
    });
    const start = await audits('START_SESSION');
    expect(start).toHaveLength(1);
    expect(start[0]).toMatchObject({
      resource: 'table',
      resourceId: t[0],
      details: { orderId: orderA, outcome: 'started' },
    });
    expect(
      s.events.filter(([n]) => n === 'table.updated').map(([, p]) => p),
    ).toContainEqual(
      expect.objectContaining({ tableId: t[0], status: 'occupied' }),
    );

    const b = await counting('POST orders (dine-in, seats T2)', () =>
      s.orders.createOrder(businessId, ownerId, 'Owner', dineIn(t[1], 'b'), {
        actorRole: 'restaurant_owner',
      }),
    );
    orderB = b.order.id;
    expect(await table(t[1])).toMatchObject({ status: 'occupied' });
  });

  it('2. transfer moves the order and both tables in one transaction', async () => {
    const res = await counting('POST orders/:id/transfer (T1 → T3)', () =>
      s.orders.transferOrder(businessId, orderA, ownerId, {
        targetTableId: t[2],
      }),
    );
    expect(res.order).toMatchObject({
      tableId: t[2],
      tableNumber: 'T3',
      // The order's `table` as read with the order write, before the seat.
      table: { id: t[2], status: 'available' },
    });
    expect(await table(t[0])).toEqual({
      status: 'available',
      currentSession: null,
    });
    expect(await table(t[2])).toMatchObject({ status: 'occupied' });
    expect(await session(t[2])).toMatchObject({ orderId: orderA });
    const [audit] = await audits('order.transfer');
    expect(audit.details).toEqual({
      orderNumber: res.order.orderNumber,
      fromTableId: t[0],
      toTableId: t[2],
      sourceTableFreed: true,
      targetSeat: 'started',
    });
    const trail = (
      await prisma.order.findFirstOrThrow({
        where: { id: orderA },
        select: { auditTrail: true },
      })
    ).auditTrail as Array<{ action: string; details: unknown }>;
    expect(trail.at(-1)).toMatchObject({
      action: 'order.transferred',
      details: {
        fromTableId: t[0],
        // A POS dine-in order never stored its table number (frozen as is).
        fromTableNumber: null,
        toTableId: t[2],
        toTableNumber: 'T3',
      },
    });
    // The wrong target is refused before anything moves.
    await expect(
      s.orders.transferOrder(businessId, orderA, ownerId, {
        targetTableId: t[1],
      }),
    ).rejects.toThrow(
      'Target table is occupied, must be available or reserved',
    );
  });

  it('3. merge frees the source table when no open order is left on it', async () => {
    const res = await counting('POST orders/:id/merge (T2 into T3)', () =>
      s.orders.mergeOrders(businessId, orderA, ownerId, {
        sourceOrderId: orderB,
      }),
    );
    expect(res.order).toMatchObject({ id: orderA });
    expect(
      (await prisma.order.findFirstOrThrow({ where: { id: orderB } })).status,
    ).toBe('cancelled');
    expect(await table(t[1])).toEqual({
      status: 'available',
      currentSession: null,
    });
    expect(await table(t[2])).toMatchObject({ status: 'occupied' });
  });

  it('4. split seats the target table for the split-off order', async () => {
    const row = await prisma.order.findFirstOrThrow({ where: { id: orderA } });
    const lines = row.items as Array<{ id: string; name: string }>;
    const idli = lines.find((l) => l.name === 'Idli');
    if (!idli) throw new Error('no Idli line');
    const res = await counting('POST orders/:id/split (one line → T4)', () =>
      s.orders.splitOrder(businessId, orderA, ownerId, 'Owner', {
        itemIds: [idli.id],
        targetTableId: t[3],
      }),
    );
    if (!('newOrder' in res)) throw new Error('split fell back to a transfer');
    orderC = res.newOrder.id;
    expect(res.newOrder).toMatchObject({ tableId: t[3], tableNumber: 'T4' });
    expect(await table(t[3])).toMatchObject({ status: 'occupied' });
    expect(await session(t[3])).toMatchObject({
      orderId: orderC,
      customerCount: 1,
      source: 'manual',
    });
    const starts = await audits('START_SESSION');
    expect(starts.at(-1)).toMatchObject({ resourceId: t[3] });
  });

  it('5. cancelling the only open order on a table frees it', async () => {
    await counting('PATCH orders/:id/status cancelled (frees T4)', () =>
      s.orders.updateOrderStatus(
        businessId,
        orderC,
        ownerId,
        { status: 'cancelled', reason: 'Guest left' } as never,
        { role: 'restaurant_owner', name: 'Owner' },
      ),
    );
    expect(await table(t[3])).toEqual({
      status: 'available',
      currentSession: null,
    });
    expect(
      s.events.filter(([n]) => n === 'table.updated').map(([, p]) => p),
    ).toContainEqual(
      expect.objectContaining({ tableId: t[3], status: 'available' }),
    );
  });

  it('6. a delivery order gets its pending delivery row in the order transaction', async () => {
    const res = await counting(
      'POST orders (delivery, pending delivery row)',
      () =>
        s.orders.createOrder(
          businessId,
          ownerId,
          'Owner',
          {
            orderType: 'delivery',
            idempotencyKey: `golden-t-${run}-dlv`,
            customerInfo: {
              name: 'Asha',
              phone: '9876543210',
              address: { line1: '12 MG Road', city: 'Pune' },
            },
            items: [
              {
                menuItemId: 'm-dosa',
                name: 'Masala Dosa',
                quantity: 1,
                basePrice: 149,
              },
            ],
          } as never,
          { actorRole: 'restaurant_owner' },
        ),
    );
    const delivery = await prisma.delivery.findFirstOrThrow({
      where: { orderId: res.order.id, businessId },
    });
    expect(delivery).toMatchObject({
      status: 'pending',
      zoneId: null,
      bandId: null,
    });
    expect(Number(delivery.deliveryFee)).toBe(0);
  });

  it('7. voiding the last line cancels the order and frees its table', async () => {
    const d = await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'dine_in',
        tableId: t[0],
        idempotencyKey: `golden-t-${run}-d`,
        items: [
          {
            menuItemId: 'm-dosa',
            name: 'Masala Dosa',
            quantity: 1,
            basePrice: 149,
          },
        ],
      } as never,
      { actorRole: 'restaurant_owner' },
    );
    expect(await table(t[0])).toMatchObject({ status: 'occupied' });
    const [line] = d.order.items as Array<{ id: string }>;
    const res = await counting(
      'POST orders/:id/items/:itemId/cancel last line (frees T1)',
      () =>
        s.orders.cancelItem(
          businessId,
          d.order.id,
          ownerId,
          line.id,
          { reason: 'wrong_item' },
          { role: 'restaurant_owner', name: 'Owner' },
        ),
    );
    expect(res.order).toMatchObject({ status: 'cancelled' });
    expect(await table(t[0])).toEqual({
      status: 'available',
      currentSession: null,
    });
  });

  it('8. closing frees the table; a recall seats it again', async () => {
    const e = await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      dineIn(t[1], 'e'),
      { actorRole: 'restaurant_owner' },
    );
    await counting('PATCH orders/:id/status completed unpaid (frees T2)', () =>
      s.orders.updateOrderStatus(
        businessId,
        e.order.id,
        ownerId,
        { status: 'completed', closeUnpaid: true } as never,
        { role: 'restaurant_owner', name: 'Owner' },
      ),
    );
    expect(await table(t[1])).toEqual({
      status: 'available',
      currentSession: null,
    });
    const recalled = await counting(
      'POST orders/:id/recall (re-seats T2)',
      () =>
        s.orders.recallOrder(
          businessId,
          e.order.id,
          ownerId,
          { source: 'orders', reason: 'Guest came back' },
          { role: 'restaurant_owner', name: 'Owner' },
        ),
    );
    expect(recalled.order).toMatchObject({ status: 'ready' });
    expect(recalled.order?.timestamps).toMatchObject({
      recallTable: 'reseated',
    });
    expect(await table(t[1])).toMatchObject({ status: 'occupied' });
    expect(await session(t[1])).toMatchObject({ orderId: e.order.id });
    const trail = recalled.order?.auditTrail as Array<{
      action: string;
      details: Record<string, unknown>;
    }>;
    expect(trail.at(-1)).toMatchObject({
      action: 'order.recalled',
      details: { table: 'started' },
    });
  });

  it('9. a dine-in KOT without table PINs carries no PIN', async () => {
    const res = await counting('POST orders/:id/kot (dine-in, no PIN)', () =>
      s.orders.printKot(businessId, orderA, ownerId),
    );
    expect(res.kot).not.toHaveProperty('tableQrPin');
    expect(Object.keys(res.kot)).toEqual([
      'orderNumber',
      'dailyNumber',
      'tableNumber',
      'staffName',
      'orderType',
      'orderSource',
      'channel',
      'externalOrderId',
      'items',
      'createdAt',
      'printedAt',
      'isReprint',
      // CQ-2: the ticket's KOT round.
      'round',
    ]);
  });

  it('10. accepting a QR order seats its free table, marked QR-seated', async () => {
    const placed = await s.qr.placeCustomerOrder(`golden-t-${run}`, {
      tableNumber: 'T4',
      tableToken: `qr${run}t3`,
      customerName: 'Ravi',
      customerPhone: '+919876500022',
      items: [{ menuItemId: 'm-idli', quantity: 1, price: 1 }],
      idempotencyKey: `golden-t-${run}-qr`,
    } as never);
    expect(placed.order).toMatchObject({ status: 'pending_approval' });
    expect(await table(t[3])).toMatchObject({ status: 'available' });
    await counting('POST orders/:id/accept QR (seats T4)', () =>
      s.orders.acceptQrOrder(businessId, placed.order.id, ownerId, {
        userId: ownerId,
        role: 'restaurant_owner',
      }),
    );
    expect(await table(t[3])).toMatchObject({ status: 'occupied' });
    expect(await session(t[3])).toMatchObject({
      orderId: placed.order.id,
      source: 'order',
      qrSeated: true,
    });
    const starts = await audits('START_SESSION');
    expect(starts.at(-1)).toMatchObject({
      resourceId: t[3],
      details: {
        orderId: placed.order.id,
        outcome: 'started',
        trigger: 'order_accepted',
      },
    });
  });

  /** Run `fn` with one more pack hook after the real ones (order 150). */
  async function withExtraHook<T>(
    hook: Omit<OrderLifecycleHook, 'name' | 'order'>,
    fn: () => Promise<T>,
  ): Promise<T> {
    const orders = s.orders as unknown as { lifecycle: OrderLifecycleHooks };
    const real = orders.lifecycle;
    orders.lifecycle = OrderLifecycleHooks.of([
      ...real.list(),
      { name: 'refuses', order: 150, ...hook },
    ]);
    try {
      return await fn();
    } finally {
      orders.lifecycle = real;
    }
  }
  const tableEvents = () =>
    s.events.filter(([n]) => n === 'table.updated').length;

  it('11. a hook that throws inside the order transaction rolls the order and its table back', async () => {
    expect(await table(t[0])).toMatchObject({ status: 'available' });
    const startsBefore = (await audits('START_SESSION')).length;
    const eventsBefore = tableEvents();
    let seatedInTx = false;
    await expect(
      withExtraHook(
        {
          async afterCreateInTx(tx, ctx) {
            // The table hook (order 100) ran first, in this transaction.
            const row = await tx.table.findFirst({
              where: { id: t[0], businessId: ctx.businessId },
              select: { status: true },
            });
            seatedInTx = row?.status === 'occupied';
            throw new Error('pack refused');
          },
        },
        () =>
          s.orders.createOrder(
            businessId,
            ownerId,
            'Owner',
            dineIn(t[0], 'rb'),
            {
              actorRole: 'restaurant_owner',
            },
          ),
      ),
    ).rejects.toThrow('pack refused');
    expect(seatedInTx).toBe(true);
    expect(
      await prisma.order.count({
        where: { businessId, idempotencyKey: `golden-t-${run}-rb` },
      }),
    ).toBe(0);
    expect(await table(t[0])).toEqual({
      status: 'available',
      currentSession: null,
    });
    expect(await audits('START_SESSION')).toHaveLength(startsBefore);
    // The floor event waited for a commit that never came.
    expect(tableEvents()).toBe(eventsBefore);
  });

  it('12. a transfer whose hook throws leaves the order and both tables as they were', async () => {
    const before = await prisma.order.findFirstOrThrow({
      where: { id: orderA },
      select: { tableId: true, auditTrail: true },
    });
    expect(before.tableId).toBe(t[2]);
    const t3 = await table(t[2]);
    await expect(
      withExtraHook(
        {
          onTransfer() {
            return Promise.reject(new Error('pack refused the move'));
          },
        },
        () =>
          s.orders.transferOrder(businessId, orderA, ownerId, {
            targetTableId: t[0],
          }),
      ),
    ).rejects.toThrow('pack refused the move');
    expect(
      await prisma.order.findFirstOrThrow({
        where: { id: orderA },
        select: { tableId: true, auditTrail: true },
      }),
    ).toEqual(before);
    expect(await table(t[2])).toEqual(t3);
    expect(await table(t[0])).toEqual({
      status: 'available',
      currentSession: null,
    });
  });

  it('13. another tenant’s table is refused, with the table pack and without any pack (ORD-11)', async () => {
    const orders = s.orders as unknown as { lifecycle: OrderLifecycleHooks };
    const real = orders.lifecycle;
    const attempt = (key: string) =>
      s.orders.createOrder(
        businessId,
        ownerId,
        'Owner',
        dineIn(foreignTableId, key),
        { actorRole: 'restaurant_owner' },
      );
    await expect(attempt('x-pack')).rejects.toThrow('Table not found');
    await expect(
      s.orders.transferOrder(businessId, orderA, ownerId, {
        targetTableId: foreignTableId,
      }),
    ).rejects.toThrow(`Table with ID ${foreignTableId} not found`);
    // The core alone (no pack registered) fails closed too.
    orders.lifecycle = OrderLifecycleHooks.of([]);
    try {
      await expect(attempt('x-none')).rejects.toThrow('Table not found');
      await expect(
        s.orders.transferOrder(businessId, orderA, ownerId, {
          targetTableId: t[0],
        }),
      ).rejects.toThrow(`Table with ID ${t[0]} not found`);
      const row = await prisma.order.findFirstOrThrow({
        where: { id: orderA },
      });
      const line = (row.items as Array<{ id: string }>)[0];
      await expect(
        s.orders.splitOrder(businessId, orderA, ownerId, 'Owner', {
          itemIds: [line.id],
          targetTableId: t[0],
        }),
      ).rejects.toThrow(`Table with ID ${t[0]} not found`);
    } finally {
      orders.lifecycle = real;
    }
    expect(
      await prisma.order.count({
        where: {
          idempotencyKey: {
            in: [`golden-t-${run}-x-pack`, `golden-t-${run}-x-none`],
          },
        },
      }),
    ).toBe(0);
    expect(await table(t[0])).toEqual({
      status: 'available',
      currentSession: null,
    });
    expect(
      await prisma.table.findFirstOrThrow({
        where: { id: foreignTableId, businessId: otherBusinessId },
        select: { status: true, currentSession: true },
      }),
    ).toEqual({ status: 'available', currentSession: null });
  });

  it('issues exactly the statements it did before ORD-2', () => {
    for (const [name, n] of Object.entries(counted)) {
      if (n !== EXPECTED_COUNTS[name]) {
        throw new Error(`${name}: ${n} queries, expected ${EXPECTED_COUNTS[name]}
${sql[name]}`);
      }
    }
    expect(counted).toEqual(EXPECTED_COUNTS);
  });
});
