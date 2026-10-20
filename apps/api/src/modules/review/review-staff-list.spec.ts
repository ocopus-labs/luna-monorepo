import { ReviewService } from './review.service';

/**
 * The staff Reviews page (QA: the nav entry 404'd): visit feedback from the
 * order tracker and dish reviews, read-only, newest first, a star filter,
 * always scoped to the business, with no guest name or contact on visits.
 */
describe('ReviewService staff lists', () => {
  function setup() {
    const prisma = {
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
      menuItem: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    return { prisma, service: new ReviewService(prisma as never) };
  }

  it('visit feedback: newest first, scoped to the business, the table and no guest details', async () => {
    const { prisma, service } = setup();
    const res = await service.visitFeedback('r-1', {});
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ restaurantId: 'r-1', deletedAt: null }),
        orderBy: { updatedAt: 'desc' },
        take: 25,
      }),
    );
    const select = prisma.order.findMany.mock.calls[0][0].select;
    expect(select).not.toHaveProperty('customerInfo');
    expect(select).not.toHaveProperty('customerId');
    expect(res).toEqual({
      total: 2,
      average: 3.3,
      items: [
        {
          orderId: 'o-1',
          orderNumber: 'ORD-1',
          dailyNumber: 12,
          orderType: 'dine_in',
          tableNumber: 'T4',
          rating: 4,
          comment: 'Lovely naan',
          submittedAt: '2026-10-20T10:00:00.000Z',
        },
        {
          orderId: 'o-2',
          orderNumber: 'ORD-2',
          dailyNumber: null,
          orderType: 'takeaway',
          tableNumber: null,
          rating: 2,
          comment: null,
          submittedAt: '2026-10-19T09:00:00.000Z',
        },
      ],
    });
  });

  it('visit feedback: a star filter matches that rating only', async () => {
    const { prisma, service } = setup();
    await service.visitFeedback('r-1', { rating: 5, skip: 25, take: 10 });
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          restaurantId: 'r-1',
          deletedAt: null,
          feedback: { path: ['rating'], equals: 5 },
        },
        skip: 25,
        take: 10,
      }),
    );
  });

  it('no rated visits: the average is null', async () => {
    const { prisma, service } = setup();
    prisma.$queryRaw.mockResolvedValue([{ avg: null }]);
    expect((await service.visitFeedback('r-1', {})).average).toBeNull();
  });

  it('dish reviews: the star filter applies to the list and the count', async () => {
    const { prisma, service } = setup();
    await service.adminList('r-1', { rating: 1 });
    expect(prisma.menuItemReview.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { restaurantId: 'r-1', rating: 1 } }),
    );
    expect(prisma.menuItemReview.count).toHaveBeenCalledWith({
      where: { restaurantId: 'r-1', rating: 1 },
    });
  });
});
