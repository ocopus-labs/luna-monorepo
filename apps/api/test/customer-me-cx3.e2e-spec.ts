// CX3 (consumer-pages-plan v2 §12.2, §14.8): the customer hub reads
// (`me/places`, `me/orders?live&business`) against a REAL database (pos_test).
// Two guests, two businesses: guest A ordered at both, guest B at one of
// them. Nothing of B's ever comes back to A (places, orders, live orders,
// a cursor naming B's order), and A's data spans both businesses.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/customer-me-cx3.e2e-spec.ts
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CustomerMeService } from 'src/modules/customer-auth/customer-me.service';
import { LoyaltyService } from 'src/modules/loyalty/loyalty.service';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const HOUR = 3_600_000;

d('CX3 customer hub reads on pos_test', () => {
  let prisma: PrismaService;
  let service: CustomerMeService;

  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const bizOne = randomUUID();
  const bizTwo = randomUUID();
  const guestA = randomUUID();
  const guestB = randomUUID();
  const ids = { aOne: '', aTwo: '', bOne: '' };
  const orders = {
    aOneLive: '',
    aOneDone: '',
    aTwoLive: '',
    aOneTypedByOther: '',
    bOneLive: '',
  };
  let n = 0;

  async function order(opts: {
    businessId: string;
    customerId: string;
    status: string;
    placedBy: string | null;
    ageMs: number;
  }): Promise<string> {
    const id = `${run}-${++n}`;
    const token = `cx3-${id}-${randomUUID()}`;
    const row = await prisma.order.create({
      data: {
        orderNumber: `CX3-${id}`,
        status: opts.status,
        businessId: opts.businessId,
        orderType: 'takeaway',
        orderChannel: 'online',
        customerId: opts.customerId,
        // QA-6 (#261): the placing account is the `orders.end_customer_id`
        // column, as checkout writes it; `live` keys on it. The JSON key is
        // the legacy copy the migration backfilled from.
        endCustomerId: opts.placedBy,
        customerInfo: opts.placedBy
          ? { endCustomerId: opts.placedBy, trackingToken: token }
          : { trackingToken: token },
        trackingToken: token,
        items: [],
        pricing: { subtotal: 100, total: 100 },
        timestamps: {},
        currency: 'INR',
        createdAt: new Date(Date.now() - opts.ageMs),
      },
    });
    return row.id;
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    service = new CustomerMeService(prisma, new LoyaltyService(prisma));
    await prisma.user.create({
      data: { id: ownerId, email: `cx3-${run}@example.test`, name: 'Owner' },
    });
    for (const [id, name] of [
      [bizOne, 'One'],
      [bizTwo, 'Two'],
    ] as const) {
      await prisma.business.create({
        data: {
          id,
          name: `CX3 ${name} ${run}`,
          slug: `cx3-${name.toLowerCase()}-${run}`,
          ownerId,
          address: {},
          contact: {},
          businessInfo: {},
          settings: {},
        },
      });
    }
    await prisma.endCustomer.createMany({
      data: [
        { id: guestA, email: `cx3-a-${run}@example.test`, name: 'Guest A' },
        { id: guestB, email: `cx3-b-${run}@example.test`, name: 'Guest B' },
      ],
    });
    const customer = async (businessId: string, endCustomerId: string) =>
      (
        await prisma.customer.create({
          data: {
            businessId,
            endCustomerId,
            name: 'Guest',
            phone: 'enc:placeholder',
            createdBy: 'self-signup',
          },
        })
      ).id;
    ids.aOne = await customer(bizOne, guestA);
    ids.aTwo = await customer(bizTwo, guestA);
    ids.bOne = await customer(bizOne, guestB);

    orders.aOneDone = await order({
      businessId: bizOne,
      customerId: ids.aOne,
      status: 'completed',
      placedBy: guestA,
      ageMs: 72 * HOUR,
    });
    orders.aOneLive = await order({
      businessId: bizOne,
      customerId: ids.aOne,
      status: 'preparing',
      placedBy: guestA,
      ageMs: 1 * HOUR,
    });
    // On A's row but typed in by someone else (a shared phone): listed,
    // never live and never with its token.
    orders.aOneTypedByOther = await order({
      businessId: bizOne,
      customerId: ids.aOne,
      status: 'active',
      placedBy: null,
      ageMs: 2 * HOUR,
    });
    orders.aTwoLive = await order({
      businessId: bizTwo,
      customerId: ids.aTwo,
      status: 'ready',
      placedBy: guestA,
      ageMs: 0.5 * HOUR,
    });
    orders.bOneLive = await order({
      businessId: bizOne,
      customerId: ids.bOne,
      status: 'active',
      placedBy: guestB,
      ageMs: 0.2 * HOUR,
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.order.deleteMany({
      where: { businessId: { in: [bizOne, bizTwo] } },
    });
    await prisma.customer.deleteMany({
      where: { businessId: { in: [bizOne, bizTwo] } },
    });
    await prisma.endCustomer.deleteMany({
      where: { id: { in: [guestA, guestB] } },
    });
    await prisma.business.deleteMany({
      where: { id: { in: [bizOne, bizTwo] } },
    });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('places: guest A sees both businesses, newest first, with counts', async () => {
    const { places } = await service.getPlaces(guestA);
    expect(places.map((p) => [p.id, p.orderCount])).toEqual([
      [bizTwo, 1],
      [bizOne, 3],
    ]);
  });

  it('places: guest B sees only the business B ordered at, with B’s count', async () => {
    const { places } = await service.getPlaces(guestB);
    expect(places.map((p) => [p.id, p.orderCount])).toEqual([[bizOne, 1]]);
  });

  it('orders: guest A gets A’s orders across both businesses, never B’s', async () => {
    const page = await service.getOrders(guestA, { limit: 50 });
    const got = page.orders.map((o) => o.id);
    expect(got).toEqual([
      orders.aTwoLive,
      orders.aOneLive,
      orders.aOneTypedByOther,
      orders.aOneDone,
    ]);
    expect(got).not.toContain(orders.bOneLive);
    expect(new Set(page.orders.map((o) => o.business?.id))).toEqual(
      new Set([bizOne, bizTwo]),
    );
  });

  it('live: only open orders A placed and can follow; B’s and the shared-row one stay out', async () => {
    const page = await service.getOrders(guestA, { live: true });
    expect(page.orders.map((o) => o.id)).toEqual([
      orders.aTwoLive,
      orders.aOneLive,
    ]);
    expect(page.orders.every((o) => typeof o.trackingToken === 'string')).toBe(
      true,
    );
  });

  it('business filter keeps one business', async () => {
    const slugTwo = `cx3-two-${run}`;
    const page = await service.getOrders(guestA, { slug: slugTwo });
    expect(page.orders.map((o) => o.id)).toEqual([orders.aTwoLive]);
  });

  it('a cursor naming B’s order returns nothing to A', async () => {
    const page = await service.getOrders(guestA, { cursor: orders.bOneLive });
    expect(page).toEqual({ orders: [], nextCursor: null });
  });

  it('paging with A’s own cursor walks A’s list only', async () => {
    const first = await service.getOrders(guestA, { limit: 2 });
    expect(first.nextCursor).toBe(orders.aOneLive);
    const second = await service.getOrders(guestA, {
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });
    expect(second.orders.map((o) => o.id)).toEqual([
      orders.aOneTypedByOther,
      orders.aOneDone,
    ]);
    expect(second.nextCursor).toBeNull();
  });

  it('the shared-row order never carries its tracking token to A', async () => {
    const page = await service.getOrders(guestA, { limit: 50 });
    const shared = page.orders.find((o) => o.id === orders.aOneTypedByOther);
    expect(shared?.trackingToken).toBeNull();
  });

  it('guest B’s orders, live orders and filters never include A’s', async () => {
    const all = await service.getOrders(guestB, { limit: 50 });
    expect(all.orders.map((o) => o.id)).toEqual([orders.bOneLive]);
    const live = await service.getOrders(guestB, { live: true });
    expect(live.orders.map((o) => o.id)).toEqual([orders.bOneLive]);
    // Business Two is A's only: B filtering by it gets nothing.
    const two = await service.getOrders(guestB, { slug: `cx3-two-${run}` });
    expect(two.orders).toEqual([]);
    // A's cursor under live, from B: nothing.
    const foreign = await service.getOrders(guestB, {
      live: true,
      cursor: orders.aOneLive,
    });
    expect(foreign).toEqual({ orders: [], nextCursor: null });
  });

  it('live: a cursor on A’s own closed order ends the live list', async () => {
    const page = await service.getOrders(guestA, {
      live: true,
      cursor: orders.aOneDone,
    });
    expect(page).toEqual({ orders: [], nextCursor: null });
  });

  it('live: an open order older than 24 h, without a token, or with only the legacy JSON key, is not live', async () => {
    const old = await order({
      businessId: bizOne,
      customerId: ids.aOne,
      status: 'active',
      placedBy: guestA,
      ageMs: 30 * HOUR,
    });
    const tokenless = await order({
      businessId: bizOne,
      customerId: ids.aOne,
      status: 'active',
      placedBy: guestA,
      ageMs: 0.1 * HOUR,
    });
    await prisma.order.update({
      where: { id: tokenless },
      data: { trackingToken: null },
    });
    // `customerInfo.endCustomerId` alone is not proof the account placed it
    // (the column is, QA-6): it stays out of the live list.
    const jsonOnly = await order({
      businessId: bizOne,
      customerId: ids.aOne,
      status: 'active',
      placedBy: guestA,
      ageMs: 0.1 * HOUR,
    });
    await prisma.order.update({
      where: { id: jsonOnly },
      data: { endCustomerId: null },
    });
    try {
      const page = await service.getOrders(guestA, { live: true });
      const got = page.orders.map((o) => o.id);
      expect(got).not.toContain(old);
      expect(got).not.toContain(tokenless);
      expect(got).not.toContain(jsonOnly);
      expect(got).toEqual([orders.aTwoLive, orders.aOneLive]);
    } finally {
      await prisma.order.deleteMany({
        where: { id: { in: [old, tokenless, jsonOnly] } },
      });
    }
  });

  it('a soft-deleted order is in no list, live list or place count', async () => {
    await prisma.order.update({
      where: { id: orders.aTwoLive },
      data: { deletedAt: new Date() },
    });
    try {
      const all = await service.getOrders(guestA, { limit: 50 });
      expect(all.orders.map((o) => o.id)).not.toContain(orders.aTwoLive);
      const live = await service.getOrders(guestA, { live: true });
      expect(live.orders.map((o) => o.id)).toEqual([orders.aOneLive]);
      const { places } = await service.getPlaces(guestA);
      expect(places.map((p) => p.id)).toEqual([bizOne]);
    } finally {
      await prisma.order.update({
        where: { id: orders.aTwoLive },
        data: { deletedAt: null },
      });
    }
  });

  it('a closing (deleted) business: out of places and live, its history kept without tokens', async () => {
    await prisma.business.update({
      where: { id: bizTwo },
      data: { status: 'deleted' },
    });
    try {
      const { places } = await service.getPlaces(guestA);
      expect(places.map((p) => p.id)).toEqual([bizOne]);
      const live = await service.getOrders(guestA, { live: true });
      expect(live.orders.map((o) => o.id)).toEqual([orders.aOneLive]);
      const all = await service.getOrders(guestA, { limit: 50 });
      const kept = all.orders.find((o) => o.id === orders.aTwoLive);
      expect(kept?.trackingToken).toBeNull();
    } finally {
      await prisma.business.update({
        where: { id: bizTwo },
        data: { status: 'active' },
      });
    }
  });

  it('a suspended business drops out of places', async () => {
    await prisma.business.update({
      where: { id: bizTwo },
      data: { status: 'suspended' },
    });
    try {
      const { places } = await service.getPlaces(guestA);
      expect(places.map((p) => p.id)).toEqual([bizOne]);
    } finally {
      await prisma.business.update({
        where: { id: bizTwo },
        data: { status: 'active' },
      });
    }
  });
});
