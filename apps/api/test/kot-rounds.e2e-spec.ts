// CQ-2 e2e: a dine-in order sent to T5, then a second round. Against a REAL
// database (pos_test) through the real Order service: the round's KOT
// carries only its two new lines, is not a reprint and says round 2; a
// reprint carries all four; the KDS lines carry their round.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/kot-rounds.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';
import { seedCatalogFromBlob } from './helpers/seed-catalog';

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
    { id: 'm-dosa', categoryId: 'c-food', name: 'Masala Dosa', price: 149 },
    { id: 'm-idli', categoryId: 'c-food', name: 'Idli', price: 60 },
    { id: 'm-vada', categoryId: 'c-food', name: 'Medu Vada', price: 70 },
    { id: 'm-coffee', categoryId: 'c-food', name: 'Filter Coffee', price: 40 },
  ].map((i) => ({ ...i, isAvailable: true })),
  modifierGroups: [],
  groups: [],
};

type Line = { id: string; name: string; kotRound?: number };

d('CQ-2 KOT rounds on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const tableId = randomUUID();
  let orderId = '';

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `cq2-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `CQ-2 Rounds ${run}`,
        slug: `cq2-rounds-${run}`,
        type: 'restaurant',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'menu', 'kds', 'tables'],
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
    await prisma.table.create({
      data: {
        id: tableId,
        businessId,
        tableNumber: 'T5',
        displayName: 'Table 5',
        capacity: 4,
        position: { x: 0, y: 0 },
        settings: {},
        qrToken: `qr${run}t5`,
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId])).toEqual({});
    await prisma.$disconnect();
  });

  const names = (res: { kot: { items: unknown[] } }) =>
    (res.kot.items as Line[]).map((i) => i.name);
  const stored = async () =>
    prisma.order.findFirstOrThrow({
      where: { id: orderId, businessId },
      select: { items: true, auditTrail: true },
    });

  it('1. send T5: the first KOT carries both lines as round 1', async () => {
    const created = await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'dine_in',
        tableId,
        idempotencyKey: `cq2-${run}-a`,
        items: [
          {
            menuItemId: 'm-dosa',
            name: 'Masala Dosa',
            quantity: 1,
            basePrice: 149,
          },
          { menuItemId: 'm-idli', name: 'Idli', quantity: 2, basePrice: 60 },
        ],
      } as never,
      { actorRole: 'restaurant_owner' },
    );
    orderId = created.order.id;
    const res = await s.orders.printKot(businessId, orderId, ownerId);
    expect(res.message).toBe('KOT print logged');
    expect(res.kot).toMatchObject({ isReprint: false, round: 1 });
    expect(names(res)).toEqual(['Masala Dosa', 'Idli']);
  });

  it('2. a second round prints only its 2 new lines, as round 2, not a reprint', async () => {
    await s.orders.addItemsToOrder(businessId, orderId, ownerId, {
      items: [
        { menuItemId: 'm-vada', name: 'Medu Vada', quantity: 1, basePrice: 70 },
        {
          menuItemId: 'm-coffee',
          name: 'Filter Coffee',
          quantity: 2,
          basePrice: 40,
        },
      ],
    });
    const res = await s.orders.printKot(businessId, orderId, ownerId);
    expect(res.message).toBe('KOT print logged');
    expect(res.kot).toMatchObject({ isReprint: false, round: 2 });
    expect(res.kot.reprintedAt).toBeUndefined();
    expect(names(res)).toEqual(['Medu Vada', 'Filter Coffee']);

    const row = await stored();
    expect(
      (row.items as unknown as Line[]).map((l) => [l.name, l.kotRound]),
    ).toEqual([
      ['Masala Dosa', 1],
      ['Idli', 1],
      ['Medu Vada', 2],
      ['Filter Coffee', 2],
    ]);
    const kots = (row.auditTrail as Array<{ action: string }>)
      .map((e) => e.action)
      .filter((a) => a.startsWith('order.kot_'));
    expect(kots).toEqual(['order.kot_printed', 'order.kot_printed']);
  });

  it('3. a reprint carries all 4 lines, marked as a reprint of round 2', async () => {
    const res = await s.orders.reprintKot(businessId, orderId, ownerId);
    expect(res.message).toBe('KOT reprint logged');
    expect(res.kot).toMatchObject({ isReprint: true, round: 2 });
    expect(names(res)).toEqual([
      'Masala Dosa',
      'Idli',
      'Medu Vada',
      'Filter Coffee',
    ]);
  });
});
