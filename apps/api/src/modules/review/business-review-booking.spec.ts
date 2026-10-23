/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- hand-built mocks */
import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
import { BusinessReviewService } from './business-review.service';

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

/*
 * CX11: a review of an online booking follows the order review rules: no
 * gating (stored as given, private by default), once seated, 30 days from
 * the slot, one per booking (a re-send edits), the author can delete it.
 * The account and staff lists show it without an order; deleting one never
 * touches dish thumbs or delivery ratings (which have no booking).
 */

const BIZ = 'biz-1';
const TOKEN = 'c'.repeat(32);
const STARTS = new Date('2026-10-24T14:30:00Z');
const LATER = new Date('2026-10-25T10:00:00Z');

function setup(over: { booking?: any; existing?: any } = {}) {
  const booking =
    over.booking === undefined
      ? {
          id: 'res-1',
          restaurantId: BIZ,
          status: 'completed',
          source: 'online',
          startsAt: STARTS,
          createdAt: new Date('2026-10-20T00:00:00Z'),
          endCustomerId: 'ec-1',
        }
      : over.booking;
  const own = (data: any) => ({
    id: 'rev-1',
    rating: data.rating,
    text: data.text ?? null,
    visibility: data.visibility,
    displayName: data.displayName ?? null,
    createdAt: LATER,
    editedAt: data.editedAt ?? null,
    reply: null,
    repliedAt: null,
    hiddenAt: null,
  });
  const prisma: any = {
    reservation: { findUnique: jest.fn(async () => booking) },
    restaurant: {
      findUnique: jest.fn(async () => ({ status: 'active', settings: {} })),
    },
    endCustomer: { findMany: jest.fn(async () => []) },
    businessUser: { count: jest.fn(async () => 0) },
    businessReview: {
      findFirst: jest.fn(async () => over.existing ?? null),
      create: jest.fn(async ({ data }: any) => own(data)),
      update: jest.fn(async ({ data }: any) => own(data)),
      deleteMany: jest.fn(async () => ({ count: 1 })),
      findMany: jest.fn(async () => []),
    },
    menuItemReview: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    deliveryFeedback: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    $executeRaw: jest.fn(async () => 0),
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
  };
  return { prisma, service: new BusinessReviewService(prisma) };
}

describe('booking reviews (CX11)', () => {
  it('not before the party was seated', async () => {
    const { service, prisma } = setup({
      booking: {
        id: 'res-1',
        restaurantId: BIZ,
        status: 'confirmed',
        source: 'online',
        startsAt: STARTS,
        createdAt: STARTS,
        endCustomerId: 'ec-1',
      },
    });
    await expect(
      service.submitBookingReview(TOKEN, { rating: 5 }, {}, LATER),
    ).rejects.toMatchObject({
      response: { code: 'REVIEW_NOT_ELIGIBLE' },
    });
    expect(prisma.businessReview.create).not.toHaveBeenCalled();
  });

  it('closes 30 days after the slot', async () => {
    const { service } = setup();
    const late = new Date(STARTS.getTime() + 30 * 86_400_000);
    await expect(
      service.submitBookingReview(TOKEN, { rating: 5 }, {}, late),
    ).rejects.toMatchObject({
      response: { code: 'REVIEW_WINDOW_CLOSED' },
    });
  });

  it('stores any rating as given, private by default, tied to the booking and its account', async () => {
    for (const rating of [1, 5]) {
      const { service, prisma } = setup();
      const r = await service.submitBookingReview(
        TOKEN,
        { rating, text: 'ok', displayName: 'Asha' },
        {},
        LATER,
      );
      const data = prisma.businessReview.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        restaurantId: BIZ,
        reservationId: 'res-1',
        endCustomerId: 'ec-1',
        rating,
        visibility: 'private',
        displayName: null,
        source: 'booking',
      });
      expect(data.orderId).toBeUndefined();
      // The same hand-off whatever the stars (no gating).
      expect(r.googleReviewUrl).toBeNull();
    }
  });

  it('a second send edits the one review', async () => {
    const { service, prisma } = setup({ existing: { id: 'rev-1' } });
    await service.submitBookingReview(
      TOKEN,
      { rating: 2, visibility: 'public', displayName: 'Asha K' },
      {},
      LATER,
    );
    expect(prisma.businessReview.create).not.toHaveBeenCalled();
    expect(prisma.businessReview.update.mock.calls[0][0]).toMatchObject({
      where: { id: 'rev-1' },
      data: {
        rating: 2,
        visibility: 'public',
        displayName: 'Asha K',
        editedAt: LATER,
      },
    });
  });

  it('a manual (non-online) reservation or a bad token is 404', async () => {
    const { service } = setup({
      booking: { id: 'x', restaurantId: BIZ, source: 'manual' },
    });
    await expect(
      service.bookingReviewState(TOKEN, LATER),
    ).rejects.toMatchObject({
      response: { code: 'BOOKING_NOT_FOUND' },
    });
    await expect(
      service.bookingReviewState('short', LATER),
    ).rejects.toMatchObject({
      response: { code: 'BOOKING_NOT_FOUND' },
    });
  });

  it('the author deletes only the review, scoped to the booking and business', async () => {
    const { service, prisma } = setup();
    await service.deleteBookingReview(TOKEN, LATER);
    expect(prisma.businessReview.deleteMany).toHaveBeenCalledWith({
      where: { restaurantId: BIZ, reservationId: 'res-1' },
    });
  });

  it('deleting a booking review from the account never touches dish thumbs or delivery ratings', async () => {
    const { service, prisma } = setup();
    prisma.businessReview.findFirst.mockResolvedValueOnce({
      id: 'rev-1',
      restaurantId: BIZ,
      orderId: null,
      order: null,
      reservation: { startsAt: STARTS, createdAt: STARTS },
    });
    await service.deleteMyReview('ec-1', 'rev-1', LATER);
    expect(prisma.businessReview.deleteMany).toHaveBeenCalledWith({
      where: { id: 'rev-1', restaurantId: BIZ, endCustomerId: 'ec-1' },
    });
    expect(prisma.menuItemReview.deleteMany).not.toHaveBeenCalled();
    expect(prisma.deliveryFeedback.deleteMany).not.toHaveBeenCalled();
  });

  it('the account list shows a booking review without an order', async () => {
    const { service, prisma } = setup();
    prisma.businessReview.findMany.mockResolvedValueOnce([
      {
        id: 'rev-1',
        rating: 4,
        text: null,
        visibility: 'private',
        displayName: null,
        createdAt: LATER,
        editedAt: null,
        reply: null,
        repliedAt: null,
        hiddenAt: null,
        order: null,
        reservation: { startsAt: STARTS, createdAt: STARTS },
        restaurant: { id: BIZ, name: 'Cafe', slug: 'cafe', logo: null },
      },
    ]);
    const r = await service.myReviews('ec-1', LATER);
    expect(r.reviews[0]).toMatchObject({
      orderNumber: null,
      visit: 'booking',
      canEdit: true,
    });
  });
});
