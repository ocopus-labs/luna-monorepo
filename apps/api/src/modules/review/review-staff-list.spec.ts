import { ReviewService } from './review.service';
import { withStaleCatalogReads } from '../../../test/helpers/fake-catalog-raw';

/**
 * The staff Reviews page's dish list: newest first, a star filter and a
 * hidden filter, always scoped to the business. (Visit reviews moved to
 * `business_reviews` in CX8: business-review.service.spec.ts.)
 */
describe('ReviewService staff lists', () => {
  function setup() {
    const prisma = withStaleCatalogReads({
      order: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'o-1',
            orderNumber: 'ORD-1',
            dailyNumber: 12,
            orderType: 'dine_in',
            tableNumber: null,
            table: { displayName: 'T4', tableNumber: 'T4' },
            feedback: {
              rating: 4,
              comment: 'Lovely naan',
              submittedAt: '2026-10-20T10:00:00.000Z',
            },
            updatedAt: new Date('2026-10-20T10:05:00.000Z'),
          },
          {
            id: 'o-2',
            orderNumber: 'ORD-2',
            dailyNumber: null,
            orderType: 'takeaway',
            tableNumber: null,
            table: null,
            feedback: { rating: 2, comment: '  ' },
            updatedAt: new Date('2026-10-19T09:00:00.000Z'),
          },
        ]),
        count: jest.fn().mockResolvedValue(2),
      },
      $queryRaw: jest.fn().mockResolvedValue([{ avg: 3.25 }]),
      menuItemReview: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      catalogHead: { findFirst: jest.fn().mockResolvedValue(null) },
    });
    return { prisma, service: new ReviewService(prisma as never) };
  }

  it('dish reviews: the star filter applies to the list and the count', async () => {
    const { prisma, service } = setup();
    await service.adminList('r-1', { rating: 1 });
    expect(prisma.menuItemReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { businessId: 'r-1', rating: 1 } }),
    );
    expect(prisma.menuItemReview.count).toHaveBeenCalledWith({
      where: { businessId: 'r-1', rating: 1 },
    });
  });
});

describe('dish list hidden filter (CX8)', () => {
  it('only / exclude hidden ratings, scoped to the business', async () => {
    const prisma = withStaleCatalogReads({
      menuItemReview: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      catalogHead: { findFirst: jest.fn().mockResolvedValue(null) },
    });
    const service = new ReviewService(prisma as never);
    await service.adminList('r-1', { hidden: 'only' });
    expect(prisma.menuItemReview.count).toHaveBeenLastCalledWith({
      where: { businessId: 'r-1', hiddenAt: { not: null } },
    });
    await service.adminList('r-1', { hidden: 'exclude' });
    expect(prisma.menuItemReview.count).toHaveBeenLastCalledWith({
      where: { businessId: 'r-1', hiddenAt: null },
    });
  });
});
