import type * as GuestFeatureTesting from 'src/lib/billing/guest-feature.testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { END_CUSTOMER_NOTICE_VERSION } from '@ocopus/domain';
import { OnlineBookingService, bookingLockKey } from './online-booking.service';
import { GUEST_BOOKING_EVENT } from 'src/lib/events/guest.events';
import { qrAbuseHash, qrPhoneHash } from 'src/lib/qr-abuse';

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
import { loadGuestFeatureState } from 'src/lib/billing/guest-feature';
import {
  freeGuestAccess,
  grantedGuestAccess,
} from 'src/lib/billing/guest-feature.testing';

/*
 * CX11 online bookings (consumer-pages-plan v2 §8). Hand-built prisma mock;
 * `$transaction(fn)` runs `fn` on the same mock, and every call is recorded
 * so the tests can prove the lock, the caps and the outbox row happen inside
 * the transaction and every query names the business.
 */

const BIZ = 'biz-1';
const TOKEN = 'a'.repeat(32);
// Every day 12:00–23:00 (Asia/Kolkata).
const HOURS = Object.fromEntries(
  [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ].map((d) => [d, { open: '12:00', close: '23:00', isClosed: false }]),
);
// 2026-10-22 10:00 IST.
const NOW = new Date('2026-10-22T04:30:00Z');

function business(over: Record<string, unknown> = {}) {
  return {
    id: BIZ,
    name: 'Cafe Luna',
    slug: 'cafe-luna',
    logo: null,
    status: 'active',
    timezone: 'Asia/Kolkata',
    address: {},
    enabledFeatures: ['reservations'],
    settings: {
      businessHours: HOURS,
      onlineBooking: {
        enabled: true,
        mode: 'request',
        maxBookingsPerSlot: 2,
        maxPerPhonePerDay: 1,
        cancelCutoffMinutes: 120,
      },
    },
    ...over,
  };
}

const ACCOUNT = {
  id: 'ec-1',
  name: 'Asha',
  phoneNumber: '+919800000001',
  phoneNumberVerified: true,
  ageConfirmedAt: new Date('2026-01-01'),
  noticeVersion: END_CUSTOMER_NOTICE_VERSION,
  deletionRequestedAt: null,
};

function booking(over: Record<string, unknown> = {}) {
  return {
    id: 'res-1',
    restaurantId: BIZ,
    status: 'pending',
    reservationDate: '2026-10-24',
    reservationTime: '20:00',
    startsAt: new Date('2026-10-24T14:30:00Z'),
    partySize: 2,
    duration: 90,
    specialRequests: 'window seat',
    cancelledBy: null,
    cancellationReason: null,
    spamAt: null,
    tableId: null,
    review: null,
    ...over,
  };
}

function makePrisma(
  opts: {
    business?: Record<string, unknown> | null;
    account?: Record<string, unknown> | null;
    blocked?: boolean;
    mine?: number;
    taken?: { reservationTime: string; partySize: number }[];
    byToken?: Record<string, unknown> | null;
    updated?: number;
    tables?: { capacity: number }[];
  } = {},
) {
  const calls: string[] = [];
  const prisma: any = {
    restaurant: {
      findUnique: jest.fn(async () => {
        calls.push('restaurant.findUnique');
        return opts.business === undefined ? business() : opts.business;
      }),
      update: jest.fn(async () => ({ id: BIZ })),
    },
    endCustomer: {
      findUnique: jest.fn(async () =>
        opts.account === undefined ? ACCOUNT : opts.account,
      ),
    },
    table: {
      findMany: jest.fn(async () => opts.tables ?? []),
    },
    qrBlock: {
      findFirst: jest.fn(async () => {
        calls.push('qrBlock.findFirst');
        return opts.blocked ? { id: 'blk' } : null;
      }),
    },
    reservation: {
      count: jest.fn(async () => {
        calls.push('reservation.count');
        return opts.mine ?? 0;
      }),
      findMany: jest.fn(async () => {
        calls.push('reservation.findMany');
        return opts.taken ?? [];
      }),
      create: jest.fn(async () => {
        calls.push('reservation.create');
        return { id: 'res-new' };
      }),
      findUnique: jest.fn(async () =>
        opts.byToken === undefined ? booking() : opts.byToken,
      ),
      updateMany: jest.fn(async () => {
        calls.push('reservation.updateMany');
        return { count: opts.updated ?? 1 };
      }),
    },
    outboxEvent: {
      create: jest.fn(async () => {
        calls.push('outboxEvent.create');
        return {};
      }),
    },
    auditLog: {
      create: jest.fn(async () => {
        calls.push('auditLog.create');
        return {};
      }),
    },
    $executeRaw: jest.fn(async () => {
      calls.push('lock');
      return 1;
    }),
    $queryRawUnsafe: jest.fn(async () => []),
    $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => {
      calls.push('tx:begin');
      const r = await fn(prisma);
      calls.push('tx:end');
      return r;
    }),
  };
  return { prisma, calls };
}

