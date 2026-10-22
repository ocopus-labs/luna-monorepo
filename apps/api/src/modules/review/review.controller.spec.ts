jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { REVIEW_MANAGE_ROLES, ReviewController } from './review.controller';

/**
 * CX8 route contract: every staff reviews route is MANAGER+ (CX9: STAFF has
 * no nav entry and the API denies them; ACCOUNTANT too), every guest route is
 * public with its own throttle, and no guest-facing code reads a delivery
 * rating.
 */

type Handler = (...args: unknown[]) => unknown;

const proto = ReviewController.prototype as unknown as Record<string, Handler>;
const routes = Object.getOwnPropertyNames(ReviewController.prototype)
  .filter((k) => k !== 'constructor')
  .map((k) => ({
    name: k,
    handler: proto[k],
    path: Reflect.getMetadata(PATH_METADATA, proto[k]) as string,
    method: Reflect.getMetadata(METHOD_METADATA, proto[k]) as number,
  }))
  .filter((r) => typeof r.path === 'string');

describe('ReviewController role floors', () => {
  const staff = routes.filter((r) => r.path.startsWith('business/'));

  it('has the staff routes CX8 promises', () => {
    expect(staff.map((r) => r.path).sort()).toEqual(
      [
        'business/:businessId/reviews',
        'business/:businessId/reviews/delivery',
        'business/:businessId/reviews/dishes/:reviewId/hide',
        'business/:businessId/reviews/dishes/:reviewId/unhide',
        'business/:businessId/reviews/summary',
        'business/:businessId/reviews/visits',
        'business/:businessId/reviews/visits/:reviewId/hide',
        'business/:businessId/reviews/visits/:reviewId/reply',
        'business/:businessId/reviews/visits/:reviewId/reply',
        'business/:businessId/reviews/visits/:reviewId/unhide',
      ].sort(),
    );
  });

  it.each(staff.map((r) => [r.name, r] as const))(
    '%s is MANAGER+ only (never STAFF or ACCOUNTANT)',
    (_, r) => {
      const roles = Reflect.getMetadata(BUSINESS_ROLES_KEY, r.handler) as
        string[] | undefined;
      expect(roles).toEqual([...REVIEW_MANAGE_ROLES]);
      expect(roles).not.toContain(USER_ROLES.STAFF);
      expect(roles).not.toContain('ACCOUNTANT');
      expect(Reflect.getMetadata('PUBLIC', r.handler)).not.toBe(true);
    },
  );

  it('there is no staff DELETE of a review (hide with a reason instead)', () => {
    const deletes = staff.filter((r) => r.method === 3 /* DELETE */);
    expect(deletes.map((r) => r.path)).toEqual([
      'business/:businessId/reviews/visits/:reviewId/reply',
    ]);
  });

  it('guest routes are public and throttled', () => {
    const guest = routes.filter((r) => r.path.startsWith('public/'));
    expect(guest.length).toBeGreaterThanOrEqual(5);
    for (const r of guest) {
      expect([r.path, Reflect.getMetadata('PUBLIC', r.handler)]).toEqual([
        r.path,
        true,
      ]);
      expect(
        Reflect.getMetadata('THROTTLER:LIMITshort', r.handler),
      ).toBeDefined();
    }
  });

  it('tracker writes are 1 per 5 s and 3 a minute (plan §12.2)', () => {
    for (const name of [
      'submitTrackerReview',
      'deleteTrackerReview',
      'submitFeedback',
    ]) {
      const h = proto[name];
      expect([
        name,
        Reflect.getMetadata('THROTTLER:LIMITshort', h),
        Reflect.getMetadata('THROTTLER:TTLshort', h),
        Reflect.getMetadata('THROTTLER:LIMITmedium', h),
      ]).toEqual([name, 1, 5000, 3]);
    }
  });
});

describe('delivery ratings never reach a public payload', () => {
  const root = join(__dirname, '..', '..');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return files(p);
      return p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
    });

  it('no guest-facing module or helper reads delivery_feedback', () => {
    const guestFacing = [
      join(root, 'modules', 'customer-order'),
      join(root, 'modules', 'storefront'),
      join(root, 'lib', 'reviews'),
      join(root, 'lib', 'storefront'),
    ].flatMap(files);
    const leaks = guestFacing.filter((f) =>
      /deliveryFeedback|delivery_feedback/.test(readFileSync(f, 'utf8')),
    );
    expect(leaks).toEqual([]);
  });

  it('the public delivery tracker and rider page never read it', () => {
    const delivery = files(join(root, 'modules', 'delivery'));
    const leaks = delivery.filter((f) =>
      /deliveryFeedback\.|delivery_feedback/.test(readFileSync(f, 'utf8')),
    );
    expect(leaks).toEqual([]);
  });
});

describe('public dish reviews follow the owner (CX9)', () => {
  it('answers nothing while reviews or dish ratings are private', async () => {
    const reviews = {
      getRestaurantIdBySlug: jest.fn().mockResolvedValue('r-1'),
      dishReviewsPublic: jest.fn().mockResolvedValue(false),
      listItemReviews: jest.fn(),
    };
    const ctrl = new ReviewController(reviews as never, {} as never);
    await expect(ctrl.itemReviews('kesar', 'm-1')).resolves.toEqual({
      avgRating: null,
      reviewCount: 0,
      reviews: [],
    });
    expect(reviews.listItemReviews).not.toHaveBeenCalled();
    reviews.dishReviewsPublic.mockResolvedValue(true);
    reviews.listItemReviews.mockResolvedValue({ reviews: [] });
    await ctrl.itemReviews('kesar', 'm-1');
    expect(reviews.listItemReviews).toHaveBeenCalledWith('r-1', 'm-1');
  });
});
