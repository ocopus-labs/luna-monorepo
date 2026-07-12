import { Test } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { CustomerMeService } from './customer-me.service';
import { PrismaService } from '../prisma/prisma.service';

const makePrismaMock = () => ({
  endCustomer: {
    findUnique: jest.fn(),
  },
  customer: {
    findMany: jest.fn(),
  },
  order: {
    findMany: jest.fn(),
  },
  endCustomerSession: {
    findMany: jest.fn(),
    deleteMany: jest.fn(),
  },
});

describe('CustomerMeService', () => {
  let service: CustomerMeService;
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(async () => {
    prisma = makePrismaMock();
    const module = await Test.createTestingModule({
      providers: [
        CustomerMeService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = module.get(CustomerMeService);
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
      expect(result).toEqual(profile);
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

  // --------------- getLoyalty ---------------
  describe('getLoyalty', () => {
    it('filters out customers without loyaltyAccount', async () => {
      prisma.customer.findMany.mockResolvedValue([
        {
          id: 'c-1',
          restaurantId: 'r-1',
          restaurant: { name: 'Res A', slug: 'res-a' },
          loyaltyAccount: { points: 100, tier: 'silver' },
        },
        {
          id: 'c-2',
          restaurantId: 'r-2',
          restaurant: { name: 'Res B', slug: 'res-b' },
          loyaltyAccount: null,
        },
      ]);
      const result = await service.getLoyalty('ec-1');
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        customerId: 'c-1',
        restaurantId: 'r-1',
        restaurantName: 'Res A',
        restaurantSlug: 'res-a',
        points: 100,
        tier: 'silver',
      });
    });

    it('returns empty array when no linked customers', async () => {
      prisma.customer.findMany.mockResolvedValue([]);
      const result = await service.getLoyalty('ec-1');
      expect(result).toEqual([]);
    });
  });

  // --------------- getOrders ---------------
  describe('getOrders', () => {
    it('returns empty when no linked customers', async () => {
      prisma.customer.findMany.mockResolvedValue([]);
      const result = await service.getOrders('ec-1', {});
      expect(result).toEqual({ orders: [], nextCursor: null });
      expect(prisma.order.findMany).not.toHaveBeenCalled();
    });

    it('applies default limit and no cursor', async () => {
      const customer = {
        id: 'c-1',
        restaurant: { slug: 'res-a', name: 'Res A' },
      };
      prisma.customer.findMany.mockResolvedValue([customer]);
      // Return exactly limit orders (no more page)
      const orders = Array.from({ length: 20 }, (_, i) => ({
        id: `o-${i}`,
        orderNumber: `ON-${i}`,
        status: 'completed',
        paymentStatus: 'paid',
        orderChannel: 'online',
        items: [],
        pricing: {},
        createdAt: new Date(),
        restaurantId: 'r-1',
        customerId: 'c-1',
      }));
      prisma.order.findMany.mockResolvedValue(orders);
      const result = await service.getOrders('ec-1', {});
      // limit+1 = 21 requested; we got 20 so hasMore = false
      expect(result.nextCursor).toBeNull();
      expect(result.orders).toHaveLength(20);
      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 21 }),
      );
    });

    it('sets nextCursor when more orders exist', async () => {
      const customer = {
        id: 'c-1',
        restaurant: { slug: 'res-a', name: 'Res A' },
      };
      prisma.customer.findMany.mockResolvedValue([customer]);
      // Return limit+1 = 21 items to signal "has more"
      const orders = Array.from({ length: 21 }, (_, i) => ({
        id: `o-${i}`,
        orderNumber: `ON-${i}`,
        status: 'active',
        paymentStatus: 'pending',
        orderChannel: 'online',
        items: [],
        pricing: {},
        createdAt: new Date(),
        restaurantId: 'r-1',
        customerId: 'c-1',
      }));
      prisma.order.findMany.mockResolvedValue(orders);
      const result = await service.getOrders('ec-1', { limit: 20 });
      expect(result.orders).toHaveLength(20);
      expect(result.nextCursor).toBe('o-19');
    });

    it('applies slug filter', async () => {
      prisma.customer.findMany.mockResolvedValue([
        { id: 'c-1', restaurant: { slug: 'res-a', name: 'Res A' } },
      ]);
      prisma.order.findMany.mockResolvedValue([]);
      await service.getOrders('ec-1', { slug: 'res-a' });
      expect(prisma.customer.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          where: expect.objectContaining({
            restaurant: { slug: 'res-a' },
          }),
        }),
      );
    });

    it('caps limit at MAX_ORDER_LIMIT (50)', async () => {
      prisma.customer.findMany.mockResolvedValue([
        { id: 'c-1', restaurant: { slug: 'res-a', name: 'Res A' } },
      ]);
      prisma.order.findMany.mockResolvedValue([]);
      await service.getOrders('ec-1', { limit: 999 });
      expect(prisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 51 }), // 50 + 1
      );
    });

    it('includes restaurant info per order', async () => {
      const customer = {
        id: 'c-1',
        restaurant: { slug: 'res-a', name: 'Res A' },
      };
      prisma.customer.findMany.mockResolvedValue([customer]);
      const order = {
        id: 'o-1',
        orderNumber: 'ON-1',
        status: 'completed',
        paymentStatus: 'paid',
        orderChannel: 'online',
        items: [],
        pricing: {},
        createdAt: new Date(),
        restaurantId: 'r-1',
        customerId: 'c-1',
      };
      prisma.order.findMany.mockResolvedValue([order]);
      const result = await service.getOrders('ec-1', {});
      expect(result.orders[0].restaurant).toEqual({
        slug: 'res-a',
        name: 'Res A',
      });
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
});
