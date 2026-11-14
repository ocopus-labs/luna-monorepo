// CQ-8 on a REAL database (pos_test), through the real Order service: 4 naan
// go to the kitchen, the waiter cancels 1, the bill shows 3, the KOT reprint
// and the kitchen's lines carry 3 and the cancelled 1, the order's trail
// records the quantity, and the same cancel sent again changes nothing.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/partial-void.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { priceOrder } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import {
  hashApprovalToken,
  voidApprovalColumns,
} from 'src/modules/manager-approval/manager-approval.tokens';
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
    { id: 'c-bread', name: 'Breads', requiresKitchen: true, isActive: true },
  ],
  items: [
    {
      id: 'm-naan',
      categoryId: 'c-bread',
      name: 'Butter Naan',
      price: 45,
      isAvailable: true,
    },
    {
      id: 'm-dal',
      categoryId: 'c-bread',
      name: 'Dal Makhani',
      price: 220,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

type Line = {
  id: string;
  name: string;
  quantity: number;
  totalPrice: number;
  status: string;
  kotPrintedAt?: string;
  kotRound?: number;
  splitFrom?: string;
  taxRate?: number;
};

d('CQ-8 cancel 1 of 4 naan after the KOT on pos_test', () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const actor = { role: 'restaurant_owner', name: 'Owner' };
  const part = randomUUID();
  let orderId = '';
  let naanId = '';

  const lines = async () =>
    ((
      await prisma.order.findFirstOrThrow({
        where: { id: orderId, businessId },
        select: { items: true },
      })
    ).items ?? []) as unknown as Line[];

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `cq8-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `CQ-8 ${run}`,
        slug: `cq8-${run}`,
        type: 'restaurant',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
        contact: {},
        businessInfo: {},
        enabledFeatures: ['pos', 'orders', 'menu', 'kds'],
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
  });

  afterAll(async () => {
    await purgeBusinesses(prisma, [businessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId])).toEqual({});
    await prisma.$disconnect();
  });

  it('1. 4 naan and a dal go to the kitchen on one KOT', async () => {
    const created = await s.orders.createOrder(
      businessId,
      ownerId,
      'Owner',
      {
        orderType: 'takeaway',
        items: [
          {
            menuItemId: 'm-naan',
            name: 'Butter Naan',
            quantity: 4,
            basePrice: 45,
          },
          {
            menuItemId: 'm-dal',
            name: 'Dal Makhani',
            quantity: 1,
            basePrice: 220,
          },
        ],
      } as never,
      { actorRole: 'restaurant_owner' },
    );
    orderId = created.order.id;
    await s.orders.printKot(businessId, orderId, ownerId);
    const [naan] = await lines();
    naanId = naan.id;
    expect(naan).toMatchObject({ quantity: 4, totalPrice: 180, kotRound: 1 });
    expect(naan.kotPrintedAt).toEqual(expect.any(String));
  });

  it('2. cancel 1: the bill is 3 naan + dal, GST on the rest, the trail says 1', async () => {
    const res = await s.orders.cancelItem(
      businessId,
      orderId,
      ownerId,
      naanId,
      { reason: 'customer_changed_mind', quantity: 1, cancelledLineId: part },
      actor,
    );
    expect(res.message).toBe('Item cancelled');
    const items = await lines();
    expect(
      items.map((l) => [l.name, l.quantity, l.totalPrice, l.status]),
    ).toEqual([
      ['Butter Naan', 3, 135, expect.not.stringMatching(/^cancelled$/)],
      ['Butter Naan', 1, 45, 'cancelled'],
      ['Dal Makhani', 1, 220, expect.not.stringMatching(/^cancelled$/)],
    ]);
    expect(items[0].id).toBe(naanId);
    expect(items[1]).toMatchObject({
      id: part,
      splitFrom: naanId,
      kotRound: 1,
      kotPrintedAt: items[0].kotPrintedAt,
    });

    const row = await prisma.order.findFirstOrThrow({
      where: { id: orderId, businessId },
      select: { pricing: true, balanceDue: true, auditTrail: true },
    });
    const pricing = row.pricing as {
      subtotal: number;
      taxAmount: number;
      total: number;
      taxContext: unknown;
      taxBreakdown: unknown;
    };
    // The same engine on a fresh bill of 3 naan + dal, under the order's own tax context.
    const want = priceOrder({
      lines: [items[0], items[2]].map((l) => ({
        id: l.id,
        name: l.name,
        amount: l.totalPrice,
        taxRate: l.taxRate,
      })),
      tax: pricing.taxContext as never,
    });
    expect(pricing.subtotal).toBe(355);
    expect(pricing.taxAmount).toBe(want.taxAmount);
    expect(pricing.total).toBe(want.total);
    expect(pricing.taxBreakdown).toEqual(want.taxBreakdown);
    expect(Number(row.balanceDue)).toBe(want.total);
    const trail = row.auditTrail as Array<{ action: string; details: object }>;
    expect(trail.at(-1)).toMatchObject({
      action: 'order.item_cancelled',
      details: {
        itemId: naanId,
        quantity: 1,
        cancelledItemId: part,
        keptQuantity: 3,
      },
    });
  });

  it('3. the same cancel again changes nothing', async () => {
    const before = await prisma.order.findFirstOrThrow({
      where: { id: orderId, businessId },
      select: { items: true, pricing: true, auditTrail: true },
    });
    await s.orders.cancelItem(
      businessId,
      orderId,
      ownerId,
      naanId,
      { reason: 'customer_changed_mind', quantity: 1, cancelledLineId: part },
      actor,
    );
    const after = await prisma.order.findFirstOrThrow({
      where: { id: orderId, businessId },
      select: { items: true, pricing: true, auditTrail: true },
    });
    expect(after).toEqual(before);
  });

  it('4. the KOT reprint carries the 3 naan still to make (a cancelled line is never on a ticket)', async () => {
    const { kot } = await s.orders.reprintKot(businessId, orderId, ownerId);
    const items = kot.items as Array<{
      id: string;
      name: string;
      quantity: number;
    }>;
    expect(items.map((i) => [i.id, i.name, i.quantity])).toEqual([
      [naanId, 'Butter Naan', 3],
      [expect.any(String), 'Dal Makhani', 1],
    ]);
  });

  it('5. the kitchen reads 3 naan to make and the 1 cancelled beside it', async () => {
    const kitchen = (await lines())
      .filter((l) => l.kotPrintedAt)
      .map((l) => [l.name, l.quantity, l.status === 'cancelled']);
    expect(kitchen).toEqual([
      ['Butter Naan', 3, false],
      ['Butter Naan', 1, true],
      ['Dal Makhani', 1, false],
    ]);
  });

  it('6. a STAFF partial cancel needs a token for that line and that many (approved_quantity)', async () => {
    const staff = { role: 'staff', name: 'Sam', userId: ownerId };
    const token = (q: number) => {
      const raw = `cq8-${run}-${q}-${randomUUID()}`;
      return prisma.managerApproval
        .create({
          data: {
            businessId,
            approverMemberId: 'bu-x',
            approverUserId: ownerId,
            requestedByUserId: ownerId,
            action: 'void_after_kot',
            ...voidApprovalColumns(q),
            orderId,
            itemId: naanId,
            tokenHash: hashApprovalToken(raw),
            expiresAt: new Date(Date.now() + 120_000),
          },
        })
        .then(() => raw);
    };
    const cancel = (managerApprovalToken: string) =>
      s.orders.cancelItem(
        businessId,
        orderId,
        ownerId,
        naanId,
        {
          reason: 'wrong_item',
          quantity: 1,
          cancelledLineId: randomUUID(),
          managerApprovalToken,
        },
        staff,
      );
    const wrong = await token(2);
    await expect(cancel(wrong)).rejects.toMatchObject({
      response: { code: 'MANAGER_APPROVAL_EXPIRED' },
    });
    const stored = await prisma.managerApproval.findFirstOrThrow({
      where: { businessId, tokenHash: hashApprovalToken(wrong) },
      select: { approvedQuantity: true, usedAt: true },
    });
    expect(stored).toEqual({ approvedQuantity: 2, usedAt: null });
    await cancel(await token(1));
    expect((await lines())[0]).toMatchObject({ id: naanId, quantity: 2 });
  });
});
