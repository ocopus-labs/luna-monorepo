/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- service results are read loosely in this golden net */
// CQ-14 golden net: find the bill to return without its invoice number, and
// spend a customer's exchange credit at the next sale, against a REAL
// database (pos_test), through the real Order, Payment and Returns services
// (helpers/golden-services.ts).
//
// 1. Sell to a customer (encrypted phone + blind index), then find the bill
//    by that phone typed another way, by customer id and by an item's
//    barcode (JSONB containment; the GIN index exists). Another business's
//    bill with the same phone and barcode is never found; a window that
//    misses the sale finds nothing.
// 2. Return part of it as exchange credit; the credit is listed for that
//    customer only.
// 3. A sale for another customer, or with no customer, can't spend it
//    (nothing spent); the same customer's next sale spends it (credit +
//    cash), and the list empties.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/returns-find.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY ??= randomBytes(32).toString('hex');

import { PrismaService } from 'src/modules/prisma/prisma.service';
import { recordMenuRevision } from 'src/lib/sync/price-book';
import { orderQuotaHintOf, resolveEntitlement } from 'src/lib/billing';
import { findOrCreateCustomerByPhone } from 'src/lib/crypto/customer-pii';
import { ReturnsService } from 'src/modules/returns/returns.service';
import { ReturnsLookupService } from 'src/modules/returns/returns-lookup.service';
import { seedCatalogFromBlob } from './helpers/seed-catalog';
import { goldenServices, type GoldenServices } from './helpers/golden-services';
import { purgeBusinesses, rowsLeft } from './helpers/golden-cleanup';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const TZ = 'Asia/Kolkata';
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
    { id: 'c-wear', name: 'Wear', requiresKitchen: false, isActive: true },
  ],
  items: [
    {
      id: 'm-shirt',
      categoryId: 'c-wear',
      name: 'Shirt',
      price: 1000,
      isAvailable: true,
    },
    {
      id: 'm-cap',
      categoryId: 'c-wear',
      name: 'Cap',
      price: 500,
      isAvailable: true,
    },
  ],
  modifierGroups: [],
  groups: [],
};

const PHONE = '+91 98765 43210';
const BARCODE = `CQ14${Date.now()}`;

type Line = {
  menuItemId: string;
  name: string;
  quantity: number;
  basePrice: number;
};
const SHIRT: Line = {
  menuItemId: 'm-shirt',
  name: 'Shirt',
  quantity: 1,
  basePrice: 1000,
};
const CAP: Line = {
  menuItemId: 'm-cap',
  name: 'Cap',
  quantity: 1,
  basePrice: 500,
};

