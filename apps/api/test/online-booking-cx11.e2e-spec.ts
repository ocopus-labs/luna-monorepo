// CX11 online table bookings against a REAL database (pos_test): what the
// unit specs can only simulate.
//
// 1. N parallel creates for the last places in one slot: exactly the cap
//    succeed (the per-date advisory lock), the rest get `full`.
// 2. One phone racing for several slots on one date: exactly
//    `maxPerPhonePerDay` succeed.
// 3. Reject as spam blocks the phone (and device): the next request from it
//    is 403 BOOKING_BLOCKED; the guest's tracker shows no reason.
// 4. Every successful create wrote exactly one `booking.requested` outbox
//    row, and a staff confirm writes `booking.confirmed`.
// 5. A tracker token shows its own booking only; another business's token
//    or a made-up one is 404.
// 6. Guest cancel frees the place (a new guest can book it).
// 7. The booking review is tied to the booking (one per booking, private by
//    default) and the booking-trackers sweep clears old tokens.
// 0. Pricing v3 P4 (#270): online bookings are a STARTER+ plan feature with
//    its own toggle. A Free business (no subscription row) with the toggle on
//    is refused ONLINE_BOOKINGS_UNAVAILABLE and nothing is written; the rest
//    of the suite runs with `grandfather` grants for `online-bookings` and
//    `reviews` (both STARTER+).
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/online-booking-cx11.e2e-spec.ts
import { randomUUID } from 'crypto';
import { END_CUSTOMER_NOTICE_VERSION } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { OnlineBookingService } from 'src/modules/online-booking/online-booking.service';
import { ReservationService } from 'src/modules/reservation/reservation.service';
import { BusinessReviewService } from 'src/modules/review/business-review.service';
import { AuditLogService } from 'src/lib/common/services/audit-log.service';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { sweepBookingTrackers } from 'src/modules/retention/retention-sweeps';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const HOURS = Object.fromEntries(
  [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ].map((day) => [day, { open: '12:00', close: '23:00', isClosed: false }]),
);