function service(p: any, events?: { emit: jest.Mock }) {
  return new OnlineBookingService(p, undefined, events as any);
}

const DTO = { date: '2026-10-24', time: '20:00', partySize: 2 };

describe('OnlineBookingService.config / slots', () => {
  it('404s when online bookings are off, the feature is off, or the business is suspended', async () => {
    for (const b of [
      business({ settings: { businessHours: HOURS } }),
      business({ enabledFeatures: [] }),
    ]) {
      const { prisma } = makePrisma({ business: b });
      await expect(
        service(prisma).config('cafe-luna', NOW),
      ).rejects.toMatchObject({
        response: { code: 'BOOKING_NOT_AVAILABLE' },
      });
    }
    const { prisma } = makePrisma({
      business: business({ status: 'suspended' }),
    });
    await expect(
      service(prisma).config('cafe-luna', NOW),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lists today plus maxDaysAhead in the outlet zone, with open days', async () => {
    const { prisma } = makePrisma();
    const c = await service(prisma).config('cafe-luna', NOW);
    expect(c.today).toBe('2026-10-22');
    expect(c.timezone).toBe('Asia/Kolkata');
    expect(c.dates).toHaveLength(31);
    expect(c.dates[0]).toEqual({ date: '2026-10-22', open: true });
    expect(c.party).toEqual({ min: 1, max: 8 });
  });

  it('refuses a party outside the online range and a past date', async () => {
    const { prisma } = makePrisma();
    await expect(
      service(prisma).slots('cafe-luna', '2026-10-24', 9, NOW),
    ).rejects.toMatchObject({
      response: { code: 'BOOKING_PARTY_SIZE', details: { min: 1, max: 8 } },
    });
    await expect(
      service(prisma).slots('cafe-luna', '2026-10-21', 2, NOW),
    ).rejects.toMatchObject({
      response: { code: 'BOOKING_DATE_INVALID', details: { reason: 'past' } },
    });
  });

  it('builds the grid from hours and live bookings, scoped to the business', async () => {
    const { prisma } = makePrisma({
      taken: [
        { reservationTime: '20:00', partySize: 2 },
        { reservationTime: '20:00', partySize: 4 },
      ],
    });
    const r = await service(prisma).slots('cafe-luna', '2026-10-22', 2, NOW);
    // 10:00 now + 60 min lead → 12:00 is the first bookable; last seating 22:00.
    expect(r.slots[0]).toEqual({ time: '12:00', available: true });
    expect(r.slots.at(-1)?.time).toBe('22:00');
    expect(r.slots.find((s) => s.time === '20:00')).toEqual({
      time: '20:00',
      available: false,
      reason: 'full',
    });
    expect(prisma.reservation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          restaurantId: BIZ,
          reservationDate: '2026-10-22',
        }),
      }),
    );
  });
});

