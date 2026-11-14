// CQ-3 (QA R-3, A-7, RE-5): cash needs an open drawer from the very first
// sale, against a REAL database (pos_test), through the real Order, Payment
// and CashDrawer services (helpers/golden-services.ts).
//
// Before CQ-3 a brand-new business (no drawer ever opened) took cash into no
// drawer; its first close counted only the float and said "Balanced" with the
// day's cash missing (₹1,591 in R-3, "Over ₹230" in A-7).
//
// 1. A brand-new business: the first cash sale is refused (409
//    CASH_DRAWER_CLOSED, nothing written), no late cash offered.
// 2. The cashier opens the drawer (counts the float); the SAME sale under the
//    SAME idempotency key goes through and lands in that session.
// 3. The close balances: float + the cash = counted, difference 0.
// 4. An owner who opted out (`cashDrawerRequired: false`) takes cash with no
//    drawer (the PD-20 escape hatch), with no warning.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/cash-drawer-required.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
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
    { id: 'c-cold', name: 'Bottled', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-water',
      categoryId: 'c-cold',
      name: 'Water',
      price: 115,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};
const ITEMS = [
  { menuItemId: 'm-water', name: 'Water', quantity: 2, basePrice: 115 },
];
const TOTAL = 230; // no tax configured

d('CQ-3 cash needs an open drawer from the first sale (pos_test)', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const fresh = randomUUID();
  const optedOut = randomUUID();
  const quotas: Record<string, ReturnType<typeof orderQuotaHintOf>> = {};

  async function business(id: string, settings: Record<string, unknown>) {
    await prisma.business.create({
      data: {
        id,
        name: `CQ3 ${run} ${id.slice(0, 4)}`,
        slug: `cq3-${run}-${id.slice(0, 6)}`,
        type: 'cafe',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'menu'],
        settings: { businessHours: OPEN_ALL_WEEK, ...settings },
      },
    });
    await prisma.businessUser.create({
      data: { businessId: id, userId: ownerId, role: 'restaurant_owner' },
    });
    const menu = await seedCatalogFromBlob(prisma, id, MENU);
    await recordMenuRevision(prisma, id, menu.revision, MENU);
    const now = new Date();
    quotas[id] = orderQuotaHintOf(
      await resolveEntitlement(prisma, id, now),
      now,
    );
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `cq3-${run}@example.test`, name: 'Owner' },
    });
    await business(fresh, {});
    await business(optedOut, { cashDrawerRequired: false });
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [fresh, optedOut]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [fresh, optedOut])).toEqual({});
    await prisma.$disconnect();
  });

  interface SaleResult {
    idempotentReplay?: boolean;
    sale: { drawerRecorded?: boolean; change: number; drawerWarning?: unknown };
  }
  const sellCash = (businessId: string, key: string, actorRole = 'staff') =>
    s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: key,
        items: ITEMS,
        settle: {
          payments: [{ method: 'cash', amount: TOTAL, cashReceived: 500 }],
        },
      } as never,
      { actorRole, quota: quotas[businessId] },
    ) as unknown as Promise<SaleResult>;

  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      const err = e as {
        getStatus: () => number;
        getResponse: () => { code: string; details?: unknown };
      };
      return { status: err.getStatus(), ...err.getResponse() };
    }
    throw new Error('expected a refusal');
  };

  const key = `cq3-${run}-first-sale`;
  let sessionId = '';

  it('1. a brand-new business: the first cash sale is refused, nothing written', async () => {
    expect(
      await prisma.cashDrawerSession.count({ where: { businessId: fresh } }),
    ).toBe(0);
    await expect(s.drawers.drawerStatus(fresh)).resolves.toEqual({
      open: false,
      required: true,
    });
    for (const role of ['staff', 'manager']) {
      expect(await refusal(sellCash(fresh, key, role))).toMatchObject({
        status: 409,
        code: 'CASH_DRAWER_CLOSED',
        // Nowhere to record late cash yet: open the drawer instead.
        details: { canRecordLate: false },
      });
    }
    expect(await prisma.order.count({ where: { businessId: fresh } })).toBe(0);
    expect(await prisma.payment.count({ where: { businessId: fresh } })).toBe(
      0,
    );
  });

  it('2. open the drawer, then the same sale under the same key lands in that session', async () => {
    const opened = await s.drawers.openDrawer(fresh, ownerId, {
      openingAmount: 1000,
    });
    sessionId = opened.session.id;
    await expect(s.drawers.drawerStatus(fresh)).resolves.toEqual({
      open: true,
      required: true,
    });

    const res = await sellCash(fresh, key);
    expect(res.idempotentReplay).toBeFalsy();
    expect(res.sale.drawerRecorded).toBe(true);
    expect(res.sale.change).toBe(270);
    const row = await prisma.order.findFirstOrThrow({
      where: { businessId: fresh },
    });
    expect(row.idempotencyKey).toBe(key);
    const session = await prisma.cashDrawerSession.findUniqueOrThrow({
      where: { id: sessionId },
    });
    expect(session.cashIn).toEqual([
      expect.objectContaining({ orderId: row.id, amount: TOTAL }),
    ]);
  });

  it('3. the close balances: float + the cash sale = counted, difference 0', async () => {
    const closed = await s.drawers.closeDrawer(
      fresh,
      ownerId,
      { actualAmount: 1000 + TOTAL },
      { role: 'restaurant_owner' },
    );
    expect(closed.session).toMatchObject({
      status: 'closed',
      expectedAmount: 1230,
      actualAmount: 1230,
      difference: 0,
    });
  });

  it('4. an owner who opted out takes cash with no drawer, and no warning', async () => {
    await expect(s.drawers.drawerStatus(optedOut)).resolves.toEqual({
      open: false,
      required: false,
    });
    const res = await sellCash(optedOut, `cq3-${run}-opted-out`);
    expect(res.sale.drawerRecorded).toBe(false);
    expect(res.sale.drawerWarning).toBeUndefined();
    expect(
      await prisma.payment.count({ where: { businessId: optedOut } }),
    ).toBe(1);
  });
});