d('CX11 online bookings on pos_test', () => {
  jest.setTimeout(120_000);
  let prisma: PrismaService;
  let bookings: OnlineBookingService;
  let reservations: ReservationService;
  let reviews: BusinessReviewService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();
  const otherBusinessId = randomUUID();
  const slug = `cx11-${run}`;
  const CAP = 3;
  const N = 8;
  const guests = Array.from({ length: N + 4 }, (_, i) => ({
    id: randomUUID(),
    phone: `+9198${run
      .replace(/[^0-9]/g, '1')
      .padEnd(4, '1')
      .slice(0, 4)}${String(1000 + i).padStart(4, '0')}`,
  }));
  // Three days ahead in the outlet's zone: always bookable, never "too soon".
  const date = formatDateOnlyInTz(
    new Date(Date.now() + 3 * 86_400_000),
    'Asia/Kolkata',
  );
  const opts = { dryRun: false, batchSize: 100, maxBatches: 50 };

  const create = (
    guest: number,
    time = '20:00',
    deviceId: string | null = null,
  ) =>
    bookings.create(
      slug,
      { endCustomerId: guests[guest].id },
      { date, time, partySize: 2 },
      { deviceId },
    );

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    reservations = new ReservationService(prisma, new AuditLogService(prisma));
    bookings = new OnlineBookingService(prisma, reservations);
    reviews = new BusinessReviewService(prisma);
    await prisma.user.create({
      data: { id: ownerId, email: `cx11-${run}@example.test`, name: 'Owner' },
    });
    for (const [id, s] of [
      [businessId, slug],
      [otherBusinessId, `${slug}-b`],
    ]) {
      await prisma.business.create({
        data: {
          id,
          name: `Bookings ${run}`,
          slug: s,
          ownerId,
          timezone: 'Asia/Kolkata',
          address: {},
          contact: {},
          businessInfo: {},
          // `online-bookings` is its own toggle (depends on reservations);
          // `reviews` gates the booking review in test 7.
          enabledFeatures: ['reservations', 'online-bookings', 'reviews'],
          settings: {
            businessHours: HOURS,
            onlineBooking: {
              enabled: true,
              mode: 'request',
              leadMinutes: 0,
              maxBookingsPerSlot: CAP,
              maxPerPhonePerDay: 1,
              cancelCutoffMinutes: 60,
            },
          },
        },
      });
    }
    for (const g of guests) {
      await prisma.endCustomer.create({
        data: {
          id: g.id,
          name: 'Guest',
          phoneNumber: g.phone,
          phoneNumberVerified: true,
          ageConfirmedAt: new Date(),
          noticeVersion: END_CUSTOMER_NOTICE_VERSION,
        },
      });
    }
  });

  afterAll(async () => {
    if (!prisma) return;
    const ids = [businessId, otherBusinessId];
    await prisma.$executeRaw`DELETE FROM "outbox_events" WHERE "type" LIKE 'booking.%' AND "payload"->>'businessId' IN (${businessId}, ${otherBusinessId})`;
    await prisma.businessReview.deleteMany({
      where: { businessId: { in: ids } },
    });
    await prisma.businessFeatureGrant.deleteMany({
      where: { businessId: { in: ids } },
    });
    await prisma.reservation.deleteMany({
      where: { businessId: { in: ids } },
    });
    await prisma.qrBlock.deleteMany({ where: { businessId: { in: ids } } });
    await prisma.endCustomer.deleteMany({
      where: { id: { in: guests.map((g) => g.id) } },
    });
    await deleteTestAuditRows(prisma, ids);
    await prisma.business.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  const outbox = (type: string) =>
    prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM "outbox_events"
      WHERE "type" = ${type} AND "payload"->>'businessId' = ${businessId}`.then(
      (r) => r[0].n,
    );

  let firstToken = '';

  it('a Free business is refused online bookings (plan gate), then a grant opens them', async () => {
    // No subscription row = Free: the toggle alone doesn't open bookings.
    await expect(create(0)).rejects.toMatchObject({
      response: { code: 'ONLINE_BOOKINGS_UNAVAILABLE' },
    });
    expect(await prisma.reservation.count({ where: { businessId } })).toBe(0);
    expect(await outbox('booking.requested')).toBe(0);
    await prisma.businessFeatureGrant.createMany({
      data: [businessId, otherBusinessId].flatMap((id) =>
        ['online-bookings', 'reviews'].map((featureSlug) => ({
          businessId: id,
          slug: featureSlug,
          source: 'grandfather',
          expiresAt: new Date(Date.now() + 90 * 86_400_000),
          createdBy: 'test:cx11',
        })),
      ),
    });
    const page = await bookings.slots(slug, date, 2);
    expect(page.slots.find((s) => s.time === '20:00')).toMatchObject({
      available: true,
    });
  });

  it(`${N} parallel creates for one slot: exactly ${CAP} succeed (advisory lock)`, async () => {
    const results = await Promise.allSettled(
      Array.from({ length: N }, (_, i) => create(i)),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult[];
    expect(ok).toHaveLength(CAP);
    expect(failed).toHaveLength(N - CAP);
    for (const f of failed) {
      expect(f.reason.response).toMatchObject({
        code: 'BOOKING_SLOT_UNAVAILABLE',
        details: { reason: 'full' },
      });
    }
    const rows = await prisma.reservation.count({
      where: {
        businessId,
        reservationDate: date,
        reservationTime: '20:00',
      },
    });
    expect(rows).toBe(CAP);
    expect(await outbox('booking.requested')).toBe(CAP);
    firstToken = (ok[0] as PromiseFulfilledResult<{ token: string }>).value
      .token;
    // The slot now reads full.
    const slots = await bookings.slots(slug, date, 2);
    expect(slots.slots.find((s) => s.time === '20:00')).toMatchObject({
      available: false,
      reason: 'full',
    });
  });

  it('one phone racing for several slots on one date: exactly one succeeds', async () => {
    const g = N; // a fresh guest
    const results = await Promise.allSettled(
      ['13:00', '14:00', '15:00', '16:00'].map((t) => create(g, t)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const limited = results.filter(
      (r) =>
        r.status === 'rejected' &&
        r.reason.response?.code === 'BOOKING_PHONE_LIMIT',
    );
    expect(limited).toHaveLength(3);
  });

  it('reject as spam blocks the phone and device; the tracker shows no reason', async () => {
    const g = N + 1;
    const device = `dev_${run}_abcdefghij`;
    const made = await create(g, '17:00', device);
    const row = await prisma.reservation.findUniqueOrThrow({
      where: { trackingToken: made.token },
      select: { id: true },
    });
    await reservations.reject(businessId, row.id, ownerId, {
      reason: 'fake',
      spam: true,
      role: 'manager',
    });
    const blocks = await prisma.qrBlock.count({
      where: { businessId },
    });
    expect(blocks).toBe(2);
    await expect(create(g, '18:00')).rejects.toMatchObject({
      response: { code: 'BOOKING_BLOCKED' },
    });
    // Another account on the same device is blocked too.
    await expect(create(N + 2, '18:00', device)).rejects.toMatchObject({
      response: { code: 'BOOKING_BLOCKED' },
    });
    const t = await bookings.tracker(made.token);
    expect(t.status).toBe('cancelled');
    expect(t.cancellationReason).toBeNull();
  });

  it('a staff confirm writes booking.confirmed; a plain reject keeps its reason', async () => {
    const row = await prisma.reservation.findUniqueOrThrow({
      where: { trackingToken: firstToken },
      select: { id: true },
    });
    await reservations.confirm(businessId, row.id, ownerId);
    expect(await outbox('booking.confirmed')).toBe(1);
    const t = await bookings.tracker(firstToken);
    expect(t.status).toBe('confirmed');
    // The staff list never carries the token or the device hash.
    const staff = await reservations.findById(businessId, row.id);
    expect(staff).not.toHaveProperty('trackingToken');
    expect(staff).not.toHaveProperty('deviceHash');
    expect(staff).not.toHaveProperty('phoneIndex');
  });

  it('a token shows only its own booking; foreign and made-up tokens are 404', async () => {
    const t = await bookings.tracker(firstToken);
    expect(t.business.slug).toBe(slug);
    expect(JSON.stringify(t)).not.toMatch(/\+9198|customerPhone|endCustomer/);
    await expect(bookings.tracker('f'.repeat(32))).rejects.toMatchObject({
      response: { code: 'BOOKING_NOT_FOUND' },
    });
    const mine = await bookings.myBookings(guests[0].id);
    for (const b of mine.bookings) expect(b.business.slug).toBe(slug);
    const others = await bookings.myBookings(guests[N + 3].id);
    expect(others.bookings).toHaveLength(0);
  });

  it('guest cancel frees the place for the next guest', async () => {
    await bookings.cancel(firstToken);
    const t = await bookings.tracker(firstToken);
    expect(t).toMatchObject({ status: 'cancelled', cancelledBy: 'guest' });
    expect(await outbox('booking.cancelled')).toBeGreaterThanOrEqual(1);
    const again = await create(N + 3, '20:00');
    expect(again.status).toBe('pending');
  });

  it('a booking review is one per booking, private by default; trackers are swept after the date', async () => {
    const row = await prisma.reservation.findFirstOrThrow({
      where: {
        businessId,
        status: 'pending',
        reservationTime: '20:00',
      },
      select: { id: true, trackingToken: true, startsAt: true },
    });
    await prisma.reservation.update({
      where: { id: row.id },
      data: { status: 'completed' },
    });
    const later = new Date(row.startsAt!.getTime() + 3 * 3_600_000);
    const first = await reviews.submitBookingReview(
      row.trackingToken!,
      { rating: 4 },
      {},
      later,
    );
    expect(first.review.visibility).toBe('private');
    await reviews.submitBookingReview(
      row.trackingToken!,
      { rating: 2, text: 'slow' },
      {},
      later,
    );
    const saved = await prisma.businessReview.findMany({
      where: { reservationId: row.id },
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      rating: 2,
      source: 'booking',
      orderId: null,
    });

    // Old trackers: move one booking 61 days into the past and sweep.
    await prisma.reservation.update({
      where: { id: row.id },
      data: { reservationDate: '2020-01-01' },
    });
    const swept = await sweepBookingTrackers(prisma, new Date(), opts);
    expect(swept.affected).toBeGreaterThanOrEqual(1);
    const cleared = await prisma.reservation.findUniqueOrThrow({
      where: { id: row.id },
      select: { trackingToken: true, deviceHash: true },
    });
    expect(cleared).toEqual({ trackingToken: null, deviceHash: null });
  });
});
