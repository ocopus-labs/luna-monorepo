import { Test } from '@nestjs/testing';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { END_CUSTOMER_NOTICE_VERSION } from '@ocopus/domain';
import { CustomerMeService } from './customer-me.service';
import { PrismaService } from '../prisma/prisma.service';
import { LoyaltyService } from '../loyalty';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';

const makePrismaMock = () => {
  const prisma: any = withStaleCatalogReads({
    endCustomer: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    customer: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    order: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      groupBy: jest.fn(),
    },
    catalogHead: {
      findFirst: jest.fn(),
    },
    endCustomerSession: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    endCustomerAddress: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
    },
    // Handles both callback form ($transaction(cb)) and array form.
    $transaction: jest.fn((arg: any) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    ),
  });
  return prisma;
};

describe('CustomerMeService', () => {
  let service: CustomerMeService;
  let prisma: ReturnType<typeof makePrismaMock>;
  let loyalty: { getGuestView: jest.Mock };

  beforeEach(async () => {
    prisma = makePrismaMock();
    loyalty = { getGuestView: jest.fn() };
    const module = await Test.createTestingModule({
      providers: [
        CustomerMeService,
        { provide: PrismaService, useValue: prisma },
        { provide: LoyaltyService, useValue: loyalty },
      ],
    }).compile();
    service = module.get(CustomerMeService);
  });

  // --------------- notice + age (compliance PR-5) ---------------
  describe('notice acceptance', () => {
    it('records the declaration against the current notice version', async () => {
      prisma.endCustomer.update.mockResolvedValue({ id: 'ec-1' });
      await expect(
        service.acceptNotice('ec-1', END_CUSTOMER_NOTICE_VERSION),
      ).resolves.toEqual({
        ageConfirmedAt: expect.any(String),
        noticeVersion: END_CUSTOMER_NOTICE_VERSION,
      });
      expect(prisma.endCustomer.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'ec-1' },
          data: {
            ageConfirmedAt: expect.any(Date),
            noticeVersion: END_CUSTOMER_NOTICE_VERSION,
          },
        }),
      );
    });

    it('refuses a stale notice version without writing', async () => {
      await expect(service.acceptNotice('ec-1', '0.1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.endCustomer.update).not.toHaveBeenCalled();
    });

    it('gates account features until accepted', async () => {
      prisma.endCustomer.findUnique.mockResolvedValue({
        ageConfirmedAt: null,
        noticeVersion: null,
      });
      await expect(service.assertNoticeAccepted('ec-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      prisma.endCustomer.findUnique.mockResolvedValue({
        ageConfirmedAt: new Date(),
        noticeVersion: END_CUSTOMER_NOTICE_VERSION,
      });
      await expect(
        service.assertNoticeAccepted('ec-1'),
      ).resolves.toBeUndefined();
    });
  });

  // --------------- getProfile ---------------
  describe('getProfile', () => {
    it('returns profile fields', async () => {
      const profile = {
        id: 'ec-1',
        email: 'a@b.com',
        name: 'Alice',
        image: null,
        phone: '+1234',
        phoneNumberVerified: false,
        createdAt: new Date(),
      };
      prisma.endCustomer.findUnique.mockResolvedValue(profile);
      const result = await service.getProfile('ec-1');
      // No notice accepted yet: the client asks before account features.
      expect(result).toEqual({ ...profile, noticeRequired: true });
      expect(prisma.endCustomer.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'ec-1' } }),
      );
    });

    it('throws NotFoundException when end-customer is missing', async () => {
      prisma.endCustomer.findUnique.mockResolvedValue(null);
      await expect(service.getProfile('no-such')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  // --------------- getLoyalty (CX13) ---------------
  describe('getLoyalty', () => {
    const row = (
      id: string,
      businessId: string,
      points: number,
      name = `Biz ${businessId}`,
    ) => ({
      id,
      businessId,
      business: {
        name,
        slug: `slug-${businessId}`,
        logo: null,
        currency: 'INR',
      },
      loyaltyAccount: { points },
    });
    const view = (points: number) => ({
      active: true,
      showOnGuestPages: true,
      points,
      pointsValue: points / 10,
      lifetimePoints: points,
      tier: { name: 'Silver', minPoints: 0, multiplier: 1 },
      nextTier: null,
      progress: null,
      expiring: null,
      earn: { pointsPerUnit: 1, multiplier: 1 },
      redeem: {
        enabled: true,
        rate: 0.1,
        minimumPoints: 100,
        maxPctOfBill: 50,
        oncePerDay: false,
        canRedeemNow: points >= 100,
        pointsToMinimum: Math.max(0, 100 - points),
      },
      recent: [],
    });

    it("reads only the guest's own rows, and each business with that row's pair", async () => {
      prisma.customer.findMany.mockResolvedValue([row('c-1', 'r-1', 120)]);
      loyalty.getGuestView.mockResolvedValue(view(120));
      const result = await service.getLoyalty('ec-1');

      const where = prisma.customer.findMany.mock.calls[0][0].where;
      expect(where.endCustomerId).toBe('ec-1');
      expect(where.loyaltyAccount).toEqual({ isNot: null });
      expect(where.business.status).toEqual({
        notIn: ['deleted', 'suspended'],
      });
      expect(loyalty.getGuestView).toHaveBeenCalledWith('r-1', 'c-1');
      expect(result).toEqual([
        expect.objectContaining({
          businessId: 'r-1',
          name: 'Biz r-1',
          slug: 'slug-r-1',
          currency: 'INR',
          points: 120,
          pointsValue: 12,
          restaurantName: 'Biz r-1',
          restaurantSlug: 'slug-r-1',
          tierName: 'Silver',
        }),
      ]);
    });

    it('narrows to one business by slug', async () => {
      prisma.customer.findMany.mockResolvedValue([]);
      await service.getLoyalty('ec-1', { slug: 'apla-adda' });
      const where = prisma.customer.findMany.mock.calls[0][0].where;
      expect(where.endCustomerId).toBe('ec-1');
      expect(where.business.slug).toBe('apla-adda');
    });

    it('drops a business whose loyalty feature is off (no view)', async () => {
      prisma.customer.findMany.mockResolvedValue([
        row('c-1', 'r-1', 50),
        row('c-2', 'r-2', 400),
      ]);
      loyalty.getGuestView.mockImplementation(async (biz: string) =>
        biz === 'r-1' ? null : view(400),
      );
      const result = await service.getLoyalty('ec-1');
      expect(result.map((r) => r.businessId)).toEqual(['r-2']);
    });

    it('shows one account per business (the larger balance), largest first', async () => {
      prisma.customer.findMany.mockResolvedValue([
        row('c-1', 'r-1', 30),
        row('c-1b', 'r-1', 300),
        row('c-2', 'r-2', 900),
      ]);
      loyalty.getGuestView.mockImplementation(async (_biz: string, c: string) =>
        view(c === 'c-1' ? 30 : c === 'c-1b' ? 300 : 900),
      );
      const result = await service.getLoyalty('ec-1');
      expect(loyalty.getGuestView).toHaveBeenCalledTimes(2);
      expect(loyalty.getGuestView).toHaveBeenCalledWith('r-1', 'c-1b');
      expect(loyalty.getGuestView).not.toHaveBeenCalledWith('r-1', 'c-1');
      expect(result.map((r) => [r.businessId, r.points])).toEqual([
        ['r-2', 900],
        ['r-1', 300],
      ]);
    });

    it('returns an empty list with no linked customers', async () => {
      prisma.customer.findMany.mockResolvedValue([]);
      await expect(service.getLoyalty('ec-1')).resolves.toEqual([]);
      expect(loyalty.getGuestView).not.toHaveBeenCalled();
    });
  });

  // --------------- getOrders ---------------
  describe('getOrders', () => {
    const R1 = {
      id: 'r-1',
      slug: 'res-a',
      name: 'Res A',
      logo: null,
      status: 'active',
    };
    const row = (over: Record<string, unknown> = {}) => ({
      id: 'o-1',
      orderNumber: 'ON-1',
      status: 'completed',
      paymentStatus: 'paid',
      orderChannel: 'online',
      items: [],
      pricing: {},
      createdAt: new Date(),
      businessId: 'r-1',
      endCustomerId: null as string | null,
      customerInfo: {},
      trackingToken: null as string | null,
      business: R1,
      ...over,
    });

    it('QA-6: with no linked profile, still reads the orders this account placed', async () => {
      prisma.customer.findMany.mockResolvedValue([]);
      prisma.order.findMany.mockResolvedValue([
        row({ endCustomerId: 'ec-1', customerInfo: { endCustomerId: 'ec-1' } }),
      ]);
      const result = await service.getOrders('ec-1', {});
      expect(result.orders).toHaveLength(1);
      expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({
        OR: [{ endCustomerId: 'ec-1' }],
        deletedAt: null,
      });
    });

    it('applies default limit and no cursor', async () => {
      prisma.customer.findMany.mockResolvedValue([{ id: 'c-1' }]);
      prisma.order.findMany.mockResolvedValue(
        Array.from({ length: 20 }, (_, i) => row({ id: `o-${i}` })),
      );
      const result = await service.getOrders('ec-1', {});
      expect(result.nextCursor).toBeNull();
      expect(result.orders).toHaveLength(20);
      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 21 }),
      );
    });

    it('sets nextCursor when more orders exist', async () => {
      prisma.customer.findMany.mockResolvedValue([{ id: 'c-1' }]);
      prisma.order.findMany.mockResolvedValue(
        Array.from({ length: 21 }, (_, i) => row({ id: `o-${i}` })),
      );
      const result = await service.getOrders('ec-1', { limit: 20 });
      expect(result.orders).toHaveLength(20);
      expect(result.nextCursor).toBe('o-19');
    });

    it('applies slug filter to the profiles and the orders', async () => {
      prisma.customer.findMany.mockResolvedValue([{ id: 'c-1' }]);
      prisma.order.findMany.mockResolvedValue([]);
      await service.getOrders('ec-1', { slug: 'res-a' });
      expect(prisma.customer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { endCustomerId: 'ec-1', business: { slug: 'res-a' } },
        }),
      );
      expect(prisma.order.findMany.mock.calls[0][0].where.business).toEqual({
        slug: 'res-a',
      });
    });

    it('caps limit at MAX_ORDER_LIMIT (50)', async () => {
      prisma.customer.findMany.mockResolvedValue([{ id: 'c-1' }]);
      prisma.order.findMany.mockResolvedValue([]);
      await service.getOrders('ec-1', { limit: 999 });
      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 51 }),
      );
    });

    it('includes restaurant info per order (from the order itself)', async () => {
      prisma.customer.findMany.mockResolvedValue([{ id: 'c-1' }]);
      prisma.order.findMany.mockResolvedValue([row()]);
      const result = await service.getOrders('ec-1', {});
      const ref = { id: 'r-1', slug: 'res-a', name: 'Res A', logo: null };
      expect(result.orders[0].business).toEqual(ref);
      // FND-2: the deprecated wire names stay until FND-3 (installed guest
      // apps read `restaurant`).
      expect(result.orders[0].restaurant).toEqual(ref);
      expect(result.orders[0].businessId).toBe(result.orders[0].restaurantId);
    });

    describe('BE-DR-06 tracking token', () => {
      const orderRow = (
        customerInfo: Record<string, unknown>,
        status = 'active',
        endCustomerId: string | null = null,
      ) =>
        row({
          status,
          paymentStatus: 'pending',
          orderType: 'takeaway',
          currency: 'INR',
          balanceDue: 210,
          customerId: 'c-1',
          endCustomerId,
          trackingToken: 'tok-1',
          customerInfo: {
            name: 'Asha',
            phone: '+919876543210',
            email: 'asha@example.test',
            trackingToken: 'tok-1',
            ...customerInfo,
          },
        });
      beforeEach(() => {
        prisma.customer.findMany.mockResolvedValue([{ id: 'c-1' }]);
      });

      it('is returned for an open order this account placed', async () => {
        prisma.order.findMany.mockResolvedValue([
          orderRow({ endCustomerId: 'ec-1' }),
        ]);
        const { orders } = await service.getOrders('ec-1', {});
        expect(orders[0].trackingToken).toBe('tok-1');
      });

      it('QA-6: the column says who placed it (a Google sign-in)', async () => {
        prisma.order.findMany.mockResolvedValue([
          orderRow({}, 'active', 'ec-1'),
        ]);
        const { orders } = await service.getOrders('ec-1', {});
        expect(orders[0].trackingToken).toBe('tok-1');
      });

      it('is withheld for an order someone else placed on a shared Customer row', async () => {
        prisma.order.findMany.mockResolvedValue([
          orderRow({ endCustomerId: 'someone-else' }, 'active', 'someone-else'),
          orderRow({}),
        ]);
        const { orders } = await service.getOrders('ec-1', {});
        expect(orders.map((o) => o.trackingToken)).toEqual([null, null]);
      });

      it('comes from the column: an order split off another keeps only a JSON copy', async () => {
        prisma.order.findMany.mockResolvedValue([
          { ...orderRow({ endCustomerId: 'ec-1' }), trackingToken: null },
        ]);
        const { orders } = await service.getOrders('ec-1', {});
        expect(orders[0].trackingToken).toBeNull();
        expect(prisma.order.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            select: expect.objectContaining({ trackingToken: true }),
          }),
        );
      });

      it('stays on a closed order while its tracker still works (CX4: the detail page and receipt)', async () => {
        const now = new Date('2026-10-22T10:00:00Z');
        prisma.order.findMany.mockResolvedValue([
          {
            ...orderRow({ endCustomerId: 'ec-1' }, 'completed'),
            actualCompletionTime: new Date('2026-10-10T10:00:00Z'),
            updatedAt: new Date('2026-10-10T10:00:00Z'),
          },
        ]);
        const { orders } = await service.getOrders('ec-1', {}, now);
        expect(orders[0].trackingToken).toBe('tok-1');
      });

      it('is withheld once tracker retention ended the link (30 days after the order ended)', async () => {
        const now = new Date('2026-10-22T10:00:00Z');
        prisma.order.findMany.mockResolvedValue([
          {
            ...orderRow({ endCustomerId: 'ec-1' }, 'cancelled'),
            timestamps: { cancelledAt: '2026-09-01T10:00:00Z' },
            updatedAt: new Date('2026-09-01T10:00:00Z'),
          },
        ]);
        const { orders } = await service.getOrders('ec-1', {}, now);
        expect(orders[0].trackingToken).toBeNull();
      });

      it('never returns the order’s contact details', async () => {
        prisma.order.findMany.mockResolvedValue([
          orderRow({ endCustomerId: 'ec-1' }),
        ]);
        const { orders } = await service.getOrders('ec-1', {});
        const text = JSON.stringify(orders);
        expect(text).not.toContain('Asha');
        expect(text).not.toContain('+919876543210');
        expect(text).not.toContain('asha@example.test');
        expect(orders[0]).not.toHaveProperty('customerInfo');
      });
    });
  });

  // --------------- CX3: live orders, business filter, cursor scope ---------------
  describe('getOrders (CX3)', () => {
    const MINE = {
      OR: [{ customerId: { in: ['c-1'] } }, { endCustomerId: 'ec-1' }],
    };
    beforeEach(() => {
      prisma.customer.findMany.mockResolvedValue([{ id: 'c-1' }]);
      prisma.order.findMany.mockResolvedValue([]);
    });

    it('scopes every read by the caller’s own end-customer id', async () => {
      await service.getOrders('ec-1', {});
      expect(prisma.customer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ endCustomerId: 'ec-1' }),
        }),
      );
      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining(MINE) }),
      );
    });

    it('live: open, recent, followable orders this account placed, at usable businesses', async () => {
      const before = Date.now();
      await service.getOrders('ec-1', { live: true });
      const where = prisma.order.findMany.mock.calls[0][0].where;
      expect(where.status).toEqual({
        notIn: ['completed', 'cancelled', 'refunded'],
      });
      expect(where.trackingToken).toEqual({ not: null });
      expect(where.endCustomerId).toBe('ec-1');
      expect(where.business).toEqual({
        status: { notIn: ['deleted', 'suspended'] },
      });
      const since = (where.createdAt as { gte: Date }).gte.getTime();
      expect(before - since).toBeGreaterThanOrEqual(24 * 3600_000 - 1000);
      expect(before - since).toBeLessThanOrEqual(24 * 3600_000 + 1000);
    });

    it('without live, closed and older orders stay in the list', async () => {
      await service.getOrders('ec-1', {});
      const where = prisma.order.findMany.mock.calls[0][0].where;
      expect(where).toEqual({ ...MINE, deletedAt: null });
    });

    it.each([
      ['active', { status: { notIn: ['completed', 'cancelled', 'refunded'] } }],
      ['completed', { status: 'completed' }],
      ['cancelled', { status: { in: ['cancelled', 'refunded'] } }],
    ] as const)(
      'status=%s filters the history (CX4), still scoped to the caller',
      async (status, expected) => {
        await service.getOrders('ec-1', { status });
        const where = prisma.order.findMany.mock.calls[0][0].where;
        expect(where).toEqual({ ...MINE, deletedAt: null, ...expected });
      },
    );

    it('a status filter also bounds the cursor check', async () => {
      prisma.order.findFirst.mockResolvedValue(null);
      await service.getOrders('ec-1', { status: 'completed', cursor: 'o-9' });
      expect(prisma.order.findFirst).toHaveBeenCalledWith({
        where: { ...MINE, deletedAt: null, status: 'completed', id: 'o-9' },
        select: { id: true },
      });
    });

    it('a cursor that is not one of the caller’s orders ends the list', async () => {
      prisma.order.findFirst.mockResolvedValue(null);
      const page = await service.getOrders('ec-1', {
        cursor: 'other-guest-order',
      });
      expect(page).toEqual({ orders: [], nextCursor: null });
      expect(prisma.order.findFirst).toHaveBeenCalledWith({
        where: { ...MINE, deletedAt: null, id: 'other-guest-order' },
        select: { id: true },
      });
      expect(prisma.order.findMany).not.toHaveBeenCalled();
    });

    it('an own cursor pages on from it', async () => {
      prisma.order.findFirst.mockResolvedValue({ id: 'o-5' });
      await service.getOrders('ec-1', { cursor: 'o-5' });
      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ cursor: { id: 'o-5' }, skip: 1 }),
      );
    });

    it.each([[Number.NaN], [0], [-3]])(
      'a bad limit (%s) is the default',
      async (limit) => {
        await service.getOrders('ec-1', { limit });
        expect(prisma.order.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ take: 21 }),
        );
      },
    );

    const liveRow = (status: string, logo: string | null) => ({
      id: 'o-1',
      orderNumber: 'ON-1',
      status: 'preparing',
      paymentStatus: 'pending',
      items: [],
      pricing: {},
      createdAt: new Date(),
      estimatedCompletionTime: new Date('2026-10-22T10:00:00Z'),
      businessId: 'r-1',
      endCustomerId: 'ec-1',
      trackingToken: 'tok',
      customerInfo: { endCustomerId: 'ec-1' },
      business: { id: 'r-1', slug: 'res-a', name: 'Res A', logo, status },
    });

    it('a suspended or closing business: no token in the list', async () => {
      prisma.order.findMany.mockResolvedValue([liveRow('suspended', null)]);
      const { orders } = await service.getOrders('ec-1', {});
      expect(orders[0].trackingToken).toBeNull();
      expect(orders[0].business).toEqual({
        id: 'r-1',
        slug: 'res-a',
        name: 'Res A',
        logo: null,
      });
    });

    it('carries the business logo and the ready-by time', async () => {
      prisma.order.findMany.mockResolvedValue([
        liveRow('active', 'https://x/l.png'),
      ]);
      const { orders } = await service.getOrders('ec-1', { live: true });
      expect(orders[0].business).toEqual({
        id: 'r-1',
        slug: 'res-a',
        name: 'Res A',
        logo: 'https://x/l.png',
      });
      expect(orders[0].estimatedReadyAt).toEqual(
        new Date('2026-10-22T10:00:00Z'),
      );
      expect(orders[0].trackingToken).toBe('tok');
    });
  });

  // --------------- CX3: places ---------------
  describe('getPlaces', () => {
    beforeEach(() => {
      prisma.business = { findMany: jest.fn().mockResolvedValue([]) };
    });

    it('is empty when the account has no orders anywhere', async () => {
      prisma.customer.findMany.mockResolvedValue([]);
      prisma.order.groupBy.mockResolvedValue([]);
      expect(await service.getPlaces('ec-1')).toEqual({ places: [] });
      expect(prisma.business.findMany).not.toHaveBeenCalled();
    });

    it('QA-6: groups the caller’s profiles’ orders and the orders it placed, at usable businesses', async () => {
      prisma.customer.findMany.mockResolvedValue([{ id: 'c-1' }]);
      prisma.order.groupBy.mockResolvedValue([]);
      await service.getPlaces('ec-1');
      expect(prisma.customer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { endCustomerId: 'ec-1' } }),
      );
      expect(prisma.order.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          by: ['businessId'],
          where: {
            OR: [{ customerId: { in: ['c-1'] } }, { endCustomerId: 'ec-1' }],
            deletedAt: null,
            business: { status: { notIn: ['deleted', 'suspended'] } },
          },
        }),
      );
    });

    it('a Google account with no profile still gets its places', async () => {
      prisma.customer.findMany.mockResolvedValue([]);
      prisma.order.groupBy.mockResolvedValue([
        {
          businessId: 'r-1',
          _max: { createdAt: new Date('2026-10-20T12:00:00Z') },
          _count: { _all: 1 },
        },
      ]);
      prisma.business.findMany.mockResolvedValue([
        { id: 'r-1', name: 'A', slug: 'a', logo: null },
      ]);
      const { places } = await service.getPlaces('ec-1');
      expect(places).toEqual([
        {
          id: 'r-1',
          name: 'A',
          slug: 'a',
          logo: null,
          lastOrderAt: new Date('2026-10-20T12:00:00Z'),
          orderCount: 1,
        },
      ]);
      expect(prisma.order.groupBy.mock.calls[0][0].where.OR).toEqual([
        { endCustomerId: 'ec-1' },
      ]);
    });

    it('newest first, one per business; a business that went away drops out', async () => {
      const d = (s: string) => new Date(`2026-10-${s}T12:00:00Z`);
      prisma.customer.findMany.mockResolvedValue([{ id: 'c-1' }]);
      prisma.order.groupBy.mockResolvedValue([
        {
          businessId: 'r-1',
          _max: { createdAt: d('20') },
          _count: { _all: 5 },
        },
        {
          businessId: 'r-2',
          _max: { createdAt: d('15') },
          _count: { _all: 1 },
        },
        {
          businessId: 'r-gone',
          _max: { createdAt: d('25') },
          _count: { _all: 1 },
        },
      ]);
      prisma.business.findMany.mockResolvedValue([
        { id: 'r-2', name: 'Rasoi', slug: 'rasoi', logo: 'https://x/l.png' },
        { id: 'r-1', name: 'Apla Adda', slug: 'apla-adda', logo: null },
      ]);
      const { places } = await service.getPlaces('ec-1');
      expect(places.map((p) => [p.id, p.orderCount])).toEqual([
        ['r-1', 5],
        ['r-2', 1],
      ]);
    });
  });

  // --------------- QA-6: rewards where points aren't collecting ---------------
  describe('getLoyaltyNotCollecting', () => {
    beforeEach(() => {
      prisma.business = { findMany: jest.fn() };
      (loyalty as unknown as { getProgram: jest.Mock }).getProgram = jest.fn();
    });

    it('lists businesses the account ordered at with a live programme and no own points account', async () => {
      prisma.order.groupBy.mockResolvedValue([
        { businessId: 'r-1', _max: { createdAt: new Date() } },
        { businessId: 'r-2', _max: { createdAt: new Date() } },
        { businessId: 'r-3', _max: { createdAt: new Date() } },
      ]);
      // r-2: the account has its own (verified-phone) record with points.
      prisma.customer.findMany.mockResolvedValue([{ businessId: 'r-2' }]);
      prisma.business.findMany.mockResolvedValue([
        { id: 'r-1', name: 'A', slug: 'a', logo: null },
        { id: 'r-3', name: 'C', slug: 'c', logo: null },
      ]);
      const program = (loyalty as unknown as { getProgram: jest.Mock })
        .getProgram;
      program.mockImplementation((id: string) =>
        Promise.resolve(
          id === 'r-1'
            ? { featureOn: true, active: true }
            : { featureOn: true, active: false },
        ),
      );
      const out = await service.getLoyaltyNotCollecting('ec-1');
      expect(out).toEqual([
        { businessId: 'r-1', name: 'A', slug: 'a', logo: null },
      ]);
      // Only the account's own orders, and its own records.
      expect(prisma.order.groupBy.mock.calls[0][0].where.endCustomerId).toBe(
        'ec-1',
      );
      expect(prisma.customer.findMany.mock.calls[0][0].where).toMatchObject({
        endCustomerId: 'ec-1',
        loyaltyAccount: { isNot: null },
      });
      expect(program).not.toHaveBeenCalledWith('r-2');
    });

    it('is empty with no account-placed orders', async () => {
      prisma.order.groupBy.mockResolvedValue([]);
      expect(await service.getLoyaltyNotCollecting('ec-1')).toEqual([]);
      expect(prisma.customer.findMany).not.toHaveBeenCalled();
    });
  });

  // --------------- listSessions ---------------
  describe('listSessions', () => {
    it('filters expired sessions (query uses expiresAt > now)', async () => {
      const now = new Date();
      const future = new Date(now.getTime() + 60_000);
      prisma.endCustomerSession.findMany.mockResolvedValue([
        {
          id: 's-1',
          createdAt: now,
          updatedAt: now,
          expiresAt: future,
          ipAddress: '1.2.3.4',
          userAgent: 'Mozilla',
        },
      ]);
      const result = await service.listSessions('ec-1', 's-1');
      expect(prisma.endCustomerSession.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          where: expect.objectContaining({
            endCustomerId: 'ec-1',
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            expiresAt: { gt: expect.any(Date) },
          }),
        }),
      );
      expect(result).toHaveLength(1);
    });

    it('tags current session correctly', async () => {
      const now = new Date();
      const future = new Date(now.getTime() + 60_000);
      prisma.endCustomerSession.findMany.mockResolvedValue([
        {
          id: 's-current',
          createdAt: now,
          updatedAt: now,
          expiresAt: future,
          ipAddress: null,
          userAgent: null,
        },
        {
          id: 's-other',
          createdAt: now,
          updatedAt: now,
          expiresAt: future,
          ipAddress: null,
          userAgent: null,
        },
      ]);
      const result = await service.listSessions('ec-1', 's-current');
      const current = result.find((s) => s.id === 's-current');
      const other = result.find((s) => s.id === 's-other');
      expect(current?.current).toBe(true);
      expect(other?.current).toBe(false);
    });

    it('marks all sessions non-current when no currentSessionId provided', async () => {
      const now = new Date();
      const future = new Date(now.getTime() + 60_000);
      prisma.endCustomerSession.findMany.mockResolvedValue([
        {
          id: 's-1',
          createdAt: now,
          updatedAt: now,
          expiresAt: future,
          ipAddress: null,
          userAgent: null,
        },
      ]);
      const result = await service.listSessions('ec-1');
      expect(result[0].current).toBe(false);
    });
  });

  // --------------- revokeSession ---------------
  describe('revokeSession', () => {
    it('returns { revoked: true } on success', async () => {
      prisma.endCustomerSession.deleteMany.mockResolvedValue({ count: 1 });
      const result = await service.revokeSession('ec-1', 's-1');
      expect(result).toEqual({ revoked: true });
    });

    it('uses endCustomerId filter so customers cannot revoke each other sessions', async () => {
      prisma.endCustomerSession.deleteMany.mockResolvedValue({ count: 1 });
      await service.revokeSession('ec-1', 's-1');
      expect(prisma.endCustomerSession.deleteMany).toHaveBeenCalledWith({
        where: { id: 's-1', endCustomerId: 'ec-1' },
      });
    });

    it('throws NotFoundException when no row deleted', async () => {
      prisma.endCustomerSession.deleteMany.mockResolvedValue({ count: 0 });
      await expect(
        service.revokeSession('ec-1', 'no-such'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // --------------- addresses ---------------
  describe('createAddress', () => {
    const input = { line1: '12 Main St', city: 'Pune', pincode: '411001' };

    it('makes the first address default automatically', async () => {
      prisma.endCustomerAddress.count.mockResolvedValue(0);
      prisma.endCustomerAddress.create.mockResolvedValue({ id: 'a-1' });
      await service.createAddress('ec-1', input);
      expect(prisma.endCustomerAddress.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            isDefault: true,
            endCustomerId: 'ec-1',
          }),
        }),
      );
    });

    it('clears other defaults when isDefault is set', async () => {
      prisma.endCustomerAddress.count.mockResolvedValue(3);
      prisma.endCustomerAddress.create.mockResolvedValue({ id: 'a-2' });
      await service.createAddress('ec-1', { ...input, isDefault: true });
      expect(prisma.endCustomerAddress.updateMany).toHaveBeenCalledWith({
        where: { endCustomerId: 'ec-1', isDefault: true },
        data: { isDefault: false },
      });
    });

    it('is not default when others exist and isDefault omitted', async () => {
      prisma.endCustomerAddress.count.mockResolvedValue(2);
      prisma.endCustomerAddress.create.mockResolvedValue({ id: 'a-3' });
      await service.createAddress('ec-1', input);
      expect(prisma.endCustomerAddress.updateMany).not.toHaveBeenCalled();
      expect(prisma.endCustomerAddress.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ isDefault: false }),
        }),
      );
    });
  });

  describe('updateAddress / deleteAddress ownership', () => {
    it('updateAddress throws NotFound when address not owned', async () => {
      prisma.endCustomerAddress.findFirst.mockResolvedValue(null);
      await expect(
        service.updateAddress('ec-1', 'a-x', { city: 'X' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.endCustomerAddress.update).not.toHaveBeenCalled();
    });

    it('deleteAddress promotes newest remaining when a default is removed', async () => {
      prisma.endCustomerAddress.findFirst
        .mockResolvedValueOnce({ id: 'a-1', isDefault: true }) // ownership check
        .mockResolvedValueOnce({ id: 'a-2' }); // newest remaining
      prisma.endCustomerAddress.delete.mockResolvedValue({});
      await service.deleteAddress('ec-1', 'a-1');
      expect(prisma.endCustomerAddress.update).toHaveBeenCalledWith({
        where: { id: 'a-2' },
        data: { isDefault: true },
      });
    });
  });

  // --------------- reorder ---------------
  describe('reorder', () => {
    it('throws NotFound when the order is not linked to this end customer', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o-1',
        items: [],
        customerId: 'c-1',
        businessId: 'r-1',
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.customer.findFirst.mockResolvedValue(null); // not owned
      await expect(service.reorder('ec-1', 'o-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('QA-6: an order this account placed reorders without a linked profile', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o-1',
        items: [{ menuItemId: 'm-1', name: 'Chai', quantity: 1 }],
        customerId: 'c-walkin',
        businessId: 'r-1',
        endCustomerId: 'ec-1',
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.catalogHead.findFirst.mockResolvedValue({
        categories: {
          items: [{ id: 'm-1', name: 'Chai', price: 30, isAvailable: true }],
        },
      });
      const result = await service.reorder('ec-1', 'o-1');
      expect(result.slug).toBe('res-a');
      expect(result.items).toHaveLength(1);
      // The typed-phone profile is never consulted (nor claimed).
      expect(prisma.customer.findFirst).not.toHaveBeenCalled();
    });

    it('QA-6: another account’s order on an unlinked profile stays not found', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o-1',
        items: [],
        customerId: 'c-walkin',
        businessId: 'r-1',
        endCustomerId: 'ec-other',
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.customer.findFirst.mockResolvedValue(null);
      await expect(service.reorder('ec-1', 'o-1')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.customer.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'c-walkin', businessId: 'r-1', endCustomerId: 'ec-1' },
        }),
      );
    });

    it('reconciles items against the current menu with live prices', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o-1',
        items: [
          { menuItemId: 'm-1', name: 'Old Name', quantity: 2 },
          { menuItemId: 'm-gone', name: 'Removed Item', quantity: 1 },
          { menuItemId: 'm-off', name: 'Paused Item', quantity: 1 },
        ],
        customerId: 'c-1',
        businessId: 'r-1',
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.customer.findFirst.mockResolvedValue({
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.catalogHead.findFirst.mockResolvedValue({
        categories: {
          items: [
            { id: 'm-1', name: 'New Name', price: 250, isAvailable: true },
            {
              id: 'm-off',
              name: 'Paused Item',
              price: 100,
              isAvailable: false,
            },
          ],
        },
      });

      const result = await service.reorder('ec-1', 'o-1');
      expect(result.slug).toBe('res-a');
      expect(result.items).toEqual([
        {
          menuItemId: 'm-1',
          name: 'New Name', // current name
          image: undefined,
          quantity: 2,
          basePrice: 250, // current price, not the historical one
          unitPrice: 250,
        },
      ]);
      expect(result.unavailable).toEqual([
        { name: 'Removed Item', reason: 'removed' },
        { name: 'Paused Item', reason: 'unavailable' },
      ]);
    });

    it('CX4 diff: the past unit price beside today’s, flagged only when it changed', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o-1',
        items: [
          // 200 a unit then, 250 now.
          { menuItemId: 'm-1', name: 'Paneer', quantity: 2, totalPrice: 400 },
          // Same price: no flag.
          { menuItemId: 'm-2', name: 'Chai', quantity: 3, totalPrice: 180 },
        ],
        customerId: 'c-1',
        businessId: 'r-1',
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.customer.findFirst.mockResolvedValue({
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.catalogHead.findFirst.mockResolvedValue({
        categories: {
          items: [
            { id: 'm-1', name: 'Paneer', price: 250, isAvailable: true },
            { id: 'm-2', name: 'Chai', price: 60, isAvailable: true },
          ],
        },
      });

      const result = await service.reorder('ec-1', 'o-1');
      expect(result.items[0]).toMatchObject({
        unitPrice: 250,
        previousUnitPrice: 200,
        priceChanged: true,
      });
      expect(result.items[1]).toMatchObject({
        unitPrice: 60,
        previousUnitPrice: 60,
      });
      expect(result.items[1]).not.toHaveProperty('priceChanged');
    });

    it('CX4 diff: options that no longer resolve are flagged as such, not as a price change', async () => {
      prisma.order.findUnique.mockResolvedValue({
        id: 'o-1',
        items: [
          {
            menuItemId: 'm-b',
            name: 'Burger',
            quantity: 1,
            totalPrice: 190,
            modifiers: { size: { id: 's-gone', name: 'Huge' } },
          },
        ],
        customerId: 'c-1',
        businessId: 'r-1',
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.customer.findFirst.mockResolvedValue({
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.catalogHead.findFirst.mockResolvedValue({
        categories: {
          items: [
            {
              id: 'm-b',
              name: 'Burger',
              price: 150,
              modifiers: { sizes: [{ id: 's-lg', name: 'Large', price: 50 }] },
            },
          ],
          modifierGroups: [],
        },
      });
      const result = await service.reorder('ec-1', 'o-1');
      expect(result.items[0]).toMatchObject({
        optionsChanged: true,
        previousUnitPrice: 190,
        unitPrice: 150,
      });
      expect(result.items[0]).not.toHaveProperty('priceChanged');
    });

    const burgerMenu = {
      categories: {
        items: [
          {
            id: 'm-b',
            name: 'Burger',
            price: 150,
            modifiers: {
              sizes: [{ id: 's-lg', name: 'Large', price: 50 }],
              addOns: [{ id: 'a-ch', name: 'Cheese', price: 25 }],
            },
          },
        ],
        modifierGroups: [],
      },
    };
    const burgerOrder = (modifiers: Record<string, unknown>) => ({
      id: 'o-1',
      items: [
        { menuItemId: 'm-b', name: 'Burger', quantity: 2, modifiers },
        // A line staff cancelled is not reordered.
        { menuItemId: 'm-b', name: 'Burger', quantity: 1, status: 'cancelled' },
      ],
      customerId: 'c-1',
      businessId: 'r-1',
      business: { slug: 'res-a', name: 'Res A' },
    });

    it('ONL-FR-55: keeps the options (by id) at today’s prices', async () => {
      prisma.order.findUnique.mockResolvedValue(
        burgerOrder({
          size: { id: 's-lg', name: 'Large', price: 40 },
          addOns: [{ id: 'a-ch', name: 'Cheese', price: 20 }],
          removals: ['Onion'],
          specialInstructions: 'Well done',
        }),
      );
      prisma.customer.findFirst.mockResolvedValue({
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.catalogHead.findFirst.mockResolvedValue(burgerMenu);

      const result = await service.reorder('ec-1', 'o-1');
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        menuItemId: 'm-b',
        quantity: 2,
        basePrice: 150,
        unitPrice: 225,
        modifiers: {
          size: { id: 's-lg', name: 'Large', price: 50 },
          addOns: [{ id: 'a-ch', name: 'Cheese', price: 25 }],
          removals: ['Onion'],
          specialInstructions: 'Well done',
        },
      });
      expect(result.items[0].optionsChanged).toBeUndefined();
    });

    it('a line whose option was deleted comes back plain, flagged optionsChanged', async () => {
      prisma.order.findUnique.mockResolvedValue(
        burgerOrder({ addOns: [{ id: 'a-gone', name: 'Bacon', price: 30 }] }),
      );
      prisma.customer.findFirst.mockResolvedValue({
        business: { slug: 'res-a', name: 'Res A' },
      });
      prisma.catalogHead.findFirst.mockResolvedValue(burgerMenu);

      const result = await service.reorder('ec-1', 'o-1');
      expect(result.items[0]).toMatchObject({
        unitPrice: 150,
        optionsChanged: true,
      });
      expect(result.items[0].modifiers).toBeUndefined();
    });
  });
});
