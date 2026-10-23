import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
import { Test } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ReviewService } from './review.service';
import { PrismaService } from '../prisma/prisma.service';

// Pricing v3 P4: the guest plan gates read the cached access state; these
// fixtures have no subscription tables, so every feature is granted here.
jest.mock('src/lib/billing/guest-feature', () => {
  const testing = jest.requireActual<typeof GuestFeatureTesting>(
    'src/lib/billing/guest-feature.testing',
  );
  return {
    ...jest.requireActual<object>('src/lib/billing/guest-feature'),
    loadGuestFeatureState: jest.fn(() =>
      Promise.resolve(testing.grantedGuestAccess()),
    ),
  };
});

function makePrismaMock() {
  return {
    restaurant: { findUnique: jest.fn() },
    order: { findFirst: jest.fn() },
    menuItem: { findFirst: jest.fn() },
    menuItemReview: {
      upsert: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      aggregate: jest.fn(),
      groupBy: jest.fn(),
      count: jest.fn(),
      delete: jest.fn(),
    },
  };
}

describe('ReviewService', () => {
  let service: ReviewService;
  let prisma: ReturnType<typeof makePrismaMock>;

  const RESTAURANT_ID = 'rest-1';
  const EC_ID = 'ec-1';
  const DTO = {
    menuItemId: 'item-1',
    orderId: 'order-1',
    rating: 5,
    comment: '  Great  ',
  };

  beforeEach(async () => {
    prisma = makePrismaMock();
    const moduleRef = await Test.createTestingModule({
      providers: [ReviewService, { provide: PrismaService, useValue: prisma }],
    }).compile();
    service = moduleRef.get(ReviewService);
  });

  describe('submitReview (verified purchase)', () => {
    it('rejects when the order is missing or not completed', async () => {
      prisma.order.findFirst.mockResolvedValue(null);
      await expect(
        service.submitReview(RESTAURANT_ID, EC_ID, DTO),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.menuItemReview.upsert).not.toHaveBeenCalled();
    });

    it('rejects when the order belongs to a different end-customer', async () => {
      prisma.order.findFirst.mockResolvedValue({
        id: 'order-1',
        items: [{ menuItemId: 'item-1' }],
        customer: { endCustomerId: 'someone-else' },
      });
      await expect(
        service.submitReview(RESTAURANT_ID, EC_ID, DTO),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.menuItemReview.upsert).not.toHaveBeenCalled();
    });

    it('QA-6: accepts an order this account placed on a profile it does not own', async () => {
      prisma.order.findFirst.mockResolvedValue({
        id: 'order-1',
        items: [{ menuItemId: 'item-1' }],
        endCustomerId: EC_ID,
        customer: { endCustomerId: null },
      });
      prisma.menuItemReview.upsert.mockResolvedValue({ id: 'rev-1' });
      await service.submitReview(RESTAURANT_ID, EC_ID, DTO);
      expect(prisma.menuItemReview.upsert).toHaveBeenCalled();
    });

    it('rejects when the item is not part of the order', async () => {
      prisma.order.findFirst.mockResolvedValue({
        id: 'order-1',
        items: [{ menuItemId: 'other-item' }],
        customer: { endCustomerId: EC_ID },
      });
      await expect(
        service.submitReview(RESTAURANT_ID, EC_ID, DTO),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.menuItemReview.upsert).not.toHaveBeenCalled();
    });

    it('upserts the review (trimmed comment) on a valid verified purchase', async () => {
      prisma.order.findFirst.mockResolvedValue({
        id: 'order-1',
        items: [{ menuItemId: 'item-1' }, { menuItemId: 'x' }],
        customer: { endCustomerId: EC_ID },
      });
      prisma.menuItemReview.upsert.mockResolvedValue({ id: 'rev-1' });

      await service.submitReview(RESTAURANT_ID, EC_ID, DTO);

      expect(prisma.menuItemReview.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            restaurantId_menuItemId_endCustomerId: {
              restaurantId: RESTAURANT_ID,
              menuItemId: 'item-1',
              endCustomerId: EC_ID,
            },
          },
          create: expect.objectContaining({ rating: 5, comment: 'Great' }),
          update: expect.objectContaining({ rating: 5, comment: 'Great' }),
        }),
      );
    });

    it('stores null when the comment is blank', async () => {
      prisma.order.findFirst.mockResolvedValue({
        id: 'order-1',
        items: [{ menuItemId: 'item-1' }],
        customer: { endCustomerId: EC_ID },
      });
      prisma.menuItemReview.upsert.mockResolvedValue({ id: 'rev-1' });

      await service.submitReview(RESTAURANT_ID, EC_ID, {
        ...DTO,
        comment: '   ',
      });

      const arg = prisma.menuItemReview.upsert.mock.calls[0][0];
      expect(arg.create.comment).toBeNull();
    });
  });

  describe('aggregates', () => {
    it('rounds the average to one decimal', async () => {
      prisma.menuItemReview.aggregate.mockResolvedValue({
        _avg: { rating: 4.3333 },
        _count: { rating: 3 },
      });
      const agg = await service.getAggregate(RESTAURANT_ID, 'item-1');
      expect(agg).toEqual({ avgRating: 4.3, reviewCount: 3 });
    });

    it('returns null average when there are no reviews', async () => {
      prisma.menuItemReview.aggregate.mockResolvedValue({
        _avg: { rating: null },
        _count: { rating: 0 },
      });
      const agg = await service.getAggregate(RESTAURANT_ID, 'item-1');
      expect(agg).toEqual({ avgRating: null, reviewCount: 0 });
    });

    it('keys aggregates by menuItemId', async () => {
      prisma.menuItemReview.groupBy.mockResolvedValue([
        { menuItemId: 'a', _avg: { rating: 5 }, _count: { rating: 2 } },
        { menuItemId: 'b', _avg: { rating: 3.5 }, _count: { rating: 4 } },
      ]);
      const map = await service.getAggregates(RESTAURANT_ID);
      expect(map).toEqual({
        a: { avgRating: 5, reviewCount: 2 },
        b: { avgRating: 3.5, reviewCount: 4 },
      });
    });
  });

  describe('listItemReviews', () => {
    it('shows no name on a public dish rating and never reads the account (CX9, L4)', async () => {
      prisma.menuItemReview.findMany.mockResolvedValue([
        { id: 'r1', rating: 5, comment: 'Nice', createdAt: new Date(0) },
        { id: 'r2', rating: 4, comment: 'Good', createdAt: new Date(0) },
      ]);
      prisma.menuItemReview.aggregate.mockResolvedValue({
        _avg: { rating: 4.5 },
        _count: { rating: 2 },
      });

      const res = await service.listItemReviews(RESTAURANT_ID, 'item-1');
      expect(res.avgRating).toBe(4.5);
      expect(res.reviews.map((r) => r.authorName)).toEqual([null, null]);
      const args = prisma.menuItemReview.findMany.mock.calls[0][0];
      expect(args.select.endCustomer).toBeUndefined();
      expect(args.where).toMatchObject({
        restaurantId: RESTAURANT_ID,
        hiddenAt: null,
      });
    });
  });

  it('has no hard delete: a dish rating is hidden with a reason instead (CX8)', () => {
    expect(
      (service as unknown as Record<string, unknown>).adminDelete,
    ).toBeUndefined();
  });
});
