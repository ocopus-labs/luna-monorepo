/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- jest mocks and their call args are untyped */
import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { REVIEW_HIDE_REASONS } from '@ocopus/domain';
import { BusinessReviewService, orderDishes } from './business-review.service';
import { loadGuestFeatureState } from 'src/lib/billing/guest-feature';
import {
  freeGuestAccess,
  grantedGuestAccess,
} from 'src/lib/billing/guest-feature.testing';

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

/**
 * CX8 reviews (consumer-pages-plan v2 §7): the tracker sheet's one write,
 * the no-gating rule, the private delivery rating, staff moderation with
 * audit, the public list, the account and the platform restore. Prisma is a
 * hand-built mock; `$transaction` runs the callback on the same mock.
 */

const NOW = new Date('2026-10-22T12:00:00Z');
const DAY = 86_400_000;
const GOOGLE = 'https://g.page/r/abc123/review';

const ITEMS = [
  {
    menuItemId: 'm-naan',
    name: 'Butter naan',
    translations: { hi: { name: 'बटर नान' } },
  },
  { menuItemId: 'm-dal', name: 'Dal makhani' },
  { menuItemId: 'm-naan', name: 'Butter naan' },
  { menuItemId: 'm-void', name: 'Voided', status: 'cancelled' },
];

function orderRow(over: Record<string, unknown> = {}) {
  return {
    id: 'o-1',
    restaurantId: 'r-1',
    status: 'completed',
    orderType: 'takeaway',
    orderNumber: 'ORD-1',
    createdAt: new Date(NOW.getTime() - 2 * DAY),
    updatedAt: new Date(NOW.getTime() - 2 * DAY),
    deletedAt: null,
    actualCompletionTime: new Date(NOW.getTime() - 2 * DAY),
    timestamps: {},
    items: ITEMS,
    customer: { endCustomerId: 'ec-1' },
    ...over,
  };
}

function reviewRow(over: Record<string, unknown> = {}) {
  return {
    id: 'rev-1',
    rating: 5,
    text: null,
    visibility: 'private',
    displayName: null,
    createdAt: NOW,
    editedAt: null,
    reply: null,
    repliedAt: null,
    hiddenAt: null,
    hiddenBy: null,
    hiddenReason: null,
    ...over,
  };
}

function setup(
  opts: {
    order?: unknown;
    business?: Record<string, unknown> | null;
    insiders?: number;
    existing?: unknown;
  } = {},
) {
  const business =
    opts.business === null
      ? null
      : {
          status: 'active',
          name: 'Apla Adda',
          slug: 'apla-adda',
          settings: { storefront: { social: { googleReviews: GOOGLE } } },
          ...opts.business,
        };
  const prisma: any = {
    order: {
      findUnique: jest
        .fn()
        .mockResolvedValue(opts.order === undefined ? orderRow() : opts.order),
    },
    restaurant: { findUnique: jest.fn().mockResolvedValue(business) },
    endCustomer: {
      findMany: jest.fn().mockResolvedValue([{ email: 'asha@example.in' }]),
    },
    businessUser: { count: jest.fn().mockResolvedValue(opts.insiders ?? 0) },
    delivery: {
      findFirst: jest.fn().mockResolvedValue({ id: 'del-1', driverId: 'd-1' }),
    },
    businessReview: {
      findFirst: jest.fn().mockResolvedValue(opts.existing ?? null),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }: any) =>
        Promise.resolve(reviewRow({ ...data, id: 'rev-new' })),
      ),
      update: jest.fn(({ data }: any) =>
        Promise.resolve(reviewRow({ ...data, id: 'rev-1' })),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { rating: 0 }, _count: { _all: 0 } }),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    menuItemReview: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      count: jest.fn().mockResolvedValue(0),
    },
    deliveryFeedback: {
      upsert: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    deliveryDriver: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $executeRaw: jest.fn().mockResolvedValue(0),
  };
  prisma.$transaction = jest.fn((cb: (tx: unknown) => unknown) => cb(prisma));
  return { prisma, service: new BusinessReviewService(prisma) };
}

async function errorOf(p: Promise<unknown>): Promise<HttpException> {
  try {
    await p;
  } catch (e) {
    return e as HttpException;
  }
  throw new Error('expected a rejection');
}

const code = (e: HttpException) => (e.getResponse() as { code?: string }).code;

describe('orderDishes', () => {
  it('lists each dish once with its names, skipping cancelled lines', () => {
    expect(orderDishes(ITEMS)).toEqual([
      {
        menuItemId: 'm-naan',
        name: 'Butter naan',
        translations: { hi: { name: 'बटर नान' } },
      },
      { menuItemId: 'm-dal', name: 'Dal makhani' },
    ]);
    expect(orderDishes(null)).toEqual([]);
  });
});