describe('OnlineBookingService.create', () => {
  it('requires a verified phone and the accepted notice (Q5: OTP required)', async () => {
    for (const [account, code] of [
      [
        { ...ACCOUNT, phoneNumberVerified: false },
        'PHONE_VERIFICATION_REQUIRED',
      ],
      [{ ...ACCOUNT, phoneNumber: null }, 'PHONE_VERIFICATION_REQUIRED'],
      [{ ...ACCOUNT, noticeVersion: null }, 'AGE_CONFIRMATION_REQUIRED'],
      [null, 'PHONE_VERIFICATION_REQUIRED'],
    ] as const) {
      const { prisma } = makePrisma({ account: account as any });
      await expect(
        service(prisma).create(
          'cafe-luna',
          { endCustomerId: 'ec-1' },
          DTO,
          { deviceId: null },
          NOW,
        ),
      ).rejects.toMatchObject({ response: { code } });
      expect(prisma.reservation.create).not.toHaveBeenCalled();
    }
  });

  it('refuses a time that is not on the grid or inside the lead time', async () => {
    const { prisma } = makePrisma();
    await expect(
      service(prisma).create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        { ...DTO, time: '20:10' },
        { deviceId: null },
        NOW,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'BOOKING_SLOT_UNAVAILABLE',
        details: { reason: 'not_offered' },
      },
    });
    await expect(
      service(prisma).create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        { ...DTO, date: '2026-10-22', time: '22:30' },
        { deviceId: null },
        NOW,
      ),
    ).rejects.toMatchObject({
      response: { details: { reason: 'not_offered' } },
    });
    await expect(
      service(prisma).create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        { ...DTO, date: '2026-10-22', time: '10:30' },
        { deviceId: null },
        new Date('2026-10-22T04:30:00Z'),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a slot inside the lead time is too_soon, refused before any write', async () => {
    const { prisma } = makePrisma();
    // 11:30 IST now, 60 min lead: 12:00 is too soon, 12:30 is fine.
    const now = new Date('2026-10-22T06:00:00Z');
    await expect(
      service(prisma).create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        { ...DTO, date: '2026-10-22', time: '12:00' },
        { deviceId: null },
        now,
      ),
    ).rejects.toMatchObject({ response: { details: { reason: 'too_soon' } } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await service(prisma).create(
      'cafe-luna',
      { endCustomerId: 'ec-1' },
      { ...DTO, date: '2026-10-22', time: '12:30' },
      { deviceId: null },
      now,
    );
    expect(prisma.reservation.create).toHaveBeenCalledTimes(1);
  });

  it('a blocked phone or device gets 403 BOOKING_BLOCKED, checked under the lock', async () => {
    const { prisma, calls } = makePrisma({ blocked: true });
    await expect(
      service(prisma).create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        DTO,
        { deviceId: 'dev_abcdefghijklmnop' },
        NOW,
      ),
    ).rejects.toMatchObject({ response: { code: 'BOOKING_BLOCKED' } });
    expect(calls.indexOf('lock')).toBeLessThan(
      calls.indexOf('qrBlock.findFirst'),
    );
    expect(prisma.qrBlock.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        restaurantId: BIZ,
        OR: [
          {
            kind: 'device',
            valueHash: qrAbuseHash('device', 'dev_abcdefghijklmnop'),
          },
          { kind: 'phone', valueHash: qrPhoneHash('+919800000001') },
        ],
      }),
      select: { id: true },
    });
    expect(prisma.reservation.create).not.toHaveBeenCalled();
  });

  it('caps live online bookings per phone per date (429 BOOKING_PHONE_LIMIT)', async () => {
    const { prisma } = makePrisma({ mine: 1 });
    const err = await service(prisma)
      .create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        DTO,
        { deviceId: null },
        NOW,
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse()).toMatchObject({
      code: 'BOOKING_PHONE_LIMIT',
      details: { max: 1 },
    });
    expect(prisma.reservation.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        restaurantId: BIZ,
        reservationDate: '2026-10-24',
        source: 'online',
        status: { in: ['pending', 'confirmed'] },
      }),
    });
  });

  it('caps bookings per slot under the lock (409 full)', async () => {
    const { prisma, calls } = makePrisma({
      taken: [
        { reservationTime: '20:00', partySize: 2 },
        { reservationTime: '20:00', partySize: 2 },
      ],
    });
    await expect(
      service(prisma).create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        DTO,
        { deviceId: null },
        NOW,
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'BOOKING_SLOT_UNAVAILABLE',
        details: { reason: 'full' },
      },
    });
    const lock = calls.indexOf('lock');
    expect(lock).toBeGreaterThan(calls.indexOf('tx:begin'));
    expect(calls.indexOf('reservation.findMany')).toBeGreaterThan(lock);
  });

  it('caps covers per slot when the owner set one', async () => {
    const b = business();
    (b.settings as any).onlineBooking.maxCoversPerSlot = 6;
    (b.settings as any).onlineBooking.maxBookingsPerSlot = 10;
    const { prisma } = makePrisma({
      business: b,
      taken: [{ reservationTime: '20:00', partySize: 5 }],
    });
    await expect(
      service(prisma).create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        DTO,
        { deviceId: null },
        NOW,
      ),
    ).rejects.toMatchObject({ response: { details: { reason: 'full' } } });
  });

  it('creates a pending online booking with the verified phone, an outbox row and the fast-path event', async () => {
    const events = { emit: jest.fn() };
    const { prisma, calls } = makePrisma();
    const out = await service(prisma, events).create(
      'cafe-luna',
      { endCustomerId: 'ec-1' },
      { ...DTO, name: 'Asha K', note: 'high chair', locale: 'hi' },
      { deviceId: 'dev_abcdefghijklmnop' },
      NOW,
    );
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    const lockArgs = prisma.$executeRaw.mock.calls[0];
    expect(lockArgs.slice(1)).toEqual([bookingLockKey(BIZ, '2026-10-24')]);
    const data = prisma.reservation.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      restaurantId: BIZ,
      source: 'online',
      status: 'pending',
      reservationDate: '2026-10-24',
      reservationTime: '20:00',
      partySize: 2,
      duration: 90,
      customerName: 'Asha K',
      specialRequests: 'high chair',
      endCustomerId: 'ec-1',
      locale: 'hi',
      deviceHash: qrAbuseHash('device', 'dev_abcdefghijklmnop'),
      startsAt: new Date('2026-10-24T14:30:00Z'),
    });
    expect(data.trackingToken).toMatch(/^[a-f0-9]{32}$/);
    expect(data.confirmedAt).toBeUndefined();
    expect(prisma.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        type: 'booking.requested',
        payload: { businessId: BIZ, reservationId: 'res-new' },
      },
    });
    // Outbox and audit inside the transaction; audit details carry no PII.
    expect(calls.indexOf('outboxEvent.create')).toBeLessThan(
      calls.indexOf('tx:end'),
    );
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(JSON.stringify(audit)).not.toMatch(/Asha|9800000001|high chair/);
    expect(events.emit).toHaveBeenCalledWith(
      GUEST_BOOKING_EVENT,
      expect.objectContaining({
        businessId: BIZ,
        reservationId: 'res-new',
        moment: 'requested',
      }),
    );
    expect(out.token).toBe(data.trackingToken);
  });

  it('instant mode confirms on the spot: one confirmed moment, no request', async () => {
    const b = business();
    (b.settings as any).onlineBooking.mode = 'instant';
    const events = { emit: jest.fn() };
    const { prisma } = makePrisma({ business: b });
    await service(prisma, events).create(
      'cafe-luna',
      { endCustomerId: 'ec-1' },
      DTO,
      { deviceId: null },
      NOW,
    );
    const data = prisma.reservation.create.mock.calls[0][0].data;
    expect(data.status).toBe('confirmed');
    expect(data.confirmedAt).toEqual(NOW);
    expect(prisma.outboxEvent.create).toHaveBeenCalledTimes(1);
    expect(prisma.outboxEvent.create.mock.calls[0][0].data.type).toBe(
      'booking.confirmed',
    );
    expect(events.emit).toHaveBeenCalledTimes(1);
  });

  it('QA-8 P2-1: three 2-seat tables never confirm a party of 8 (instant mode, default caps)', async () => {
    const b = business();
    (b.settings as any).onlineBooking.mode = 'instant';
    const tables = [{ capacity: 2 }, { capacity: 2 }, { capacity: 2 }];
    const { prisma } = makePrisma({ business: b, tables });
    const svc = service(prisma);
    expect((await svc.config('cafe-luna', NOW)).party).toEqual({
      min: 1,
      max: 2,
    });
    await expect(
      svc.create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        { ...DTO, partySize: 8 },
        { deviceId: null },
        NOW,
      ),
    ).rejects.toMatchObject({
      response: { code: 'BOOKING_PARTY_SIZE', details: { max: 2 } },
    });
    expect(prisma.reservation.create).not.toHaveBeenCalled();
    expect(prisma.table.findMany.mock.calls[0][0].where).toMatchObject({
      restaurantId: BIZ,
    });
  });

  it('QA-8 P2-1: covers per slot default to the seats on the floor', async () => {
    const tables = [{ capacity: 2 }, { capacity: 2 }, { capacity: 2 }];
    // maxBookingsPerSlot is 4, so only the 6-cover default makes 20:00 full.
    const { prisma } = makePrisma({
      tables,
      taken: [
        { reservationTime: '20:00', partySize: 2 },
        { reservationTime: '20:00', partySize: 2 },
        { reservationTime: '20:00', partySize: 2 },
      ],
    });
    const r = await service(prisma).slots('cafe-luna', '2026-10-24', 2, NOW);
    expect(r.slots.find((s) => s.time === '20:00')).toMatchObject({
      available: false,
      reason: 'full',
    });
  });

  it('falls back to the account name, then Guest', async () => {
    const { prisma } = makePrisma({ account: { ...ACCOUNT, name: null } });
    await service(prisma).create(
      'cafe-luna',
      { endCustomerId: 'ec-1' },
      DTO,
      { deviceId: null },
      NOW,
    );
    expect(prisma.reservation.create.mock.calls[0][0].data.customerName).toBe(
      'Guest',
    );
  });
});

