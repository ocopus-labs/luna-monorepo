// ORD-3 golden net: the instant sale (a counter order created, paid,
// invoiced and completed in one transaction) against a REAL database
// (pos_test), through the real Menu, Order, Payment, Tax, CashDrawer and
// inventory services (helpers/golden-services.ts).
//
// 1. Online instant sale, cash + UPI: priced from the menu (GST 5 % split
//    per line), one invoice number in the FY series, completed, the cash in
//    the open drawer, stock taken, no KOT.
// 2. Idempotent replay: same order, no second payment or number.
// 3. A total that misses the server's bill: refused, nothing written.
// 4. Atomic: a failure in the tenders leaves no order, payment or number.
// 5. Offline replay of an `order.create` carrying its payments: applied in
//    one transaction, invoiced at sync, supplied at capture (`supplied_at`),
//    the client payment ids kept, one sync_commands row with the takings.
// 6. Query count of the settle path (reported; `POST orders` without settle
//    keeps its ≤ 12 budget in golden-restaurant).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/golden-counter.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { runBackfill } from 'src/modules/catalog';
import { createOfflineContext } from 'src/lib/sync/offline-context';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { countQueries, describeStatements } from './helpers/query-count';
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

const COUNTER_MENU = {
  categories: [
    { id: 'c-hot', name: 'Hot drinks', requiresKitchen: true, isActive: true },
    { id: 'c-cold', name: 'Bottled', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-coffee',
      categoryId: 'c-hot',
      name: 'Filter Coffee',
      price: 105,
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

d('ORD-3 golden counter (instant sale) on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const slug = `golden-c-${run}`;
  const drawerId = randomUUID();
  const beansId = randomUUID();
  const deviceId = randomUUID();
  const counted: Record<string, number> = {};
  let quota: Awaited<ReturnType<typeof orderQuotaHintOf>> = null;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `golden-c-${run}@example.test`,
        name: 'Owner',
      },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `Golden Counter ${run}`,
        slug,
        type: 'cafe',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'menu', 'inventory'],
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
          inventory: { deductFromSales: true },
        },
      },
    });
    await prisma.businessUser.create({
      data: { businessId, userId: ownerId, role: 'restaurant_owner' },
    });
    // Menu revision 1, its price book and the catalog rows.
    const menu = await prisma.menuItem.create({
      data: { businessId, categories: COUNTER_MENU, revision: 1 },
    });
    await recordMenuRevision(prisma, businessId, menu.revision, COUNTER_MENU);
    await runBackfill(prisma, { apply: true, only: [businessId] });
    await prisma.inventoryItem.create({
      data: {
        id: beansId,
        businessId,
        name: 'Coffee beans',
        sku: `BEANS-${run}`,
        category: 'beverages',
        currentStock: 1000,
        minimumStock: 0,
        unit: 'g',
        costPerUnit: 1,
        totalValue: 1000,
        baseUnit: 'g',
        displayUnit: 'g',
        stockBase: 1000,
        avgCostBase: 1,
      },
    });
    const recipe = await prisma.recipe.create({
      data: { businessId, ownerType: 'catalog_item', menuItemId: 'm-coffee' },
    });
    await prisma.recipeLine.create({
      data: {
        businessId,
        recipeId: recipe.id,
        inventoryItemId: beansId,
        qty: 18,
        unit: 'g',
        qtyBase: 18,
      },
    });
    await prisma.device.create({
      data: {
        id: deviceId,
        businessId,
        kind: 'shared',
        name: 'Till A',
        platform: 'android',
        publicKey: 'test-key',
        keyAlgorithm: 'p256',
        mode: 'counter',
        registeredBy: ownerId,
      },
    });
    await prisma.cashDrawerSession.create({
      data: {
        id: drawerId,
        businessId,
        openedById: ownerId,
        status: 'open',
        openingAmount: 1000,
        // Opened before any capture this spec replays.
        openedAt: new Date(Date.now() - 3600_000),
      },
    });
    const now = new Date();
    quota = orderQuotaHintOf(
      await resolveEntitlement(prisma, businessId, now),
      now,
    );
  });

  afterAll(async () => {
    if (!prisma) return;
    process.stdout.write(`ORD-3 query counts: ${JSON.stringify(counted)}\n`);
    await purgeBusinesses(prisma, [businessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId])).toEqual({});
    await prisma.$disconnect();
  });

  const ITEMS = [
    {
      menuItemId: 'm-coffee',
      name: 'Filter Coffee',
      quantity: 2,
      basePrice: 105,
    },
    { menuItemId: 'm-water', name: 'Water', quantity: 1, basePrice: 20 },
  ];
  // 2 × 105 + 20 = 230; GST 5 % per line, split per head: 10.50 + 1.00.
  const TOTAL = 241.5;

  const sell = (
    key: string,
    payments: Array<Record<string, unknown>>,
    extra: Record<string, unknown> = {},
  ) =>
    s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: key,
        items: ITEMS,
        settle: { payments },
        ...extra,
      } as never,
      { actorRole: 'restaurant_owner', quota },
    ) as Promise<any>;

  const beans = async () =>
    Number(
      (
        await prisma.inventoryItem.findUniqueOrThrow({
          where: { id: beansId },
          select: { stockBase: true },
        })
      ).stockBase,
    );
  const counter = async () =>
    (
      await prisma.invoiceCounter.findMany({
        where: { businessId },
        select: { financialYear: true, lastNumber: true },
      })
    ).map((c) => `${c.financialYear}:${c.lastNumber}`);

  let firstOrderId = '';

  it('1. cash + UPI: invoiced once in the FY series, completed, cash in the drawer, stock taken, no KOT', async () => {
    const before = await beans();
    const res = await sell(`golden-c-${run}-1`, [
      { method: 'cash', amount: 100, cashReceived: 200 },
      { method: 'upi', amount: 141.5 },
    ]);
    firstOrderId = res.order.id;
    const row = await prisma.order.findFirstOrThrow({
      where: { id: firstOrderId, businessId },
    });
    expect(row).toMatchObject({
      orderType: 'counter',
      status: 'completed',
      paymentStatus: 'paid',
    });
    expect(Number(row.balanceDue)).toBe(0);
    expect((row.pricing as any).total).toBe(TOTAL);
    expect((row.pricing as any).taxBreakdown.componentTotals).toEqual({
      CGST: 5.75,
      SGST: 5.75,
    });
    expect(row.invoiceNumber).toMatch(/^INV\d{4}\/000001$/);
    expect(row.invoicedAt).toBeInstanceOf(Date);
    expect(row.suppliedAt).toBeNull();
    expect(row.actualCompletionTime).toBeInstanceOf(Date);
    const items = row.items as Array<Record<string, unknown>>;
    expect(
      items.map((i) => [i.status, i.readyToServe, i.kotPrintedAt]),
    ).toEqual([
      ['served', true, undefined],
      ['served', true, undefined],
    ]);
    expect(res.sale.change).toBe(100);
    expect(res.sale.drawerRecorded).toBe(true);

    const pays = await prisma.payment.findMany({
      where: { orderId: firstOrderId, businessId },
      orderBy: { amount: 'asc' },
    });
    expect(pays.map((p) => [p.method, Number(p.amount), p.status])).toEqual([
      ['cash', 100, 'completed'],
      ['upi', 141.5, 'completed'],
    ]);
    const drawer = await prisma.cashDrawerSession.findUniqueOrThrow({
      where: { id: drawerId },
    });
    expect(drawer.cashIn).toEqual([
      expect.objectContaining({ paymentId: pays[0].id, amount: 100 }),
    ]);
    // 2 coffees × 18 g of beans, consumed with the sale.
    expect(before - (await beans())).toBe(36);
    const audit = await prisma.auditLog.findMany({
      where: {
        businessId,
        resourceId: { in: [firstOrderId, ...pays.map((p) => p.id)] },
      },
      select: { action: true },
    });
    expect(audit.map((a) => a.action).sort()).toEqual(
      [
        'order.completed',
        'order.create',
        'payment.create',
        'payment.create',
      ].sort(),
    );
    expect(await counter()).toEqual([expect.stringMatching(/:1$/)]);
  });

  it('2. idempotent replay: the same order, no second payment, number or drawer entry', async () => {
    const res = await sell(`golden-c-${run}-1`, [
      { method: 'cash', amount: 100, cashReceived: 200 },
      { method: 'upi', amount: 141.5 },
    ]);
    expect(res.idempotentReplay).toBe(true);
    expect(res.order.id).toBe(firstOrderId);
    expect(
      await prisma.payment.count({
        where: { orderId: firstOrderId, businessId },
      }),
    ).toBe(2);
    const drawer = await prisma.cashDrawerSession.findUniqueOrThrow({
      where: { id: drawerId },
    });
    expect(drawer.cashIn).toHaveLength(1);
    expect(await counter()).toEqual([expect.stringMatching(/:1$/)]);
  });

  it('3. payments short of the bill: 409 with the server total, nothing written', async () => {
    const key = `golden-c-${run}-3`;
    await expect(
      sell(key, [{ method: 'cash', amount: 230 }]),
    ).rejects.toMatchObject({
      response: {
        code: 'INSTANT_SALE_TOTAL_MISMATCH',
        details: { expected: TOTAL, tendered: 230 },
      },
    });
    expect(
      await prisma.order.count({ where: { businessId, idempotencyKey: key } }),
    ).toBe(0);
  });

  it('4. atomic: a failure in the tenders leaves no order, payment, number or stock move', async () => {
    const key = `golden-c-${run}-4`;
    const stockBefore = await beans();
    const spy = jest
      .spyOn(s.drawers, 'recordTransaction')
      .mockRejectedValueOnce(new Error('drawer down'));
    await expect(
      sell(key, [
        { method: 'upi', amount: 141.5 },
        { method: 'cash', amount: 100 },
      ]),
    ).rejects.toThrow('drawer down');
    spy.mockRestore();
    expect(
      await prisma.order.count({ where: { businessId, idempotencyKey: key } }),
    ).toBe(0);
    expect(await prisma.payment.count({ where: { businessId } })).toBe(2);
    expect(await counter()).toEqual([expect.stringMatching(/:1$/)]);
    expect(await beans()).toBe(stockBefore);
  });

  it('5. offline replay: create + payments applied atomically, invoiced at sync, supplied at capture', async () => {
    // Taken offline moments ago, while the drawer opened in beforeAll was open.
    const capturedAt = new Date(Date.now() - 500);
    const commandId = randomUUID();
    const orderId = randomUUID();
    const paymentIds = [randomUUID(), randomUUID()];
    const replay = () => {
      const offline = createOfflineContext({
        businessId,
        commandId,
        kind: 'order.create',
        deviceId,
        seq: 1,
        hash: 'b'.repeat(64),
        prevHash: '',
        capturedAt,
        grantId: randomUUID(),
        online: false,
        actor: { userId: ownerId, name: 'Owner', role: 'restaurant_owner' },
        grant: {
          claims: { limits: { cashPerPeriod: 100_000, upiPerTxn: 100_000 } },
          issuedAt: new Date(Date.now() - 3600_000),
          expiresAt: new Date(Date.now() + 3600_000),
        },
        menuRevision: 1,
        fields: {
          orderId,
          lineIds: [randomUUID(), randomUUID()],
          capturedUnitPrices: [105, 20],
          paymentIds,
        },
      } as never);
      return {
        offline,
        run: () =>
          s.orders.createOrder(
            businessId,
            ownerId,
            'Owner',
            {
              orderType: 'counter',
              idempotencyKey: commandId,
              items: ITEMS,
              settle: {
                payments: [
                  { method: 'cash', amount: 200 },
                  {
                    method: 'card',
                    amount: 41.5,
                    cardLast4: '4242',
                    approvalCode: 'AB12CD',
                  },
                ],
              },
            } as never,
            { actorRole: 'restaurant_owner' },
            { offline },
          ),
      };
    };
    const first = replay();
    const before = Date.now();
    await first.run();
    const row = await prisma.order.findFirstOrThrow({
      where: { id: orderId, businessId },
    });
    expect(row).toMatchObject({ status: 'completed', paymentStatus: 'paid' });
    expect(row.invoiceNumber).toMatch(/^INV\d{4}\/000002$/);
    expect(row.invoicedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row.suppliedAt!.toISOString()).toBe(capturedAt.toISOString());
    const pays = await prisma.payment.findMany({
      where: { orderId, businessId },
      orderBy: { amount: 'desc' },
    });
    expect(pays.map((p) => [p.id, p.method, p.verification])).toEqual([
      [paymentIds[0], 'cash', null],
      [paymentIds[1], 'card', 'manual'],
    ]);
    expect(
      pays.every(
        (p) => p.clientCapturedAt?.toISOString() === capturedAt.toISOString(),
      ),
    ).toBe(true);
    const sync = await prisma.syncCommand.findUniqueOrThrow({
      where: { businessId_commandId: { businessId, commandId } },
      select: {
        outcome: true,
        orderId: true,
        capBucket: true,
        capAmount: true,
      },
    });
    expect([...first.offline.flags]).toEqual([]);
    expect(sync).toMatchObject({
      outcome: 'applied',
      orderId,
      capBucket: 'cash',
    });
    expect(Number(sync.capAmount)).toBe(TOTAL);
    expect(first.offline.result?.refs.invoiceNumber).toBe(row.invoiceNumber);
    // Cash to the session open at capture.
    const drawer = await prisma.cashDrawerSession.findUniqueOrThrow({
      where: { id: drawerId },
    });
    expect(drawer.cashIn).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ paymentId: paymentIds[0], amount: 200 }),
      ]),
    );

    // The same command again: the order replays, nothing doubles.
    const again = await replay().run();
    expect((again as { idempotentReplay?: boolean }).idempotentReplay).toBe(
      true,
    );
    expect(await prisma.payment.count({ where: { orderId, businessId } })).toBe(
      2,
    );
  });

  it('6. query count of the settle path (one cash tender)', async () => {
    const measure = async (name: string, key: string) => {
      const { count, statements } = await countQueries(() =>
        sell(key, [{ method: 'cash', amount: TOTAL }]),
      );
      counted[name] = count;
      return { count, statements };
    };
    // With stock consumption (a recipe line): the create's own stock work.
    await sell(`golden-c-${run}-6a`, [{ method: 'card', amount: TOTAL }]);
    await measure(
      'POST orders (instant sale, cash, with stock)',
      `golden-c-${run}-6b`,
    );
    // Shaped like the POST orders budget's business: no inventory.
    await prisma.business.update({
      where: { id: businessId },
      data: { enabledFeatures: ['pos', 'orders', 'menu'] },
    });
    const { count, statements } = await measure(
      'POST orders (instant sale, cash, no stock)',
      `golden-c-${run}-6c`,
    );
    // POST orders without settle is 12; the sale adds the drawer check and
    // one tender's payment body (lock, read, payment, invoice number, supply
    // time, order update, rollup, audit, drawer) and the close.
    const budget = 30;
    if (count > budget) {
      throw new Error(
        `instant sale: ${count} queries > ${budget}
${describeStatements(statements)}`,
      );
    }
  });
});