/** A cafe with a shirt (tag barcode `BARCODE`) and a cap, a drawer open; its quota hint. */
async function seedBusiness(
  prisma: PrismaService,
  b: { id: string; slug: string; ownerId: string },
) {
  const { id, slug, ownerId } = b;
  await prisma.business.create({
    data: {
      id,
      name: `CQ-14 ${slug}`,
      slug,
      type: 'cafe',
      timezone: TZ,
      currency: 'INR',
      ownerId,
      address: { country: 'IN', state: 'Maharashtra', city: 'Pune' },
      contact: {},
      businessInfo: {},
      enabledFeatures: ['pos', 'orders', 'menu'],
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
    data: { businessId: id, userId: ownerId, role: 'restaurant_owner' },
  });
  const menu = await seedCatalogFromBlob(prisma, id, MENU);
  await recordMenuRevision(prisma, id, menu.revision, MENU);
  // The shirt's tag barcode, in each business's own catalog.
  await prisma.$executeRaw`UPDATE catalog_items SET barcode = ${BARCODE}
      WHERE id = 'm-shirt' AND catalog_id IN (SELECT id FROM catalogs WHERE business_id = ${id})`;
  await prisma.cashDrawerSession.create({
    data: {
      businessId: id,
      openedById: ownerId,
      status: 'open',
      openingAmount: 1000,
      openedAt: new Date(Date.now() - 3600_000),
    },
  });
  const now = new Date();
  return orderQuotaHintOf(await resolveEntitlement(prisma, id, now), now);
}

d("CQ-14 find the bill and spend a customer's credit on pos_test", () => {
  let prisma: PrismaService;
  let s: GoldenServices;
  let returns: ReturnsService;
  let lookup: ReturnsLookupService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherBusinessId = randomUUID();
  const quotas: Record<
    string,
    Awaited<ReturnType<typeof orderQuotaHintOf>>
  > = {};
  const customers: Record<string, string> = {};

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    s = goldenServices(prisma);
    returns = new ReturnsService(prisma, s.payments);
    lookup = new ReturnsLookupService(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `cq14-${run}@example.test`, name: 'Owner' },
    });
    for (const [id, slug] of [
      [businessId, `cq14-${run}`],
      [otherBusinessId, `cq14-other-${run}`],
    ]) {
      quotas[id] = await seedBusiness(prisma, { id, slug, ownerId });
    }
    for (const [biz, key, phone, name] of [
      [businessId, 'asha', PHONE, 'Asha'],
      [otherBusinessId, 'other', PHONE, 'Asha'],
      [businessId, 'ravi', '+91 91234 56789', 'Ravi'],
    ] as const) {
      customers[key] = (
        await findOrCreateCustomerByPhone(prisma, {
          businessId: biz,
          phone,
          name,
          createdBy: ownerId,
        })
      ).id;
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    await purgeBusinesses(prisma, [businessId, otherBusinessId]);
    await prisma.user.deleteMany({ where: { id: ownerId } });
    expect(await rowsLeft(prisma, [businessId, otherBusinessId])).toEqual({});
    await prisma.$disconnect();
  });

  /** An instant counter sale (ORD-3) for a customer: paid, invoiced, completed. */
  const sell = async (
    items: Line[],
    payments: Array<Record<string, unknown>>,
    customerId: string,
    biz = businessId,
  ) => {
    const res = (await s.orders.createOrder(
      biz,
      ownerId,
      'Owner',
      {
        orderType: 'counter',
        idempotencyKey: `cq14-${run}-${randomUUID().slice(0, 8)}`,
        items,
        customerId,
        settle: { payments },
      } as never,
      { actorRole: 'restaurant_owner', quota: quotas[biz] },
    )) as any;
    return prisma.order.findFirstOrThrow({
      where: { id: res.order.id, businessId: biz },
    });
  };
  const lineId = (order: { items: unknown }, menuItemId: string) =>
    (order.items as Array<{ id: string; menuItemId: string }>).find(
      (l) => l.menuItemId === menuItemId,
    ).id;
  const balanceOf = async (creditId: string) =>
    Number(
      (
        await prisma.salesReturn.findFirstOrThrow({
          where: { id: creditId, businessId },
          select: { creditBalance: true },
        })
      ).creditBalance,
    );

  let billA: Awaited<ReturnType<typeof sell>>;
  let credit: string;

  it('1. finds the bill by phone (blind index), customer and barcode, this business only', async () => {
    billA = await sell(
      [{ ...SHIRT, quantity: 2 }],
      [{ method: 'cash', amount: 2100 }],
      customers.asha,
    );
    expect(billA.customerId).toBe(customers.asha);
    const otherBill = await sell(
      [SHIRT],
      [{ method: 'cash', amount: 1050 }],
      customers.other,
      otherBusinessId,
    );
    expect(otherBill.customerId).toBe(customers.other);
    // Stored encrypted with a blind index: no plaintext to match on.
    const stored = await prisma.customer.findFirstOrThrow({
      where: { id: customers.asha, businessId },
    });
    expect(stored.phone).not.toContain('9876543210');
    expect(stored.phoneIndex).toBeTruthy();

    const byPhone = await lookup.findBills(businessId, {
      phone: '098765 43210',
    });
    expect(byPhone.bills.map((b) => b.orderId)).toEqual([billA.id]);
    expect(byPhone.bills[0]).toMatchObject({
      invoiceNumber: billA.invoiceNumber,
      total: 2100,
      itemCount: 2,
      itemNames: ['Shirt'],
      hasCustomer: true,
    });
    expect(
      (await lookup.findBills(businessId, { customerId: customers.asha }))
        .bills,
    ).toHaveLength(1);
    // Another business's customer id finds nothing here.
    expect(
      (await lookup.findBills(businessId, { customerId: customers.other }))
        .bills,
    ).toEqual([]);
    const byBarcode = await lookup.findBills(businessId, { barcode: BARCODE });
    expect(byBarcode.bills.map((b) => b.orderId)).toEqual([billA.id]);
    expect(
      (await lookup.findBills(businessId, { barcode: 'NO-SUCH-CODE' })).bills,
    ).toEqual([]);
    // A window that misses the sale.
    expect(
      (
        await lookup.findBills(businessId, {
          phone: PHONE,
          from: '2025-01-01T00:00:00Z',
          to: '2025-03-01T00:00:00Z',
        })
      ).bills,
    ).toEqual([]);
    const index = await prisma.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'orders_items_path_ops_idx'`;
    expect(index[0]?.indexdef).toMatch(/USING gin \(items jsonb_path_ops\)/);
  });

  it('2. an exchange return: the credit is listed for that customer only', async () => {
    const res = await returns.createReturn(
      businessId,
      ownerId,
      {
        orderId: billA.id,
        lines: [{ orderLineId: lineId(billA, 'm-shirt'), qty: 1 }],
        refundMethod: 'exchange_credit',
        idempotencyKey: `cq14-ret-${randomUUID()}`,
      },
      undefined,
      { role: 'restaurant_owner' },
    );
    credit = res.salesReturn.id;
    expect(
      (await lookup.customerCredits(businessId, { customerId: customers.asha }))
        .credits,
    ).toEqual([
      expect.objectContaining({
        creditId: credit,
        orderId: billA.id,
        creditBalance: 1050,
        usable: true,
      }),
    ]);
    expect(
      (await lookup.customerCredits(businessId, { customerId: customers.ravi }))
        .credits,
    ).toEqual([]);
    expect(
      (
        await lookup.customerCredits(otherBusinessId, {
          customerId: customers.asha,
        })
      ).credits,
    ).toEqual([]);
    // The partly returned bill can still be found for the rest.
    expect(
      (await lookup.findBills(businessId, { phone: PHONE })).bills[0],
    ).toMatchObject({ orderId: billA.id, paymentStatus: 'partially_refunded' });
  });

  it('3. another customer can’t spend it; the same customer’s next sale does', async () => {
    await expect(
      sell(
        [CAP],
        [{ method: 'return_credit', amount: 525, returnCreditId: credit }],
        customers.ravi,
      ),
    ).rejects.toMatchObject({
      response: { code: 'RETURN_CREDIT_OTHER_CUSTOMER' },
    });
    expect(await balanceOf(credit)).toBe(1050);
    // Nor a sale with no customer attached (the credit is the customer's).
    const anonymous = (await s.orders
      .createOrder(
        businessId,
        ownerId,
        'Owner',
        {
          orderType: 'counter',
          idempotencyKey: `cq14-${run}-${randomUUID().slice(0, 8)}`,
          items: [CAP],
          settle: {
            payments: [
              { method: 'return_credit', amount: 525, returnCreditId: credit },
            ],
          },
        } as never,
        { actorRole: 'restaurant_owner', quota: quotas[businessId] },
      )
      .catch((e: unknown) => e)) as { response?: { code?: string } };
    expect(anonymous.response?.code).toBe('RETURN_CREDIT_OTHER_CUSTOMER');
    expect(await balanceOf(credit)).toBe(1050);
    // The till sees whose credit it is.
    expect((await returns.getCredit(businessId, credit)).customerId).toBe(
      customers.asha,
    );

    const sale = await sell(
      [SHIRT, CAP],
      [
        { method: 'return_credit', amount: 1050, returnCreditId: credit },
        { method: 'cash', amount: 525 },
      ],
      customers.asha,
    );
    expect(sale).toMatchObject({
      status: 'completed',
      paymentStatus: 'paid',
      customerId: customers.asha,
    });
    expect(await balanceOf(credit)).toBe(0);
    expect(
      (await lookup.customerCredits(businessId, { customerId: customers.asha }))
        .credits,
    ).toEqual([]);
  });
});