describe('tracker review: the one write (plan §12.2)', () => {
  it('creates a private review by default, linked to the order and its account', async () => {
    const { prisma, service } = setup();
    const res = await service.submitTrackerReview(
      'tok',
      { rating: 4, text: '  Lovely naan  ' },
      {},
      NOW,
    );
    const data = prisma.businessReview.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      restaurantId: 'r-1',
      orderId: 'o-1',
      endCustomerId: 'ec-1',
      rating: 4,
      text: 'Lovely naan',
      visibility: 'private',
      source: 'tracker',
    });
    expect(res.review.visibility).toBe('private');
    expect(res.googleReviewUrl).toBe(GOOGLE);
    // Looked up on the unique token; every later write keyed on order + tenant.
    expect(prisma.order.findUnique.mock.calls[0][0].where).toEqual({
      trackingToken: 'tok',
    });
    expect(prisma.businessReview.findFirst.mock.calls[0][0].where).toEqual({
      restaurantId: 'r-1',
      orderId: 'o-1',
    });
  });

  it('a second send edits the same review and stamps editedAt', async () => {
    const { prisma, service } = setup({ existing: { id: 'rev-1' } });
    await service.submitTrackerReview(
      'tok',
      { rating: 2, visibility: 'public', displayName: ' Asha K. ' },
      {},
      NOW,
    );
    expect(prisma.businessReview.create).not.toHaveBeenCalled();
    expect(prisma.businessReview.update.mock.calls[0][0]).toMatchObject({
      where: { id: 'rev-1' },
      data: {
        rating: 2,
        visibility: 'public',
        displayName: 'Asha K.',
        editedAt: NOW,
      },
    });
  });

  it('keeps a name only with a public review (CX9)', async () => {
    const { prisma, service } = setup();
    await service.submitTrackerReview(
      'tok',
      { rating: 3, visibility: 'private', displayName: 'Asha K.' },
      {},
      NOW,
    );
    expect(prisma.businessReview.create.mock.calls[0][0].data).toMatchObject({
      visibility: 'private',
      displayName: null,
    });
  });

  it('saves dish thumbs as 5/1 per dish per order, and edits an existing one', async () => {
    const { prisma, service } = setup();
    prisma.menuItemReview.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'mr-dal' });
    const res = await service.submitTrackerReview(
      'tok',
      {
        rating: 5,
        dishes: [
          { menuItemId: 'm-naan', thumbs: 'up' },
          { menuItemId: 'm-dal', thumbs: 'down' },
        ],
      },
      {},
      NOW,
    );
    expect(res.dishes).toBe(2);
    expect(prisma.menuItemReview.create.mock.calls[0][0].data).toEqual({
      restaurantId: 'r-1',
      orderId: 'o-1',
      menuItemId: 'm-naan',
      endCustomerId: 'ec-1',
      kind: 'thumbs',
      rating: 5,
    });
    expect(prisma.menuItemReview.update.mock.calls[0][0]).toEqual({
      where: { id: 'mr-dal' },
      data: { rating: 1 },
    });
    expect(prisma.menuItemReview.findFirst.mock.calls[0][0].where).toEqual({
      restaurantId: 'r-1',
      orderId: 'o-1',
      menuItemId: 'm-naan',
      kind: 'thumbs',
    });
  });

  it('refuses a dish that is not on the order (400 REVIEW_DISH_NOT_IN_ORDER), writing nothing', async () => {
    const { prisma, service } = setup();
    const err = await errorOf(
      service.submitTrackerReview(
        'tok',
        { rating: 5, dishes: [{ menuItemId: 'm-other', thumbs: 'up' }] },
        {},
        NOW,
      ),
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect(code(err)).toBe('REVIEW_DISH_NOT_IN_ORDER');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('an unlinked order reviewed while signed in goes into that guest’s account', async () => {
    const { prisma, service } = setup({ order: orderRow({ customer: null }) });
    await service.submitTrackerReview(
      'tok',
      { rating: 4 },
      { endCustomerId: 'ec-9' },
      NOW,
    );
    expect(
      prisma.businessReview.create.mock.calls[0][0].data.endCustomerId,
    ).toBe('ec-9');
  });

  it('QA-6: the account that placed it owns the review, even on a profile linked elsewhere or none', async () => {
    const { prisma, service } = setup({
      order: orderRow({ endCustomerId: 'ec-g', customer: null }),
    });
    await service.submitTrackerReview('tok', { rating: 5 }, {}, NOW);
    expect(
      prisma.businessReview.create.mock.calls[0][0].data.endCustomerId,
    ).toBe('ec-g');
  });

  it('a guest who was not signed in rates dishes without an account', async () => {
    const { prisma, service } = setup({ order: orderRow({ customer: null }) });
    await service.submitTrackerReview(
      'tok',
      { rating: 3, dishes: [{ menuItemId: 'm-dal', thumbs: 'up' }] },
      {},
      NOW,
    );
    expect(
      prisma.businessReview.create.mock.calls[0][0].data.endCustomerId,
    ).toBeNull();
    expect(
      prisma.menuItemReview.create.mock.calls[0][0].data.endCustomerId,
    ).toBeNull();
    expect(prisma.endCustomer.findMany).not.toHaveBeenCalled();
  });

  describe('delivery rating (private)', () => {
    it('is saved on a delivery order with its driver, reasons cleaned', async () => {
      const { prisma, service } = setup({
        order: orderRow({ orderType: 'delivery' }),
      });
      const res = await service.submitTrackerReview(
        'tok',
        {
          rating: 2,
          delivery: {
            thumbs: 'down',
            reasons: ['cold', 'late', 'cold'] as never,
          },
        },
        {},
        NOW,
      );
      expect(res.delivery).toBe(true);
      expect(prisma.delivery.findFirst.mock.calls[0][0].where).toEqual({
        orderId: 'o-1',
        restaurantId: 'r-1',
      });
      expect(prisma.deliveryFeedback.upsert.mock.calls[0][0]).toEqual({
        where: { orderId: 'o-1', restaurantId: 'r-1' },
        create: {
          restaurantId: 'r-1',
          orderId: 'o-1',
          deliveryId: 'del-1',
          driverId: 'd-1',
          thumbs: 'down',
          reasons: ['late', 'cold'],
        },
        update: { thumbs: 'down', reasons: ['late', 'cold'] },
      });
      // The response says only that it was saved: never what it said.
      expect(JSON.stringify(res)).not.toMatch(/late|cold|down|d-1|del-1/);
    });

    it('is dropped on an order that had no delivery', async () => {
      const { prisma, service } = setup();
      const res = await service.submitTrackerReview(
        'tok',
        { rating: 5, delivery: { thumbs: 'up' } },
        {},
        NOW,
      );
      expect(res.delivery).toBe(false);
      expect(prisma.deliveryFeedback.upsert).not.toHaveBeenCalled();
    });

    it('a thumbs up keeps no reasons', async () => {
      const { prisma, service } = setup({
        order: orderRow({ orderType: 'delivery' }),
      });
      await service.submitTrackerReview(
        'tok',
        { rating: 5, delivery: { thumbs: 'up', reasons: ['late'] as never } },
        {},
        NOW,
      );
      expect(
        prisma.deliveryFeedback.upsert.mock.calls[0][0].create.reasons,
      ).toEqual([]);
    });
  });

  describe('eligibility and the token', () => {
    it('400 REVIEW_NOT_ELIGIBLE before the food reached the guest', async () => {
      for (const status of ['pending_approval', 'preparing', 'cancelled']) {
        const { prisma, service } = setup({ order: orderRow({ status }) });
        const err = await errorOf(
          service.submitTrackerReview('tok', { rating: 5 }, {}, NOW),
        );
        expect([status, code(err)]).toEqual([status, 'REVIEW_NOT_ELIGIBLE']);
        expect(prisma.$transaction).not.toHaveBeenCalled();
      }
    });

    it('409 REVIEW_WINDOW_CLOSED 30 days after the order', async () => {
      const { service } = setup({
        order: orderRow({
          status: 'ready',
          createdAt: new Date(NOW.getTime() - 30 * DAY),
          actualCompletionTime: null,
        }),
      });
      const err = await errorOf(
        service.submitTrackerReview('tok', { rating: 5 }, {}, NOW),
      );
      expect(err).toBeInstanceOf(ConflictException);
      expect(code(err)).toBe('REVIEW_WINDOW_CLOSED');
    });

    it('410 TRACKING_EXPIRED past the tracker retention, with the business only', async () => {
      const { service } = setup({
        order: orderRow({
          actualCompletionTime: new Date(NOW.getTime() - 40 * DAY),
        }),
      });
      const err = await errorOf(
        service.submitTrackerReview('tok', { rating: 5 }, {}, NOW),
      );
      expect(err).toBeInstanceOf(GoneException);
      expect(err.getResponse()).toMatchObject({
        code: 'TRACKING_EXPIRED',
        details: { business: { name: 'Apla Adda', slug: 'apla-adda' } },
      });
    });

    it.each([
      ['suspended', 403],
      ['deleted', 404],
    ])('a %s business answers %i before acting', async (status, http) => {
      const { prisma, service } = setup({ business: { status } });
      const err = await errorOf(
        service.submitTrackerReview('tok', { rating: 5 }, {}, NOW),
      );
      expect(err.getStatus()).toBe(http);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('an unknown, deleted or oversized token is a 404', async () => {
      const unknown = setup({ order: null });
      await expect(
        unknown.service.submitTrackerReview('tok', { rating: 5 }, {}, NOW),
      ).rejects.toBeInstanceOf(NotFoundException);
      const deleted = setup({ order: orderRow({ deletedAt: NOW }) });
      await expect(
        deleted.service.trackerState('tok', NOW),
      ).rejects.toBeInstanceOf(NotFoundException);
      const big = setup();
      await expect(
        big.service.trackerState('t'.repeat(300), NOW),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(big.prisma.order.findUnique).not.toHaveBeenCalled();
    });

    it('403 REVIEW_CONFLICT_OF_INTEREST when the reviewer is on the team', async () => {
      const { prisma, service } = setup({ insiders: 1 });
      const err = await errorOf(
        service.submitTrackerReview(
          'tok',
          { rating: 5 },
          { endCustomerId: 'ec-staff' },
          NOW,
        ),
      );
      expect(err).toBeInstanceOf(ForbiddenException);
      expect(code(err)).toBe('REVIEW_CONFLICT_OF_INTEREST');
      expect(prisma.businessUser.count.mock.calls[0][0].where).toMatchObject({
        restaurantId: 'r-1',
        status: 'active',
      });
      expect(prisma.endCustomer.findMany.mock.calls[0][0].where).toEqual({
        id: { in: ['ec-1', 'ec-staff'] },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  it('the legacy /feedback body is the same write, kept private', async () => {
    const { prisma, service } = setup();
    await expect(
      service.submitLegacyFeedback('tok', { rating: 3, comment: 'ok' }, NOW),
    ).resolves.toEqual({ message: 'Thank you for your feedback!' });
    expect(prisma.businessReview.create.mock.calls[0][0].data).toMatchObject({
      rating: 3,
      text: 'ok',
      visibility: 'private',
    });
  });
});

describe('no gating (Google review policy; FTC 16 CFR 465)', () => {
  it('every rating is stored as sent, with the visibility the guest chose', async () => {
    for (const rating of [1, 2, 3, 4, 5]) {
      const { prisma, service } = setup();
      await service.submitTrackerReview(
        'tok',
        { rating, text: 'honest words', visibility: 'public' },
        {},
        NOW,
      );
      expect(prisma.businessReview.create.mock.calls[0][0].data).toMatchObject({
        rating,
        visibility: 'public',
        text: 'honest words',
      });
      // Nothing is held back for a low rating (no hidden flag, no delay).
      expect(
        prisma.businessReview.create.mock.calls[0][0].data,
      ).not.toHaveProperty('hiddenAt');
    }
  });

  it('the Google hand-off is identical for a 1-star and a 5-star review', async () => {
    const low = setup();
    const high = setup();
    const a = await low.service.submitTrackerReview(
      'tok',
      { rating: 1 },
      {},
      NOW,
    );
    const b = await high.service.submitTrackerReview(
      'tok',
      { rating: 5 },
      {},
      NOW,
    );
    expect(a.googleReviewUrl).toBe(GOOGLE);
    expect(b.googleReviewUrl).toBe(a.googleReviewUrl);
    const sa = await low.service.trackerState('tok', NOW);
    expect(sa.googleReviewUrl).toBe(GOOGLE);
  });

  it('there is no hide reason for a low or negative rating', () => {
    for (const r of REVIEW_HIDE_REASONS) {
      expect(r).not.toMatch(/low|negative|bad|unfair|star|rating/);
    }
  });

  it('a hide with an unlisted reason is refused', async () => {
    const { prisma, service } = setup();
    await expect(
      service.hideVisit('r-1', 'rev-1', 'negative' as never, { userId: 'u-1' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.businessReview.update).not.toHaveBeenCalled();
  });

  it('the public list carries every star rating: the guest filters, not the business', async () => {
    const { prisma, service } = setup({
      business: {
        id: 'r-1',
        settings: { storefront: { reviews: { public: true } } },
      },
    });
    await service.publicList('apla-adda', {});
    const where = prisma.businessReview.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      restaurantId: 'r-1',
      visibility: 'public',
      hiddenAt: null,
    });
    expect(where).not.toHaveProperty('rating');
  });
});

describe('public text and names (QA-8 P2-3)', () => {
  it('holds a public review with a phone number: stored as written, hidden as personal_data, nobody as hider', async () => {
    const { prisma, service } = setup();
    const text = 'Great food, call me on +91 98000 00000';
    const res = await service.submitTrackerReview(
      'tok',
      { rating: 5, visibility: 'public', text },
      {},
      NOW,
    );
    expect(prisma.businessReview.create.mock.calls[0][0].data).toMatchObject({
      text,
      hiddenAt: NOW,
      hiddenReason: 'personal_data',
      hiddenBy: null,
    });
    expect(res.review).toMatchObject({ hidden: true, held: true, text });
  });

  it('a private review with an email is not held (it only goes to the business)', async () => {
    const { prisma, service } = setup();
    await service.submitTrackerReview(
      'tok',
      { rating: 4, visibility: 'private', text: 'mail me at asha@example.in' },
      {},
      NOW,
    );
    const data = prisma.businessReview.create.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('hiddenAt');
  });

  it('editing the details out lifts the hold; a hide by a person stays', async () => {
    const held = {
      id: 'rev-1',
      hiddenAt: NOW,
      hiddenBy: null,
      hiddenReason: 'personal_data',
    };
    const a = setup({ existing: held });
    await a.service.submitTrackerReview(
      'tok',
      { rating: 5, visibility: 'public', text: 'Great food' },
      {},
      NOW,
    );
    expect(a.prisma.businessReview.update.mock.calls[0][0].data).toMatchObject({
      hiddenAt: null,
      hiddenReason: null,
      hiddenBy: null,
    });
    const b = setup({
      existing: { ...held, hiddenBy: 'owner-1', hiddenReason: 'spam' },
    });
    await b.service.submitTrackerReview(
      'tok',
      { rating: 5, visibility: 'public', text: 'Great food' },
      {},
      NOW,
    );
    expect(
      b.prisma.businessReview.update.mock.calls[0][0].data,
    ).not.toHaveProperty('hiddenAt');
  });

  it('refuses a public name that reads as the business (400 REVIEW_NAME_NOT_ALLOWED), writing nothing', async () => {
    const { prisma, service } = setup();
    for (const displayName of ['Apla Adda Official', 'Owner']) {
      const err = await errorOf(
        service.submitTrackerReview(
          'tok',
          { rating: 5, visibility: 'public', displayName },
          {},
          NOW,
        ),
      );
      expect(err.getStatus()).toBe(400);
      expect(err.getResponse()).toMatchObject({
        code: 'REVIEW_NAME_NOT_ALLOWED',
      });
    }
    expect(prisma.businessReview.create).not.toHaveBeenCalled();
  });

  it('the public list never shows an older impersonating name', async () => {
    const { prisma, service } = setup({
      business: {
        id: 'r-1',
        settings: { storefront: { reviews: { public: true } } },
      },
    });
    prisma.businessReview.findMany.mockResolvedValue([
      {
        id: 'rev-1',
        rating: 5,
        text: 'ok',
        displayName: 'Apla Adda Official',
        createdAt: NOW,
        editedAt: null,
        reply: null,
        repliedAt: null,
      },
    ]);
    const res = await service.publicList('apla-adda', {});
    expect(res.reviews[0].displayName).toBeNull();
  });
});

describe('public summary after hide / unhide (QA-8 P3-10)', () => {
  it('is computed from the live rows, not a memo', async () => {
    const { prisma, service } = setup({
      business: {
        id: 'r-sum',
        settings: { storefront: { reviews: { public: true } } },
      },
    });
    prisma.businessReview.groupBy.mockResolvedValue([
      { rating: 1, _count: { _all: 1 } },
    ]);
    expect((await service.publicList('apla-adda', {})).summary).toMatchObject({
      average: 1,
      count: 1,
    });
    // The owner un-hides the 5-star: the next read counts it at once.
    prisma.businessReview.groupBy.mockResolvedValue([
      { rating: 1, _count: { _all: 1 } },
      { rating: 5, _count: { _all: 1 } },
    ]);
    expect((await service.publicList('apla-adda', {})).summary).toMatchObject({
      average: 3,
      count: 2,
    });
    expect(prisma.businessReview.aggregate).not.toHaveBeenCalled();
  });
});

describe('the tracker sheet state', () => {
  it('lists the dishes with the guest’s thumbs and never the delivery rating’s content', async () => {
    const { prisma, service } = setup({
      order: orderRow({ orderType: 'delivery' }),
      existing: reviewRow({
        rating: 2,
        text: 'Cold food',
        visibility: 'private',
      }),
    });
    prisma.menuItemReview.findMany.mockResolvedValue([
      { menuItemId: 'm-dal', rating: 1 },
    ]);
    prisma.deliveryFeedback.count.mockResolvedValue(1);
    const s = await service.trackerState('tok', NOW);
    expect(s.canReview).toBe(true);
    expect(s.eligibility).toBe('ok');
    expect(s.windowEndsAt).toBe(
      new Date(NOW.getTime() - 2 * DAY + 30 * DAY).toISOString(),
    );
    expect(s.dishes).toEqual([
      expect.objectContaining({ menuItemId: 'm-naan', thumbs: null }),
      expect.objectContaining({ menuItemId: 'm-dal', thumbs: 'down' }),
    ]);
    expect(s.delivery).toEqual({ asked: true, submitted: true });
    expect(prisma.deliveryFeedback.count.mock.calls[0][0].where).toEqual({
      restaurantId: 'r-1',
      orderId: 'o-1',
    });
    // Only a count was read from delivery_feedback (never its columns).
    expect(prisma.deliveryFeedback.findMany).not.toHaveBeenCalled();
  });

  it('says not_yet while the order is being made', async () => {
    const { service } = setup({ order: orderRow({ status: 'preparing' }) });
    const s = await service.trackerState('tok', NOW);
    expect([s.canReview, s.eligibility]).toEqual([false, 'not_yet']);
  });

  it('QA-5 P1-4: a delivered delivery makes the order reviewable before it closes', async () => {
    const { service } = setup({
      order: orderRow({
        status: 'active',
        orderType: 'delivery',
        delivery: { status: 'delivered' },
      }),
    });
    const s = await service.trackerState('tok', NOW);
    expect([s.canReview, s.eligibility]).toEqual([true, 'ok']);
    const onTheWay = setup({
      order: orderRow({
        status: 'serving',
        orderType: 'delivery',
        delivery: { status: 'in_transit' },
      }),
    });
    // `serving` (kitchen done) is already reviewable on its own.
    expect((await onTheWay.service.trackerState('tok', NOW)).canReview).toBe(
      true,
    );
    const failed = setup({
      order: orderRow({
        status: 'active',
        orderType: 'delivery',
        delivery: { status: 'failed' },
      }),
    });
    expect((await failed.service.trackerState('tok', NOW)).eligibility).toBe(
      'not_yet',
    );
  });
});

describe('the author deletes from the tracker', () => {
  it('removes the review, its dish thumbs and the delivery rating, scoped to the order', async () => {
    const { prisma, service } = setup();
    await expect(service.deleteTrackerReview('tok', NOW)).resolves.toEqual({
      deleted: true,
    });
    const scope = { restaurantId: 'r-1', orderId: 'o-1' };
    expect(prisma.businessReview.deleteMany).toHaveBeenCalledWith({
      where: scope,
    });
    expect(prisma.menuItemReview.deleteMany).toHaveBeenCalledWith({
      where: { ...scope, kind: 'thumbs' },
    });
    expect(prisma.deliveryFeedback.deleteMany).toHaveBeenCalledWith({
      where: scope,
    });
    // The pre-CX8 JSON copy on the order goes too (pii audit M1).
    const sql = (prisma.$executeRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain('UPDATE "orders" SET "feedback" = NULL');
    expect(prisma.$executeRaw.mock.calls[0].slice(1)).toEqual(['o-1', 'r-1']);
  });

  it('404 REVIEW_NOT_FOUND when there is nothing to delete', async () => {
    const { prisma, service } = setup();
    prisma.businessReview.deleteMany.mockResolvedValue({ count: 0 });
    const err = await errorOf(service.deleteTrackerReview('tok', NOW));
    expect(code(err)).toBe('REVIEW_NOT_FOUND');
  });
});

describe('public list', () => {
  it('is empty and says so while the owner keeps reviews private', async () => {
    const { prisma, service } = setup({
      business: { id: 'r-1', settings: {} },
    });
    await expect(service.publicList('apla-adda', {})).resolves.toEqual({
      public: false,
      summary: null,
      total: 0,
      reviews: [],
    });
    expect(prisma.businessReview.findMany).not.toHaveBeenCalled();
  });

  it('shows public, not hidden reviews with the reply; no order, account or delivery data', async () => {
    const { prisma, service } = setup({
      business: {
        id: 'r-1',
        settings: { storefront: { reviews: { public: true } } },
      },
    });
    prisma.businessReview.findMany.mockResolvedValue([
      {
        id: 'rev-1',
        rating: 1,
        text: 'Too salty',
        displayName: null,
        createdAt: NOW,
        editedAt: NOW,
        reply: 'Sorry, we will fix it',
        repliedAt: NOW,
      },
    ]);
    prisma.businessReview.count.mockResolvedValue(1);
    prisma.businessReview.groupBy.mockResolvedValue([
      { rating: 1, _count: { _all: 1 } },
    ]);
    prisma.businessReview.aggregate.mockResolvedValue({
      _sum: { rating: 1 },
      _count: { _all: 1 },
    });
    const res = await service.publicList('apla-adda', { rating: 1 });
    expect(res.reviews).toEqual([
      {
        id: 'rev-1',
        rating: 1,
        text: 'Too salty',
        displayName: null,
        createdAt: NOW.toISOString(),
        edited: true,
        reply: { text: 'Sorry, we will fix it', at: NOW.toISOString() },
      },
    ]);
    expect(res.summary?.distribution).toEqual({ 1: 1, 2: 0, 3: 0, 4: 0, 5: 0 });
    const select = prisma.businessReview.findMany.mock.calls[0][0].select;
    for (const k of ['orderId', 'endCustomerId', 'hiddenBy', 'repliedBy']) {
      expect(select).not.toHaveProperty(k);
    }
    expect(prisma.deliveryFeedback.findMany).not.toHaveBeenCalled();
    expect(prisma.deliveryFeedback.count).not.toHaveBeenCalled();
    expect(prisma.deliveryFeedback.groupBy).not.toHaveBeenCalled();
  });

  it('a suspended business is closed', async () => {
    const { service } = setup({ business: { status: 'suspended' } });
    await expect(service.publicList('apla-adda', {})).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});

describe('staff (MANAGER+)', () => {
  const actor = { userId: 'u-1', ip: '10.0.0.1', userAgent: 'jest' };

  it('visit list: newest first, scoped, filters, the guest text but no contact', async () => {
    const { prisma, service } = setup();
    prisma.businessReview.findMany.mockResolvedValue([
      {
        id: 'rev-1',
        orderId: 'o-1',
        rating: 2,
        text: 'Cold',
        visibility: 'private',
        displayName: null,
        reply: null,
        repliedAt: null,
        hiddenAt: null,
        hiddenReason: null,
        editedAt: null,
        source: 'tracker',
        createdAt: NOW,
        order: {
          orderNumber: 'ORD-1',
          dailyNumber: 12,
          orderType: 'dine_in',
          tableNumber: null,
          table: { displayName: 'T4', tableNumber: '4' },
        },
      },
    ]);
    prisma.businessReview.count.mockResolvedValue(1);
    prisma.businessReview.aggregate.mockResolvedValue({
      _sum: { rating: 13 },
      _count: { _all: 4 },
    });
    const res = await service.staffVisits('r-1', {
      rating: 2,
      visibility: 'private',
      hidden: 'exclude',
      replied: 'no',
      skip: 25,
      take: 10,
    });
    expect(prisma.businessReview.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        restaurantId: 'r-1',
        rating: 2,
        visibility: 'private',
        hiddenAt: null,
        reply: null,
      },
      orderBy: { createdAt: 'desc' },
      skip: 25,
      take: 10,
    });
    const select = prisma.businessReview.findMany.mock.calls[0][0].select;
    expect(select.order.select).not.toHaveProperty('customerInfo');
    expect(select).not.toHaveProperty('endCustomerId');
    expect(res.average).toBe(3.3);
    expect(res.items[0]).toMatchObject({
      id: 'rev-1',
      tableNumber: 'T4',
      comment: 'Cold',
      visibility: 'private',
      submittedAt: NOW.toISOString(),
    });
  });

  it('summary: distribution, public/private split, last 30 days, dishes liked, delivery', async () => {
    const { prisma, service } = setup();
    prisma.businessReview.groupBy.mockResolvedValue([
      { rating: 5, visibility: 'public', _count: { _all: 3 } },
      { rating: 1, visibility: 'private', _count: { _all: 1 } },
    ]);
    prisma.businessReview.aggregate.mockResolvedValue({
      _sum: { rating: 5 },
      _count: { _all: 1 },
    });
    prisma.businessReview.count
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(2);
    prisma.menuItemReview.count
      .mockResolvedValueOnce(25)
      .mockResolvedValueOnce(23);
    prisma.deliveryFeedback.groupBy.mockResolvedValue([
      { thumbs: 'up', _count: { _all: 7 } },
      { thumbs: 'down', _count: { _all: 2 } },
    ]);
    const s = await service.staffSummary('r-1', NOW);
    expect(s).toEqual({
      visits: {
        count: 4,
        average: 4,
        last30Count: 1,
        last30Average: 5,
        publicCount: 3,
        privateCount: 1,
        hiddenCount: 1,
        repliedCount: 2,
        distribution: { 1: 1, 2: 0, 3: 0, 4: 0, 5: 3 },
      },
      dishes: { count: 25, likedPercent: 92 },
      delivery: { count: 9, up: 7, down: 2 },
    });
    for (const m of [
      prisma.businessReview.groupBy,
      prisma.menuItemReview.count,
      prisma.deliveryFeedback.groupBy,
    ]) {
      for (const call of m.mock.calls) {
        expect(call[0].where.restaurantId).toBe('r-1');
      }
    }
  });

  it('hide: a listed reason, stamped, audited with ids and the code only', async () => {
    const { prisma, service } = setup({ existing: { id: 'rev-1' } });
    prisma.businessReview.update.mockResolvedValue({
      id: 'rev-1',
      hiddenAt: NOW,
      hiddenReason: 'spam',
    });
    const res = await service.hideVisit('r-1', 'rev-1', 'spam', actor, NOW);
    expect(res).toEqual({
      id: 'rev-1',
      hiddenAt: NOW.toISOString(),
      hiddenReason: 'spam',
    });
    expect(prisma.businessReview.findFirst.mock.calls[0][0].where).toEqual({
      id: 'rev-1',
      restaurantId: 'r-1',
    });
    expect(prisma.businessReview.update.mock.calls[0][0].data).toEqual({
      hiddenAt: NOW,
      hiddenReason: 'spam',
      hiddenBy: 'u-1',
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toEqual({
      restaurantId: 'r-1',
      userId: 'u-1',
      action: 'review.hidden',
      resource: 'business_review',
      resourceId: 'rev-1',
      details: { reason: 'spam' },
      ipAddress: '10.0.0.1',
      userAgent: 'jest',
    });
  });

  it("another business's review is a 404 (nothing written)", async () => {
    const { prisma, service } = setup({ existing: null });
    const err = await errorOf(
      service.hideVisit('r-2', 'rev-1', 'spam', actor, NOW),
    );
    expect(code(err)).toBe('REVIEW_NOT_FOUND');
    expect(prisma.businessReview.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('unhide clears the hide and audits the earlier reason', async () => {
    const { prisma, service } = setup({
      existing: { id: 'rev-1', hiddenAt: NOW, hiddenReason: 'abusive' },
    });
    await service.unhideVisit('r-1', 'rev-1', actor);
    expect(prisma.businessReview.update.mock.calls[0][0].data).toEqual({
      hiddenAt: null,
      hiddenReason: null,
      hiddenBy: null,
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      action: 'review.unhidden',
      details: { previousReason: 'abusive' },
    });
  });

  it('reply: cleaned text, audited by length only (never the words)', async () => {
    const { prisma, service } = setup({ existing: { id: 'rev-1' } });
    prisma.businessReview.update.mockResolvedValue({
      id: 'rev-1',
      reply: 'Thank you!',
      repliedAt: NOW,
    });
    await service.reply('r-1', 'rev-1', '  Thank you!‮ ', actor, NOW);
    expect(prisma.businessReview.update.mock.calls[0][0].data).toEqual({
      reply: 'Thank you!',
      repliedAt: NOW,
      repliedBy: 'u-1',
    });
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit.details).toEqual({ length: 10 });
    expect(JSON.stringify(audit)).not.toContain('Thank');
  });

  it('dish hide works the same way, scoped to the business', async () => {
    const { prisma, service } = setup();
    prisma.menuItemReview.findFirst.mockResolvedValue({
      id: 'mr-1',
      hiddenReason: null,
    });
    prisma.menuItemReview.update.mockResolvedValue({
      id: 'mr-1',
      hiddenAt: NOW,
      hiddenReason: 'off_topic',
    });
    await service.hideDish('r-1', 'mr-1', 'off_topic', actor, NOW);
    expect(prisma.menuItemReview.findFirst.mock.calls[0][0].where).toEqual({
      id: 'mr-1',
      restaurantId: 'r-1',
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      resource: 'menu_item_review',
      details: { reason: 'off_topic' },
    });
  });

  it('delivery ratings: scoped, filtered, per-driver reasons listed by name (no ranking)', async () => {
    const { prisma, service } = setup();
    prisma.deliveryFeedback.findMany
      .mockResolvedValueOnce([
        {
          id: 'f-1',
          orderId: 'o-1',
          driverId: 'd-2',
          thumbs: 'down',
          reasons: ['late', 'bogus'],
          createdAt: NOW,
          order: { orderNumber: 'ORD-1', dailyNumber: 3 },
        },
      ])
      .mockResolvedValueOnce([
        { driverId: 'd-2', thumbs: 'down', reasons: ['late', 'cold'] },
        { driverId: 'd-1', thumbs: 'up', reasons: [] },
        { driverId: 'd-2', thumbs: 'up', reasons: [] },
      ]);
    prisma.deliveryFeedback.count.mockResolvedValue(1);
    prisma.deliveryDriver.findMany.mockResolvedValue([
      { id: 'd-1', name: 'Zubin' },
      { id: 'd-2', name: 'Asif' },
    ]);
    const res = await service.deliveryFeedback('r-1', {
      thumbs: 'down',
      driverId: 'd-2',
    });
    expect(prisma.deliveryFeedback.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: 'r-1',
      driverId: 'd-2',
      thumbs: 'down',
    });
    expect(prisma.deliveryFeedback.findMany.mock.calls[1][0].where).toEqual({
      restaurantId: 'r-1',
      driverId: { not: null },
    });
    expect(prisma.deliveryDriver.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: 'r-1',
    });
    expect(res.items[0]).toMatchObject({
      driverName: 'Asif',
      reasons: ['late'],
    });
    expect(res.drivers.map((d) => d.name)).toEqual(['Asif', 'Zubin']);
    expect(res.drivers[0]).toMatchObject({
      count: 2,
      down: 1,
      reasons: { late: 1, cold: 1, spilled: 0, rude: 0, couldnt_find: 0 },
    });
    expect(res.drivers[0]).not.toHaveProperty('score');
    expect(res.drivers[0]).not.toHaveProperty('rank');
  });
});

describe('account (signed-in guest)', () => {
  it('lists only the caller’s reviews, with edit allowed inside 30 days', async () => {
    const { prisma, service } = setup();
    prisma.businessReview.findMany.mockResolvedValue([
      {
        ...reviewRow(),
        order: {
          orderNumber: 'ORD-1',
          createdAt: new Date(NOW.getTime() - 40 * DAY),
        },
        restaurant: {
          id: 'r-1',
          name: 'Apla Adda',
          slug: 'apla-adda',
          logo: null,
        },
      },
    ]);
    const res = await service.myReviews('ec-1', NOW);
    expect(prisma.businessReview.findMany.mock.calls[0][0].where).toEqual({
      endCustomerId: 'ec-1',
    });
    expect(res.reviews[0]).toMatchObject({
      canEdit: false,
      orderNumber: 'ORD-1',
    });
  });

  it("another guest's review is a 404", async () => {
    const { prisma, service } = setup({ existing: null });
    const err = await errorOf(
      service.updateMyReview('ec-2', 'rev-1', { rating: 1 }, NOW),
    );
    expect(code(err)).toBe('REVIEW_NOT_FOUND');
    expect(prisma.businessReview.findFirst.mock.calls[0][0].where).toEqual({
      id: 'rev-1',
      endCustomerId: 'ec-2',
    });
  });

  it('edit after the window closes is a 409', async () => {
    const { service } = setup({
      existing: {
        id: 'rev-1',
        restaurantId: 'r-1',
        orderId: 'o-1',
        order: { createdAt: new Date(NOW.getTime() - 31 * DAY) },
      },
    });
    const err = await errorOf(service.deleteMyReview('ec-1', 'rev-1', NOW));
    expect(code(err)).toBe('REVIEW_WINDOW_CLOSED');
  });
});

describe('platform restore', () => {
  it('clears the hide, audits the business and the platform in one transaction', async () => {
    const { prisma, service } = setup();
    prisma.businessReview.findUnique.mockResolvedValue({
      id: 'rev-1',
      restaurantId: 'r-9',
      hiddenReason: 'spam',
      hiddenAt: NOW,
    });
    const platform = jest.fn().mockResolvedValue({});
    await service.adminRestore(
      'visit',
      'rev-1',
      { userId: 'admin-1' },
      platform,
    );
    expect(prisma.businessReview.updateMany).toHaveBeenCalledWith({
      where: { id: 'rev-1', restaurantId: 'r-9' },
      data: { hiddenAt: null, hiddenReason: null, hiddenBy: null },
    });
    expect(prisma.auditLog.create.mock.calls[0][0].data).toMatchObject({
      restaurantId: 'r-9',
      action: 'review.restored_by_platform',
      details: { previousReason: 'spam' },
    });
    expect(platform).toHaveBeenCalledWith(prisma, 'r-9', 'spam');
  });

  it('a review that is not hidden is a 404', async () => {
    const { prisma, service } = setup();
    prisma.menuItemReview.findUnique.mockResolvedValue({
      id: 'mr-1',
      restaurantId: 'r-1',
      hiddenReason: null,
      hiddenAt: null,
    });
    const err = await errorOf(
      service.adminRestore('dish', 'mr-1', { userId: 'a' }, jest.fn()),
    );
    expect(code(err)).toBe('REVIEW_NOT_FOUND');
  });

  it('the hidden list merges both kinds newest hide first, with filters', async () => {
    const { prisma, service } = setup();
    const biz = { id: 'r-1', name: 'A', slug: 'a', logo: null };
    prisma.businessReview.findMany.mockResolvedValue([
      {
        id: 'rev-1',
        rating: 1,
        text: 'x',
        hiddenAt: new Date(NOW.getTime() - 1000),
        hiddenReason: 'spam',
        hiddenBy: 'u-1',
        createdAt: NOW,
        restaurant: biz,
      },
    ]);
    prisma.businessReview.count.mockResolvedValue(1);
    prisma.menuItemReview.findMany.mockResolvedValue([
      {
        id: 'mr-1',
        rating: 5,
        comment: null,
        hiddenAt: NOW,
        hiddenReason: 'off_topic',
        hiddenBy: 'u-2',
        createdAt: NOW,
        restaurant: biz,
      },
    ]);
    prisma.menuItemReview.count.mockResolvedValue(1);
    const res = await service.adminHidden({
      reason: 'spam',
      businessId: 'r-1',
    });
    expect(prisma.businessReview.findMany.mock.calls[0][0].where).toEqual({
      hiddenAt: { not: null },
      restaurantId: 'r-1',
      hiddenReason: 'spam',
    });
    expect(res.total).toBe(2);
    expect(res.items.map((i) => [i.kind, i.id])).toEqual([
      ['dish', 'mr-1'],
      ['visit', 'rev-1'],
    ]);
  });

  it('QA-8 P3-10: lists reviews a business un-hid, from its audit rows, with the review as it is now', async () => {
    const { prisma, service } = setup();
    prisma.auditLog.count = jest.fn().mockResolvedValue(2);
    prisma.auditLog.findMany = jest.fn().mockResolvedValue([
      {
        id: 'al-2',
        restaurantId: 'r-1',
        userId: 'owner-1',
        resource: 'business_review',
        resourceId: 'rev-1',
        details: { previousReason: 'spam' },
        createdAt: NOW,
      },
      {
        id: 'al-1',
        restaurantId: 'r-1',
        userId: 'owner-1',
        resource: 'business_review',
        resourceId: 'rev-other-tenant',
        details: {},
        createdAt: NOW,
      },
    ]);
    prisma.businessReview.findMany.mockResolvedValue([
      {
        id: 'rev-1',
        restaurantId: 'r-1',
        rating: 5,
        hiddenAt: null,
        text: 'Lovely',
      },
      {
        id: 'rev-other-tenant',
        restaurantId: 'r-2',
        rating: 1,
        hiddenAt: null,
        text: 'x',
      },
    ]);
    prisma.restaurant.findMany = jest
      .fn()
      .mockResolvedValue([{ id: 'r-1', name: 'A', slug: 'a', logo: null }]);
    const res = await service.adminRestoredByBusiness(
      { businessId: 'r-1' },
      NOW,
    );
    expect(prisma.auditLog.findMany.mock.calls[0][0].where).toMatchObject({
      action: 'review.unhidden',
      restaurantId: 'r-1',
    });
    expect(res.total).toBe(2);
    expect(res.items[0]).toMatchObject({
      id: 'rev-1',
      kind: 'visit',
      rating: 5,
      text: 'Lovely',
      previousReason: 'spam',
      restoredBy: 'owner-1',
      hiddenNow: false,
      business: { id: 'r-1', name: 'A' },
    });
    // Never joined across tenants.
    expect(res.items[1]).toMatchObject({ id: null, rating: null, text: null });
  });
});

/** Pricing v3 §3.4: guests see no reviews without `reviews`; never plan language. */
describe('pricing v3 P4: the reviews plan gate', () => {
  const mockedAccess = jest.mocked(loadGuestFeatureState);
  const FREE = freeGuestAccess();
  afterEach(() => {
    mockedAccess.mockReset();
    mockedAccess.mockImplementation(() =>
      Promise.resolve(grantedGuestAccess()),
    );
  });

  it('Free: a tracker review is refused 404 REVIEWS_UNAVAILABLE, nothing written', async () => {
    mockedAccess.mockResolvedValue(FREE);
    const { prisma, service } = setup();
    const err = await errorOf(
      service.submitTrackerReview('tok', { rating: 5 }, {}, NOW),
    );
    expect(code(err)).toBe('REVIEWS_UNAVAILABLE');
    expect(JSON.stringify(err.getResponse())).not.toMatch(/plan|tier|upgrade/i);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    // Keyed on the order's business.
    expect(mockedAccess).toHaveBeenCalledWith(undefined, prisma, 'r-1');
  });

  it('Free: the tracker sheet says it can not be reviewed (no sheet)', async () => {
    mockedAccess.mockResolvedValue(FREE);
    const { service } = setup();
    const res = await service.trackerState('tok', NOW);
    expect(res.canReview).toBe(false);
  });

  it('Free: the public list answers as private; the rows are not read', async () => {
    mockedAccess.mockResolvedValue(FREE);
    const { prisma, service } = setup({
      business: {
        id: 'r-1',
        settings: { storefront: { reviews: { public: true } } },
      },
    });
    await expect(service.publicList('apla-adda', {})).resolves.toEqual({
      public: false,
      summary: null,
      total: 0,
      reviews: [],
    });
    expect(prisma.businessReview.findMany).not.toHaveBeenCalled();
  });

  it('Free: editing one’s review is refused; deleting it always works', async () => {
    mockedAccess.mockResolvedValue(FREE);
    const { service } = setup({
      existing: {
        ...reviewRow(),
        id: 'rev-1',
        restaurantId: 'r-1',
        orderId: 'o-1',
        order: { createdAt: new Date(NOW.getTime() - 2 * DAY) },
        restaurant: { name: 'Apla Adda' },
      },
    });
    const err = await errorOf(
      service.updateMyReview('ec-1', 'rev-1', { rating: 4 }, NOW),
    );
    expect(code(err)).toBe('REVIEWS_UNAVAILABLE');
    await expect(service.deleteTrackerReview('tok', NOW)).resolves.toEqual({
      deleted: true,
    });
  });

  it('a grandfather grant keeps reviews open on Free', async () => {
    mockedAccess.mockResolvedValue({ ...FREE, grants: ['reviews'] });
    const { service } = setup();
    await expect(
      service.submitTrackerReview('tok', { rating: 5 }, {}, NOW),
    ).resolves.toBeDefined();
  });
});
