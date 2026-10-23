/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/unbound-method -- jest mocks, call args and decorator metadata are untyped */
import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { BusinessReviewService } from './business-review.service';
import { ReviewController } from './review.controller';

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
 * CX10 review follow-ups:
 * - guest review writes are counted per review + guest device (with the IP
 *   in the key), 1 per 5 s and 3 a minute, under a 60-a-minute per-IP
 *   ceiling, so two diners on one Wi-Fi never spend each other's budget;
 * - an edit that un-taps a dish (`thumbs: null`) deletes that dish's thumbs
 *   row inside the review transaction, tenant-scoped.
 */

type Tracker = (req: unknown) => Promise<string>;
const meta = (h: object, k: string): unknown => Reflect.getMetadata(k, h);
const DEV_E = 'e'.repeat(20);
const DEV_F = 'f'.repeat(20);

describe('guest review write throttles', () => {
  const trackerRoutes = [
    'submitTrackerReview',
    'deleteTrackerReview',
    'submitFeedback',
  ] as const;
  const accountRoutes = ['updateMyVisitReview', 'deleteMyVisitReview'] as const;

  function assertTiers(h: object) {
    expect(meta(h, 'THROTTLER:LIMITshort')).toBe(1);
    expect(meta(h, 'THROTTLER:TTLshort')).toBe(5000);
    expect(meta(h, 'THROTTLER:LIMITmedium')).toBe(3);
    expect(meta(h, 'THROTTLER:TTLmedium')).toBe(60000);
    expect(meta(h, 'THROTTLER:LIMITlong')).toBe(60);
    expect(meta(h, 'THROTTLER:TTLlong')).toBe(60000);
    // the long tier is the per-IP ceiling: the default (IP) tracker
    expect(meta(h, 'THROTTLER:TRACKERlong')).toBeUndefined();
  }

  it.each(trackerRoutes)(
    '%s: 1/5 s + 3/min per tracking token + device, 60/min per IP',
    async (route) => {
      const h = ReviewController.prototype[route];
      assertTiers(h);
      for (const tier of ['short', 'medium']) {
        const tracker = meta(h, `THROTTLER:TRACKER${tier}`) as Tracker;
        expect(typeof tracker).toBe('function');
        await expect(
          tracker({
            ip: '9.9.9.9',
            params: { trackingToken: 'TOK' },
            headers: { 'x-device-id': DEV_E },
          }),
        ).resolves.toBe(`9.9.9.9|trackingToken:tok|guest:${DEV_E}`);
      }
    },
  );

  it.each(trackerRoutes)(
    '%s: two guests on one IP with different tokens get different keys',
    async (route) => {
      const tracker = meta(
        ReviewController.prototype[route],
        'THROTTLER:TRACKERshort',
      ) as Tracker;
      const a = await tracker({
        ip: '9.9.9.9',
        params: { trackingToken: 'TOK-A' },
        headers: { 'x-device-id': DEV_E },
      });
      const b = await tracker({
        ip: '9.9.9.9',
        params: { trackingToken: 'TOK-B' },
        headers: { 'x-device-id': DEV_F },
      });
      expect(a).not.toBe(b);
      // same token, different devices (two diners at one table): separate too
      const c = await tracker({
        ip: '9.9.9.9',
        params: { trackingToken: 'TOK-A' },
        headers: { 'x-device-id': DEV_F },
      });
      expect(c).not.toBe(a);
    },
  );

  it.each(accountRoutes)(
    '%s: same tiers keyed on the review :id + device',
    async (route) => {
      const h = ReviewController.prototype[route];
      assertTiers(h);
      const tracker = meta(h, 'THROTTLER:TRACKERshort') as Tracker;
      await expect(
        tracker({
          ip: '9.9.9.9',
          params: { id: 'REV-1' },
          headers: { 'x-device-id': DEV_E },
        }),
      ).resolves.toBe(`9.9.9.9|id:rev-1|guest:${DEV_E}`);
      const other = await tracker({
        ip: '9.9.9.9',
        params: { id: 'REV-2' },
        headers: { 'x-device-id': DEV_E },
      });
      expect(other).not.toBe(`9.9.9.9|id:rev-1|guest:${DEV_E}`);
      expect(meta(h, 'THROTTLER:TRACKERmedium')).toBe(tracker);
    },
  );

  it('without a device id the key falls back to IP + token', async () => {
    const tracker = meta(
      ReviewController.prototype.submitTrackerReview,
      'THROTTLER:TRACKERshort',
    ) as Tracker;
    await expect(
      tracker({ ip: '9.9.9.9', params: { trackingToken: 'TOK' }, headers: {} }),
    ).resolves.toBe('9.9.9.9|trackingToken:tok');
  });
});

