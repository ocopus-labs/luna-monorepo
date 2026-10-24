// CX8 reviews against a REAL database (pos_test): what the unit specs can
// only simulate.
//
// 1. The orders.feedback → business_reviews backfill: private, source
//    `backfill`, the guest's account and the time they sent it; a second run
//    inserts nothing (idempotent); a bad rating is left alone.
// 2. The tracker write: one review per order (a re-send edits), one thumbs
//    row per dish per order (the partial unique index), the private delivery
//    rating; the public list shows only public, not hidden reviews and never
//    a delivery rating.
// 3. Retention: reviews older than 3 years and delivery ratings older than 2
//    years are deleted; newer ones stay.
// 4. Driver deactivation revokes the live rider link on the row.
// 0. Pricing v3 P4 (#270): `reviews` is a STARTER+ plan feature with its own
//    toggle. A Free business (no subscription row) with the toggle on is
//    refused REVIEWS_UNAVAILABLE and nothing is written; the rest runs with a
//    `grandfather` grant for `reviews`.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/reviews-cx8.e2e-spec.ts
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { BusinessReviewService } from 'src/modules/review/business-review.service';
import { DeliveryService } from 'src/modules/delivery/delivery.service';
import { backfillBusinessReviews } from 'src/lib/reviews/review-backfill';
import {
  sweepDeliveryFeedback,
  sweepGuestReviews,
} from 'src/modules/retention/retention-sweeps';
import { hashRiderToken } from 'src/modules/delivery/delivery-tracking-rules';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('CX8 reviews on pos_test', () => {
  let prisma: PrismaService;
  let reviews: BusinessReviewService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const endCustomerId = randomUUID();
  const customerId = randomUUID();
  const driverId = randomUUID();
  const ids = {
    fb1: randomUUID(),
    fb2: randomUUID(),
    fbBad: randomUUID(),
    tracker: randomUUID(),
    delivery: randomUUID(),
  };
  const tokens = { tracker: randomUUID(), delivery: randomUUID() };
  const opts = { dryRun: false, batchSize: 100, maxBatches: 50 };

  const order = (id: string, extra: Record<string, unknown> = {}) =>
    prisma.order.create({
      data: {
        id,
        orderNumber: `RV-${run}-${id.slice(0, 6)}`,
        businessId,
        orderType: 'takeaway',
        status: 'completed',
        customerInfo: {},
        items: [
          { menuItemId: 'm-naan', name: 'Butter naan', quantity: 2 },
          { menuItemId: 'm-dal', name: 'Dal makhani', quantity: 1 },
        ],
        pricing: { total: 300 },
        timestamps: {},
        actualCompletionTime: new Date(),
        ...extra,
      },
    });

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    reviews = new BusinessReviewService(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `rv-${run}@example.test`, name: 'Owner' },
    });
    await prisma.business.create({
      data: {
        id: businessId,
        name: `Reviews ${run}`,
        slug: `reviews-${run}`,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {
          storefront: {
            reviews: { public: true, dishReviews: true },
            social: { googleReviews: 'https://g.page/r/abc123/review' },
          },
        },
        // `reviews` is its own toggle; the plan grant comes in test 0.
        enabledFeatures: ['delivery', 'reviews'],
      },
    });
    await prisma.endCustomer.create({
      data: { id: endCustomerId, email: `guest-${run}@example.test` },
    });
    await prisma.customer.create({
      data: {
        id: customerId,
        businessId,
        endCustomerId,
        // Ciphertext in real rows; a placeholder is enough for the join.
        name: 'REDACTED',
        phone: 'REDACTED',
        createdBy: ownerId,
      },
    });
    await prisma.deliveryDriver.create({
      data: {
        id: driverId,
        businessId,
        name: 'Ravi',
        phone: '+919811111111',
        status: 'busy',
      },
    });
    await order(ids.fb1, {
      customerId,
      feedback: {
        rating: 2,
        comment: '  Too salty  ',
        submittedAt: '2026-10-01T10:00:00.000Z',
      },
    });
    await order(ids.fb2, { feedback: { rating: 5 } });
    await order(ids.fbBad, { feedback: { rating: 4.5, comment: 'x' } });
    await order(ids.tracker, { trackingToken: tokens.tracker });
    await order(ids.delivery, {
      orderType: 'delivery',
      trackingToken: tokens.delivery,
    });
    await prisma.delivery.create({
      data: {
        businessId,
        orderId: ids.delivery,
        driverId,
        status: 'in_transit',
        customerPhone: 'REDACTED',
        customerAddress: 'REDACTED',
        deliveryFee: 40,
        trackingToken: `dt-${run}`,
        riderToken: hashRiderToken(`Rider_Token-${run}x`),
        riderTokenExpiresAt: new Date(Date.now() + 3_600_000),
        riderLat: 18.5255,
        riderLng: 73.8455,
        riderLocatedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.businessFeatureGrant.deleteMany({ where: { businessId } });
    await prisma.deliveryFeedback.deleteMany({
      where: { businessId },
    });
    await prisma.menuItemReview.deleteMany({
      where: { businessId },
    });
    await prisma.businessReview.deleteMany({
      where: { businessId },
    });
    await prisma.delivery.deleteMany({ where: { businessId } });
    await prisma.deliveryDriver.deleteMany({
      where: { businessId },
    });
    await prisma.order.deleteMany({ where: { businessId } });
    await prisma.customer.deleteMany({ where: { businessId } });
    await prisma.endCustomer.deleteMany({ where: { id: endCustomerId } });
    await deleteTestAuditRows(prisma, [businessId]);
    await prisma.business.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('backfill: private, source backfill, account and time kept; idempotent', async () => {
    const first = await backfillBusinessReviews(prisma, { batchSize: 1 });
    expect(first.inserted).toBeGreaterThanOrEqual(2);
    const rows = await prisma.businessReview.findMany({
      where: { businessId },
      orderBy: { rating: 'asc' },
    });
    expect(rows.map((r) => [r.orderId, r.rating])).toEqual([
      [ids.fb1, 2],
      [ids.fb2, 5],
    ]);
    expect(rows[0]).toMatchObject({
      text: 'Too salty',
      visibility: 'private',
      source: 'backfill',
      endCustomerId,
    });
    expect(rows[0].createdAt.toISOString()).toBe('2026-10-01T10:00:00.000Z');
    expect(rows[1]).toMatchObject({ text: null, endCustomerId: null });

    const second = await backfillBusinessReviews(prisma, { batchSize: 1 });
    expect(second.inserted).toBe(0);
    expect(
      await prisma.businessReview.count({
        where: { businessId },
      }),
    ).toBe(2);
    // A move: the JSON it copied is cleared (so a deleted review can't come
    // back on a re-run); a rating it couldn't copy keeps its JSON.
    const after = await prisma.order.findMany({
      where: { id: { in: [ids.fb1, ids.fb2, ids.fbBad] } },
      select: { id: true, feedback: true },
    });
    const fb = Object.fromEntries(after.map((r) => [r.id, r.feedback]));
    expect(fb[ids.fb1]).toBeNull();
    expect(fb[ids.fb2]).toBeNull();
    expect(fb[ids.fbBad]).toMatchObject({ rating: 4.5 });
  });

  it('a Free business is refused tracker reviews (plan gate), then a grant opens them', async () => {
    await expect(
      reviews.submitTrackerReview(tokens.tracker, { rating: 3 }),
    ).rejects.toMatchObject({ response: { code: 'REVIEWS_UNAVAILABLE' } });
    expect(
      await prisma.businessReview.count({
        where: { businessId, orderId: ids.tracker },
      }),
    ).toBe(0);
    await prisma.businessFeatureGrant.create({
      data: {
        businessId,
        slug: 'reviews',
        source: 'grandfather',
        expiresAt: new Date(Date.now() + 90 * 86_400_000),
        createdBy: 'test:cx8',
      },
    });
  });

  it('tracker: one review per order and one thumbs row per dish per order', async () => {
    const res = await reviews.submitTrackerReview(tokens.tracker, {
      rating: 1,
      text: 'Cold and late',
      visibility: 'public',
      displayName: 'Asha K.',
      dishes: [
        { menuItemId: 'm-naan', thumbs: 'down' },
        { menuItemId: 'm-dal', thumbs: 'up' },
      ],
    });
    expect(res.googleReviewUrl).toBe('https://g.page/r/abc123/review');
    await reviews.submitTrackerReview(tokens.tracker, {
      rating: 2,
      visibility: 'public',
      dishes: [{ menuItemId: 'm-naan', thumbs: 'up' }],
    });
    const visit = await prisma.businessReview.findMany({
      where: { businessId, orderId: ids.tracker },
    });
    expect(visit).toHaveLength(1);
    expect(visit[0]).toMatchObject({ rating: 2, visibility: 'public' });
    expect(visit[0].editedAt).not.toBeNull();
    const thumbs = await prisma.menuItemReview.findMany({
      where: { businessId, orderId: ids.tracker },
      orderBy: { menuItemId: 'asc' },
    });
    expect(thumbs.map((t) => [t.menuItemId, t.kind, t.rating])).toEqual([
      ['m-dal', 'thumbs', 5],
      ['m-naan', 'thumbs', 5],
    ]);
    expect(thumbs.every((t) => t.endCustomerId === null)).toBe(true);
  });

  it('the partial unique index refuses a second thumbs row for a dish on an order', async () => {
    // The row it collides with must exist, or the insert passes vacuously.
    expect(
      await prisma.menuItemReview.count({
        where: { orderId: ids.tracker, menuItemId: 'm-dal', kind: 'thumbs' },
      }),
    ).toBe(1);
    await expect(
      prisma.menuItemReview.create({
        data: {
          businessId,
          orderId: ids.tracker,
          menuItemId: 'm-dal',
          kind: 'thumbs',
          rating: 1,
        },
      }),
    ).rejects.toThrow();
  });

  it('delivery rating is stored privately and never appears publicly', async () => {
    await reviews.submitTrackerReview(tokens.delivery, {
      rating: 4,
      visibility: 'public',
      text: 'Food was good',
      delivery: { thumbs: 'down', reasons: ['late', 'spilled'] },
    });
    const fb = await prisma.deliveryFeedback.findUniqueOrThrow({
      where: { orderId: ids.delivery },
    });
    expect(fb).toMatchObject({
      businessId,
      driverId,
      thumbs: 'down',
      reasons: ['late', 'spilled'],
    });
    const pub = await reviews.publicList(`reviews-${run}`, {});
    expect(pub.public).toBe(true);
    // Public only: the two backfilled private ones are not listed.
    expect(pub.reviews.map((r) => r.rating).sort()).toEqual([2, 4]);
    const state = await reviews.trackerState(tokens.delivery);
    for (const payload of [pub, state]) {
      const json = JSON.stringify(payload);
      expect(json).not.toMatch(/spilled|"late"|driverId|deliveryId/);
    }
    expect(state.delivery).toEqual({ asked: true, submitted: true });
  });

  it('a hidden review leaves the public list and its summary', async () => {
    const [visit] = await prisma.businessReview.findMany({
      where: { businessId, orderId: ids.delivery },
    });
    await reviews.hideVisit(businessId, visit.id, 'off_topic', {
      userId: ownerId,
    });
    const pub = await reviews.publicList(`reviews-${run}`, {});
    expect(pub.reviews.map((r) => r.id)).not.toContain(visit.id);
    const audit = await prisma.auditLog.findFirst({
      where: { businessId, action: 'review.hidden' },
    });
    expect(audit?.details).toEqual({ reason: 'off_topic' });
  });

  it('retention: old reviews and delivery ratings go, recent ones stay', async () => {
    const old = new Date('2020-01-01T00:00:00Z');
    await prisma.$executeRaw`UPDATE "business_reviews" SET "created_at" = ${old}, "edited_at" = NULL
      WHERE "business_id" = ${businessId} AND "order_id" = ${ids.fb2}`;
    await prisma.$executeRaw`UPDATE "delivery_feedback" SET "created_at" = ${old}
      WHERE "business_id" = ${businessId}`;
    const before = await prisma.businessReview.count({
      where: { businessId },
    });
    const r = await sweepGuestReviews(prisma, new Date(), opts);
    expect(r.affected).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.businessReview.count({
        where: { businessId },
      }),
    ).toBe(before - 1);
    const f = await sweepDeliveryFeedback(prisma, new Date(), opts);
    expect(f.affected).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.deliveryFeedback.count({
        where: { businessId },
      }),
    ).toBe(0);
    // A second run finds nothing more of ours.
    const again = await sweepGuestReviews(prisma, new Date(), opts);
    expect(again.affected).toBe(0);
  });

  it('deactivating the driver expires the live rider link and clears the point', async () => {
    const service = new DeliveryService(prisma);
    await service.updateDriver(businessId, driverId, { isActive: false });
    const row = await prisma.delivery.findUniqueOrThrow({
      where: { orderId: ids.delivery },
    });
    expect(row.riderTokenExpiresAt!.getTime()).toBeLessThanOrEqual(Date.now());
    expect([row.riderLat, row.riderLng, row.riderLocatedAt]).toEqual([
      null,
      null,
      null,
    ]);
    await expect(
      service.riderJob(`Rider_Token-${run}x`, new Date(Date.now() + 1000)),
    ).rejects.toMatchObject({ status: 410 });
  });
});