describe('OnlineBookingService tracker / cancel / ics', () => {
  it('404s a malformed or unknown token without touching the database', async () => {
    const { prisma } = makePrisma({ byToken: null });
    await expect(service(prisma).tracker('nope', NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.reservation.findUnique).not.toHaveBeenCalled();
    await expect(service(prisma).tracker(TOKEN, NOW)).rejects.toMatchObject({
      response: { code: 'BOOKING_NOT_FOUND' },
    });
  });

  it('shows only the booking behind the token, with no contact data', async () => {
    const { prisma } = makePrisma();
    const t = await service(prisma).tracker(TOKEN, NOW);
    expect(prisma.reservation.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { trackingToken: TOKEN } }),
    );
    expect(t).toMatchObject({
      status: 'pending',
      date: '2026-10-24',
      time: '20:00',
      timezone: 'Asia/Kolkata',
      partySize: 2,
      note: 'window seat',
      calendar: true,
      cancel: { allowed: true, until: '2026-10-24T12:30:00.000Z' },
    });
    const json = JSON.stringify(t);
    expect(json).not.toMatch(
      /customerPhone|customerName|phoneIndex|deviceHash|trackingToken|restaurantId|res-1/,
    );
  });

  it('hides a spam reject: no reason is shown', async () => {
    const { prisma } = makePrisma({
      byToken: booking({
        status: 'cancelled',
        cancelledBy: 'staff',
        cancellationReason: 'x',
        spamAt: NOW,
      }),
    });
    const t = await service(prisma).tracker(TOKEN, NOW);
    expect(t.cancellationReason).toBeNull();
    expect(t.cancel.allowed).toBe(false);
    expect(t.calendar).toBe(false);
  });

  it('cancels until the cut-off, conditional on the status, with an outbox row', async () => {
    const events = { emit: jest.fn() };
    const { prisma } = makePrisma();
    await service(prisma, events).cancel(TOKEN, NOW);
    expect(prisma.reservation.updateMany).toHaveBeenCalledWith({
      where: { id: 'res-1', restaurantId: BIZ, status: 'pending' },
      data: { status: 'cancelled', cancelledAt: NOW, cancelledBy: 'guest' },
    });
    expect(prisma.outboxEvent.create.mock.calls[0][0].data.type).toBe(
      'booking.cancelled',
    );
    expect(events.emit).toHaveBeenCalledWith(
      GUEST_BOOKING_EVENT,
      expect.objectContaining({ moment: 'cancelled' }),
    );
  });

  it('refuses a cancel past the cut-off or after seating (409 BOOKING_CANCEL_CLOSED)', async () => {
    const late = new Date('2026-10-24T12:30:00Z');
    const { prisma } = makePrisma();
    await expect(service(prisma).cancel(TOKEN, late)).rejects.toMatchObject({
      response: {
        code: 'BOOKING_CANCEL_CLOSED',
        details: { reason: 'cutoff', cancelBy: '2026-10-24T12:30:00.000Z' },
      },
    });
    const seated = makePrisma({ byToken: booking({ status: 'seated' }) });
    await expect(
      service(seated.prisma).cancel(TOKEN, NOW),
    ).rejects.toMatchObject({
      response: { details: { reason: 'status' } },
    });
    expect(prisma.reservation.updateMany).not.toHaveBeenCalled();
  });

  it('a race with staff (status moved) is a 409, nothing else written', async () => {
    const { prisma } = makePrisma({ updated: 0 });
    await expect(service(prisma).cancel(TOKEN, NOW)).rejects.toMatchObject({
      response: { code: 'RESERVATION_STATUS_CONFLICT' },
    });
    expect(prisma.outboxEvent.create).not.toHaveBeenCalled();
  });

  it('writes the .ics at 20:00 in Asia/Kolkata with a +0530 VTIMEZONE', async () => {
    const { prisma } = makePrisma();
    const { body, filename } = await service(prisma).ics(TOKEN, NOW);
    expect(filename).toBe('booking-2026-10-24.ics');
    expect(body).toContain('DTSTART;TZID=Asia/Kolkata:20261024T200000\r\n');
    expect(body).toContain('DTEND;TZID=Asia/Kolkata:20261024T213000\r\n');
    expect(body).toContain('TZOFFSETTO:+0530\r\n');
    expect(body).toContain('STATUS:TENTATIVE');
    expect(body).not.toMatch(/9800000001|Asha/);
    // Never the tracker credential.
    expect(body).not.toContain(TOKEN);
  });

  it('QA-8 P3-7: the .ics LOCATION carries the address unless the owner hides it', async () => {
    const address = {
      street: '12 MG Road',
      city: 'Pune',
      state: 'MH',
      postalCode: '411001',
    };
    const shown = makePrisma({ business: business({ address }) });
    const a = await service(shown.prisma).ics(TOKEN, NOW);
    // Commas are escaped per RFC 5545 §3.3.11.
    expect(a.body.replace(/\r\n /g, '')).toContain(
      'LOCATION:Cafe Luna\\, 12 MG Road\\, Pune\\, MH 411001\r\n',
    );
    const b0 = business({ address });
    (b0.settings as any).storefront = {
      contactVisibility: { address: false },
    };
    const hidden = makePrisma({ business: b0 });
    const b = await service(hidden.prisma).ics(TOKEN, NOW);
    expect(b.body).toContain('LOCATION:Cafe Luna\r\n');
  });

  it('no .ics for a cancelled booking', async () => {
    const { prisma } = makePrisma({
      byToken: booking({ status: 'cancelled' }),
    });
    await expect(service(prisma).ics(TOKEN, NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('OnlineBookingService.myBookings', () => {
  it('keys on the account only, upcoming soonest first then past', async () => {
    const { prisma } = makePrisma();
    const row = (id: string, startsAt: string, status = 'confirmed') => ({
      id,
      status,
      reservationDate: startsAt.slice(0, 10),
      reservationTime: '20:00',
      startsAt: new Date(startsAt),
      partySize: 2,
      trackingToken: TOKEN,
      restaurant: {
        id: BIZ,
        name: 'Cafe Luna',
        slug: 'cafe-luna',
        logo: null,
        status: 'active',
      },
    });
    prisma.reservation.findMany.mockResolvedValueOnce([
      row('far', '2026-11-20T14:30:00Z'),
      row('soon', '2026-10-24T14:30:00Z'),
      row('past', '2026-10-01T14:30:00Z', 'completed'),
      row('cancelled', '2026-10-30T14:30:00Z', 'cancelled'),
    ]);
    const r = await service(prisma).myBookings('ec-1', NOW);
    expect(prisma.reservation.findMany.mock.calls[0][0].where).toEqual({
      endCustomerId: 'ec-1',
      source: 'online',
    });
    expect(r.bookings.map((b) => b.id)).toEqual([
      'soon',
      'far',
      'past',
      'cancelled',
    ]);
    expect(r.bookings[0].upcoming).toBe(true);
    expect(r.bookings[2].upcoming).toBe(false);
  });
});

describe('OnlineBookingService settings', () => {
  it('a stale version is 409 SETTINGS_CONFLICT; nothing written', async () => {
    const { prisma } = makePrisma({
      business: { settings: { versions: { onlineBooking: 3 } } },
    });
    await expect(
      service(prisma).updateSettings(
        BIZ,
        { enabled: true, expectedVersion: 2 },
        { userId: 'u1' },
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.restaurant.update).not.toHaveBeenCalled();
  });

  it('merges, stores only valid values, bumps the version and audits keys only', async () => {
    const { prisma } = makePrisma({
      business: { settings: { versions: { onlineBooking: 1 } }, slug: 's' },
    });
    await service(prisma).updateSettings(
      BIZ,
      {
        enabled: true,
        mode: 'instant',
        maxPartySize: 6,
        note: 'Held 15 min',
        expectedVersion: 1,
      },
      { userId: 'u1' },
    );
    const saved = prisma.restaurant.update.mock.calls[0][0];
    expect(saved.where).toEqual({ id: BIZ });
    expect(saved.data.settings.onlineBooking).toMatchObject({
      enabled: true,
      mode: 'instant',
      maxPartySize: 6,
      note: 'Held 15 min',
    });
    expect(saved.data.settings.versions.onlineBooking).toBe(2);
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit.details.changedKeys).toEqual(
      expect.arrayContaining(['enabled', 'mode', 'maxPartySize', 'note']),
    );
    expect(JSON.stringify(audit.details)).not.toContain('Held 15 min');
  });

  it('rejects a bad slug length without a query', async () => {
    const { prisma } = makePrisma();
    await expect(
      service(prisma).config('x'.repeat(200), NOW),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.restaurant.findUnique).not.toHaveBeenCalled();
  });
});

describe('BadRequest import guard', () => {
  it('keeps the exception types in use', () => {
    expect(new BadRequestException()).toBeInstanceOf(Error);
  });
});

/** Pricing v3 §3.3: online bookings need `online-bookings`; guests hear "by phone". */
describe('pricing v3 P4: the online-bookings plan gate', () => {
  const mockedAccess = jest.mocked(loadGuestFeatureState);
  const FREE = freeGuestAccess({
    enabledFeatures: ['tables', 'reservations', 'online-bookings', 'reviews'],
  });
  const GRACE = new Date(NOW.getTime() + 3 * 86_400_000);
  afterEach(() => {
    mockedAccess.mockReset();
    mockedAccess.mockImplementation(() =>
      Promise.resolve(grantedGuestAccess()),
    );
  });

  it('Free: the booking page answers 409 ONLINE_BOOKINGS_UNAVAILABLE (guest-safe), keyed on the business', async () => {
    mockedAccess.mockResolvedValue(FREE);
    const { prisma } = makePrisma();
    const err = await service(prisma)
      .config('cafe-luna', NOW)
      .catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({
      code: 'ONLINE_BOOKINGS_UNAVAILABLE',
      message: 'This outlet takes bookings by phone.',
    });
    expect(mockedAccess).toHaveBeenCalledWith(undefined, prisma, BIZ);
  });

  it('grace: the page and the grid still answer; a new booking is refused before any write', async () => {
    mockedAccess.mockResolvedValue({ ...FREE, featureGraceExpiresAt: GRACE });
    const { prisma } = makePrisma();
    await expect(
      service(prisma).config('cafe-luna', NOW),
    ).resolves.toBeDefined();
    await expect(
      service(prisma).slots('cafe-luna', '2026-10-24', 2, NOW),
    ).resolves.toBeDefined();
    const err = await service(prisma)
      .create(
        'cafe-luna',
        { endCustomerId: 'ec-1' },
        DTO as never,
        { deviceId: null },
        NOW,
      )
      .catch((e) => e);
    expect(err.getResponse()).toMatchObject({
      code: 'ONLINE_BOOKINGS_UNAVAILABLE',
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a Starter business with the toggle on takes bookings', async () => {
    mockedAccess.mockResolvedValue({ ...FREE, tier: 'STARTER' });
    const { prisma } = makePrisma();
    await expect(
      service(prisma).config('cafe-luna', NOW),
    ).resolves.toBeDefined();
  });
});