// ── submitTrackerReview: thumbs: null deletes the dish's row ──

const NOW = new Date('2026-10-22T12:00:00Z');
const DAY = 86_400_000;

function setup() {
  const order = {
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
    items: [
      { menuItemId: 'm-naan', name: 'Butter naan' },
      { menuItemId: 'm-dal', name: 'Dal makhani' },
    ],
    customer: { endCustomerId: 'ec-1' },
  };
  const review = {
    id: 'rev-1',
    rating: 4,
    text: null,
    visibility: 'private',
    displayName: null,
    createdAt: NOW,
    editedAt: NOW,
    reply: null,
    repliedAt: null,
    hiddenAt: null,
  };
  const tx = {
    businessReview: {
      findFirst: jest.fn().mockResolvedValue({ id: 'rev-1' }),
      update: jest.fn().mockResolvedValue(review),
      create: jest.fn().mockResolvedValue(review),
    },
    menuItemReview: {
      // an existing thumbs row for every dish
      findFirst: jest.fn(({ where }: any) =>
        Promise.resolve({ id: `mir-${where.menuItemId}` }),
      ),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    deliveryFeedback: { upsert: jest.fn() },
  };
  const prisma: any = {
    order: { findUnique: jest.fn().mockResolvedValue(order) },
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        status: 'active',
        name: 'Apla Adda',
        slug: 'apla-adda',
        settings: {},
      }),
    },
    endCustomer: { findMany: jest.fn().mockResolvedValue([]) },
    businessUser: { count: jest.fn().mockResolvedValue(0) },
    delivery: { findFirst: jest.fn().mockResolvedValue(null) },
    menuItemReview: {
      deleteMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  return { service: new BusinessReviewService(prisma), prisma, tx };
}

describe('submitTrackerReview: un-tapping a dish (thumbs: null)', () => {
  it('deletes that dish’s thumbs row in the transaction, tenant-scoped; no create/update for it', async () => {
    const { service, tx, prisma } = setup();
    const res = await service.submitTrackerReview(
      'tok',
      {
        rating: 4,
        dishes: [
          { menuItemId: 'm-naan', thumbs: null },
          { menuItemId: 'm-dal', thumbs: 'up' },
        ],
      } as any,
      {},
      NOW,
    );
    expect(tx.menuItemReview.deleteMany).toHaveBeenCalledTimes(1);
    expect(tx.menuItemReview.deleteMany).toHaveBeenCalledWith({
      where: {
        restaurantId: 'r-1',
        orderId: 'o-1',
        menuItemId: 'm-naan',
        kind: 'thumbs',
      },
    });
    // the naan row is neither looked up for an update nor created
    const touched = [
      ...tx.menuItemReview.findFirst.mock.calls.map(
        (c: any[]) => c[0].where.menuItemId,
      ),
      ...tx.menuItemReview.create.mock.calls.map(
        (c: any[]) => c[0].data.menuItemId,
      ),
    ];
    expect(touched).not.toContain('m-naan');
    expect(tx.menuItemReview.update).toHaveBeenCalledTimes(1);
    expect(tx.menuItemReview.update.mock.calls[0][0].where).toEqual({
      id: 'mir-m-dal',
    });
    expect(tx.menuItemReview.create).not.toHaveBeenCalled();
    // counts only the dishes still rated
    expect(res.dishes).toBe(1);
    // nothing went around the transaction
    expect(prisma.menuItemReview.deleteMany).not.toHaveBeenCalled();
  });

  it('all dishes un-tapped → dishes 0, one delete per dish', async () => {
    const { service, tx } = setup();
    const res = await service.submitTrackerReview(
      'tok',
      {
        rating: 5,
        dishes: [
          { menuItemId: 'm-naan', thumbs: null },
          { menuItemId: 'm-dal', thumbs: null },
        ],
      },
      {},
      NOW,
    );
    expect(res.dishes).toBe(0);
    expect(tx.menuItemReview.deleteMany).toHaveBeenCalledTimes(2);
    expect(tx.menuItemReview.update).not.toHaveBeenCalled();
  });

  it('a null for a dish not on the order is still refused', async () => {
    const { service, prisma } = setup();
    await expect(
      service.submitTrackerReview(
        'tok',
        { rating: 5, dishes: [{ menuItemId: 'm-other', thumbs: null }] } as any,
        {},
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'REVIEW_DISH_NOT_IN_ORDER' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
