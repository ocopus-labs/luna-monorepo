import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import {
  ACTIVE_RESERVATION_STATUSES,
  HOLDING_RESERVATION_STATUSES,
  bookingCancelDeadline,
  bookingCancelProblem,
  bookingDateProblem,
  bookingDateRange,
  bookingDaysBetween,
  bookingReviewEligibility,
  bookingSettingsForSeating,
  bookingSlots,
  bookingTimeToMinutes,
  cleanGuestText,
  resolveOnlineBookingSettings,
  resolveStorefrontSettings,
  settingsVersionOf,
  storefrontAddressLine,
  type BookingSlot,
  type OnlineBookingSettings,
  type ReservationStatus,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma';
import {
  BOOKING_TABLE_SYNC,
  type BookingTableSync,
} from 'src/lib/packs/booking-table-sync.port';
import { isNoticeAccepted } from 'src/modules/customer-auth';
import { assertBusinessPubliclyUsable } from 'src/lib/common/utils/access-cache.util';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import {
  assertBusinessFeatureGranted,
  businessFeatureGranted,
  loadGuestFeatureState,
  type GuestFeatureState,
} from 'src/lib/billing';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import {
  businessHoursMinuteWindowsFor,
  hasBusinessHours,
  type BusinessHours,
} from 'src/lib/common/utils/business-hours.util';
import {
  formatDateOnlyInTz,
  wallClockMinutesOf,
  wallClockMinutesToUtc,
} from 'src/lib/common/utils/date.util';
import { publicTimeZone } from 'src/lib/common/utils/public-time-zone.util';
import { guestBookingPageUrl } from 'src/lib/common/utils/frontend-url.util';
import { phoneIndexFor, sealText } from 'src/lib/crypto';
import { isQrBlocked, qrAbuseHash, qrPhoneHash } from 'src/lib/qr-abuse';
import { publicOutletPin } from 'src/lib/storefront';
import {
  emitGuestBooking,
  recordBookingOutbox,
  type GuestBookingMoment,
} from 'src/lib/events/guest.events';
import { buildBookingIcs } from './booking-ics';
import type {
  BookingTrackerDto,
  CreateBookingDto,
  CreateBookingResponseDto,
  MyBookingsResponseDto,
  OnlineBookingSettingsResponseDto,
  PublicBookingConfigDto,
  BookingSlotsResponseDto,
  UpdateOnlineBookingSettingsDto,
} from './dto/online-booking.dto';

/** The verified guest behind a create (from the customer session). */
export interface BookingGuest {
  endCustomerId: string;
}

/** Where the request came from (the abuse hash only, never stored raw). */
export interface BookingRequestMeta {
  deviceId: string | null;
}

export interface OnlineBookingActor {
  userId: string;
  ipAddress?: string;
  userAgent?: string;
}

const BUSINESS_SELECT = {
  id: true,
  name: true,
  slug: true,
  logo: true,
  status: true,
  timezone: true,
  settings: true,
  address: true,
  enabledFeatures: true,
} as const;

type PublicBusiness = Prisma.BusinessGetPayload<{
  select: typeof BUSINESS_SELECT;
}>;

const TRACKER_SELECT = {
  id: true,
  businessId: true,
  status: true,
  reservationDate: true,
  reservationTime: true,
  startsAt: true,
  partySize: true,
  duration: true,
  specialRequests: true,
  cancelledBy: true,
  cancellationReason: true,
  spamAt: true,
  tableId: true,
  review: { select: { id: true } },
} as const;

type TrackerRow = Prisma.ReservationGetPayload<{
  select: typeof TRACKER_SELECT;
}>;

function notAvailable(): NotFoundException {
  return new NotFoundException({
    code: 'BOOKING_NOT_AVAILABLE',
    message: 'This business does not take table bookings online.',
  });
}

function notFound(): NotFoundException {
  return new NotFoundException({
    code: 'BOOKING_NOT_FOUND',
    message: 'Booking not found.',
  });
}

function slotUnavailable(
  reason: 'not_offered' | 'too_soon' | 'full',
): ConflictException {
  return new ConflictException({
    code: 'BOOKING_SLOT_UNAVAILABLE',
    message:
      reason === 'full'
        ? 'That time was just booked up. Pick another time.'
        : 'That time can’t be booked. Pick another time.',
    details: { reason },
  });
}

/** The advisory lock key of one business date: every create on it queues here. */
export function bookingLockKey(businessId: string, date: string): string {
  return `online-booking:${businessId}:${date}`;
}

/**
 * Online table bookings (CX11, consumer-pages-plan v2 §8): the booking page
 * (config + slots), create (signed in with a verified phone; slot grid, caps,
 * blocklist and an advisory lock per business date), the guest's tracker,
 * cancel, `.ics`, the account list and Settings › Online bookings.
 *
 * Tenant safety: public reads resolve the business from the slug and key
 * every query on its id; tracker routes look the booking up by its unique
 * token and key everything after on its id + `businessId`; the account
 * list keys on the caller's `endCustomerId`; settings on the route's
 * `businessId`.
 */
@Injectable()
export class OnlineBookingService {
  private readonly logger = new Logger(OnlineBookingService.name);

  constructor(
    private readonly prisma: PrismaService,
    // BND-3b: the restaurant pack's table status sync, through a port.
    @Optional()
    @Inject(BOOKING_TABLE_SYNC)
    private readonly reservations?: BookingTableSync,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  /** The business's cached access state for the guest plan gate (pricing v3 §3.3). */
  protected featureAccess(businessId: string): Promise<GuestFeatureState> {
    return loadGuestFeatureState(this.cache, this.prisma, businessId);
  }

  // ==================== Public: booking page ====================

  /**
   * The business behind a booking page. Pricing v3 §3.3: online bookings
   * need `online-bookings` (plan or grant, toggle on); without it the guest
   * gets `ONLINE_BOOKINGS_UNAVAILABLE` ("takes bookings by phone"), never
   * plan language. `allowDuringGrace`: the page's reads keep working while
   * the read-only grace window is open at `now` (the caller's clock, so
   * tests and the request share one instant); a new booking does not.
   */
  private async publicBusiness(
    slug: string,
    opts: { allowDuringGrace?: boolean; now?: Date } = {},
  ): Promise<{
    business: PublicBusiness;
    settings: OnlineBookingSettings;
    tz: string;
  }> {
    if (typeof slug !== 'string' || !slug || slug.length > 120)
      throw notAvailable();
    const business = await this.prisma.business.findUnique({
      where: { slug },
      select: BUSINESS_SELECT,
    });
    assertBusinessPubliclyUsable(business?.status);
    if (!(business.enabledFeatures ?? []).includes('reservations'))
      throw notAvailable();
    const raw = (business.settings ?? {}) as { onlineBooking?: unknown };
    const stored = resolveOnlineBookingSettings(raw.onlineBooking);
    if (!stored.enabled) throw notAvailable();
    assertBusinessFeatureGranted(
      await this.featureAccess(business.id),
      'online-bookings',
      opts,
    );
    // QA-8 P2-1: party and cover caps never pass what the floor can seat.
    const tables = await this.prisma.table.findMany({
      where: {
        businessId: business.id,
        status: { not: 'out_of_service' },
      },
      select: { capacity: true },
    });
    const settings = bookingSettingsForSeating(
      stored,
      raw.onlineBooking,
      tables.map((t) => t.capacity),
    );
    return { business, settings, tz: publicTimeZone(business.timezone) };
  }

  private static hours(business: { settings: unknown }): BusinessHours | null {
    const s = (business.settings ?? {}) as { businessHours?: unknown };
    return (s.businessHours as BusinessHours) ?? null;
  }

  /** "Now" as minutes from `date`'s midnight in the outlet's zone. */
  private static nowMinutesFor(date: string, tz: string, now: Date): number {
    const today = formatDateOnlyInTz(now, tz);
    return wallClockMinutesOf(now, tz) + 1440 * bookingDaysBetween(date, today);
  }

  private assertParty(settings: OnlineBookingSettings, partySize: number) {
    if (
      !Number.isInteger(partySize) ||
      partySize < settings.minPartySize ||
      partySize > settings.maxPartySize
    ) {
      throw new BadRequestException({
        code: 'BOOKING_PARTY_SIZE',
        message: `Online bookings are for ${settings.minPartySize} to ${settings.maxPartySize} people. Call the restaurant for a bigger table.`,
        details: { min: settings.minPartySize, max: settings.maxPartySize },
      });
    }
  }

  private assertDate(
    settings: OnlineBookingSettings,
    date: string,
    today: string,
  ) {
    const problem = bookingDateProblem(date, today, settings);
    if (problem) {
      throw new BadRequestException({
        code: 'BOOKING_DATE_INVALID',
        message:
          problem === 'too_far'
            ? `Bookings open ${settings.maxDaysAhead} days ahead.`
            : 'Pick a date from today on.',
        details: { reason: problem },
      });
    }
  }

  /** Live bookings (any source) starting on the date, for the slot grid. */
  private async load(
    db: Pick<Prisma.TransactionClient, 'reservation'>,
    businessId: string,
    date: string,
    time?: string,
  ) {
    return db.reservation.findMany({
      where: {
        businessId,
        reservationDate: date,
        ...(time && { reservationTime: time }),
        status: { in: [...ACTIVE_RESERVATION_STATUSES] },
      },
      select: { reservationTime: true, partySize: true },
    });
  }

  private slotGrid(
    business: PublicBusiness,
    settings: OnlineBookingSettings,
    tz: string,
    date: string,
    partySize: number,
    load: { reservationTime: string; partySize: number }[],
    now: Date,
  ): BookingSlot[] {
    return bookingSlots({
      windows: businessHoursMinuteWindowsFor(
        OnlineBookingService.hours(business),
        date,
      ),
      settings,
      nowMinutes: OnlineBookingService.nowMinutesFor(date, tz, now),
      partySize,
      load: load.map((l) => ({
        time: l.reservationTime,
        partySize: l.partySize,
      })),
    });
  }

  /** `GET public/business/:slug/booking`: what the booking page needs first. */
  async config(
    slug: string,
    now: Date = new Date(),
  ): Promise<PublicBookingConfigDto> {
    const { business, settings, tz } = await this.publicBusiness(slug, {
      allowDuringGrace: true,
      now,
    });
    const today = formatDateOnlyInTz(now, tz);
    const hours = OnlineBookingService.hours(business);
    return {
      business: {
        name: business.name,
        slug: business.slug,
        logo: business.logo ?? null,
      },
      mode: settings.mode,
      party: { min: settings.minPartySize, max: settings.maxPartySize },
      durationMinutes: settings.durationMinutes,
      timezone: tz,
      today,
      dates: bookingDateRange(today, settings).map((date) => ({
        date,
        open: businessHoursMinuteWindowsFor(hours, date).length > 0,
      })),
      cancelCutoffMinutes: settings.cancelCutoffMinutes,
      note: settings.note,
      ...(settings.noteTranslations && {
        noteTranslations: settings.noteTranslations,
      }),
    };
  }

  /** `GET public/business/:slug/booking/slots?date&party`. */
  async slots(
    slug: string,
    date: string,
    partySize: number,
    now: Date = new Date(),
  ): Promise<BookingSlotsResponseDto> {
    const { business, settings, tz } = await this.publicBusiness(slug, {
      allowDuringGrace: true,
      now,
    });
    this.assertParty(settings, partySize);
    this.assertDate(settings, date, formatDateOnlyInTz(now, tz));
    const load = await this.load(this.prisma, business.id, date);
    return {
      date,
      timezone: tz,
      partySize,
      slots: this.slotGrid(business, settings, tz, date, partySize, load, now),
    };
  }

  // ==================== Public: create ====================

  /**
   * `POST public/business/:slug/booking`: the signed-in guest books a table.
   *
   * 1. The account must have a verified phone and the accepted notice (Q5:
   *    phone OTP required); the booking carries that verified number, never
   *    a typed one.
   * 2. The date, party and slot are checked against the grid (hours, lead
   *    time, last seating) before any write.
   * 3. One transaction under `pg_advisory_xact_lock(business, date)`: the
   *    blocklist (phone or device marked spam here), the per-phone cap for
   *    the date, the per-slot booking and cover caps, then the row, its
   *    outbox moment and an audit row. Two guests racing for the last place
   *    in a slot queue on the lock; the second sees the first's row.
   */
  async create(
    slug: string,
    guest: BookingGuest,
    dto: CreateBookingDto,
    meta: BookingRequestMeta,
    now: Date = new Date(),
  ): Promise<CreateBookingResponseDto> {
    const { business, settings, tz } = await this.publicBusiness(slug, { now });
    const account = await this.prisma.endCustomer.findUnique({
      where: { id: guest.endCustomerId },
      select: {
        id: true,
        name: true,
        phoneNumber: true,
        phoneNumberVerified: true,
        ageConfirmedAt: true,
        noticeVersion: true,
        deletionRequestedAt: true,
      },
    });
    if (!account || account.deletionRequestedAt) {
      throw new ForbiddenException({
        code: 'PHONE_VERIFICATION_REQUIRED',
        message: 'Sign in with your phone number to book a table.',
      });
    }
    if (!isNoticeAccepted(account)) {
      throw new ForbiddenException({
        code: 'AGE_CONFIRMATION_REQUIRED',
        message:
          'Read the privacy notice and confirm you are 18 or older before booking.',
      });
    }
    if (!account.phoneNumber || !account.phoneNumberVerified) {
      throw new ForbiddenException({
        code: 'PHONE_VERIFICATION_REQUIRED',
        message: 'Verify your phone number with a code to book a table.',
      });
    }

    this.assertParty(settings, dto.partySize);
    this.assertDate(settings, dto.date, formatDateOnlyInTz(now, tz));
    // The grid without load: is this time offered at all, and not too soon?
    const offered = this.slotGrid(
      business,
      settings,
      tz,
      dto.date,
      dto.partySize,
      [],
      now,
    ).find((s) => s.time === dto.time);
    if (!offered) throw slotUnavailable('not_offered');
    if (offered.reason === 'too_soon') throw slotUnavailable('too_soon');

    const phone = account.phoneNumber;
    const phoneIndex = phoneIndexFor(phone);
    const phoneHash = qrPhoneHash(phone);
    const deviceHash = meta.deviceId
      ? qrAbuseHash('device', meta.deviceId)
      : null;
    const name =
      cleanGuestText(dto.name).slice(0, 60).trim() ||
      cleanGuestText(account.name).slice(0, 60).trim() ||
      'Guest';
    const note =
      cleanGuestText(dto.note, { multiline: true }).slice(0, 300).trim() ||
      null;
    const startsAt = wallClockMinutesToUtc(
      dto.date,
      bookingTimeToMinutes(dto.time),
      tz,
    );
    const token = randomBytes(16).toString('hex');
    const instant = settings.mode === 'instant';
    const moment: GuestBookingMoment = instant ? 'confirmed' : 'requested';
    const businessId = business.id;

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${bookingLockKey(businessId, dto.date)}, 0))`;

      if (await isQrBlocked(tx, businessId, { deviceHash, phoneHash }, now)) {
        throw new ForbiddenException({
          code: 'BOOKING_BLOCKED',
          message:
            'This restaurant can’t take an online booking from you right now. Please call them.',
        });
      }

      const mine = await tx.reservation.count({
        where: {
          businessId,
          reservationDate: dto.date,
          source: 'online',
          status: { in: [...HOLDING_RESERVATION_STATUSES] },
          OR: [
            { endCustomerId: account.id },
            ...(phoneIndex ? [{ phoneIndex }] : []),
          ],
        },
      });
      if (mine >= settings.maxPerPhonePerDay) {
        throw new HttpException(
          {
            code: 'BOOKING_PHONE_LIMIT',
            message:
              settings.maxPerPhonePerDay === 1
                ? 'You already have a booking here that day.'
                : `You already have ${settings.maxPerPhonePerDay} bookings here that day.`,
            details: { max: settings.maxPerPhonePerDay },
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }

      const taken = await this.load(tx, businessId, dto.date, dto.time);
      const covers = taken.reduce((n, r) => n + Math.max(0, r.partySize), 0);
      if (
        taken.length >= settings.maxBookingsPerSlot ||
        (settings.maxCoversPerSlot !== null &&
          covers + dto.partySize > settings.maxCoversPerSlot)
      ) {
        throw slotUnavailable('full');
      }

      const row = await tx.reservation.create({
        data: {
          businessId,
          customerName: name,
          customerPhone: sealText(phone, { untrusted: true }),
          phoneIndex,
          partySize: dto.partySize,
          reservationDate: dto.date,
          reservationTime: dto.time,
          duration: settings.durationMinutes,
          specialRequests: note,
          source: 'online',
          status: instant ? 'confirmed' : 'pending',
          ...(instant && { confirmedAt: now }),
          trackingToken: token,
          endCustomerId: account.id,
          locale: dto.locale ?? null,
          deviceHash,
          startsAt,
        },
        select: { id: true },
      });
      // One moment: a request, or (instant mode) a confirmed booking.
      await recordBookingOutbox(tx, businessId, row.id, moment);
      await tx.auditLog.create({
        data: {
          businessId,
          userId: null,
          action: 'reservation.online_created',
          resource: 'reservation',
          resourceId: row.id,
          // Ids and codes only.
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
          details: {
            source: 'online',
            mode: settings.mode,
            reservationDate: dto.date,
            partySize: dto.partySize,
          } as object,
        },
      });
      return row;
    });

    // After commit: the fast path for the guest's message (the outbox row is
    // the net), and today's booking holds nothing yet (no table assigned).
    emitGuestBooking(this.events, businessId, created.id, moment);
    this.logger.log(
      `Online booking ${created.id} (${settings.mode}) at ${businessId}`,
    );
    const tracker = await this.tracker(token, now);
    return { ...tracker, token };
  }

  // ==================== Public: tracker ====================

  /**
   * The booking behind a tracker token. Only an online booking, only while
   * its business is publicly usable. Everything after is keyed on the row's
   * id + `businessId`.
   */
  private async byToken(token: string): Promise<{
    booking: TrackerRow;
    business: PublicBusiness;
    settings: OnlineBookingSettings;
    tz: string;
  }> {
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token))
      throw notFound();
    const booking = await this.prisma.reservation.findUnique({
      where: { trackingToken: token },
      select: TRACKER_SELECT,
    });
    if (!booking) throw notFound();
    const business = await this.prisma.business.findUnique({
      where: { id: booking.businessId },
      select: BUSINESS_SELECT,
    });
    if (!business || business.status === 'deleted') throw notFound();
    assertBusinessPubliclyUsable(business.status);
    const raw = (business.settings ?? {}) as { onlineBooking?: unknown };
    return {
      booking,
      business,
      settings: resolveOnlineBookingSettings(raw.onlineBooking),
      tz: publicTimeZone(business.timezone),
    };
  }

  private static startsAtOf(booking: TrackerRow, tz: string): Date {
    return (
      booking.startsAt ??
      wallClockMinutesToUtc(
        booking.reservationDate,
        bookingTimeToMinutes(booking.reservationTime),
        tz,
      )
    );
  }

  private project(
    booking: TrackerRow,
    business: PublicBusiness,
    settings: OnlineBookingSettings,
    tz: string,
    now: Date,
    reviewsOn: boolean,
  ): BookingTrackerDto {
    const startsAt = OnlineBookingService.startsAtOf(booking, tz);
    const status = booking.status as ReservationStatus;
    const cancelProblem = bookingCancelProblem(
      { status, startsAt },
      settings.cancelCutoffMinutes,
      now,
    );
    const live = status === 'pending' || status === 'confirmed';
    const eligibility = bookingReviewEligibility({ status, startsAt }, now);
    const cancelledBy =
      status === 'cancelled' && booking.cancelledBy
        ? (booking.cancelledBy as 'guest' | 'staff')
        : null;
    return {
      status,
      date: booking.reservationDate,
      time: booking.reservationTime,
      startsAt: startsAt.toISOString(),
      timezone: tz,
      partySize: booking.partySize,
      durationMinutes: booking.duration ?? settings.durationMinutes,
      note: booking.specialRequests ?? null,
      cancelledBy,
      // The business's words to the guest; a spam reject says nothing.
      cancellationReason:
        cancelledBy === 'staff' && !booking.spamAt
          ? (booking.cancellationReason ?? null)
          : null,
      cancel: {
        allowed: cancelProblem === null,
        until: live
          ? bookingCancelDeadline(
              startsAt,
              settings.cancelCutoffMinutes,
            ).toISOString()
          : null,
      },
      calendar: live,
      review: {
        canReview: eligibility === 'ok' && reviewsOn,
        eligibility,
        reviewed: !!booking.review,
      },
      business: {
        name: business.name,
        slug: business.slug,
        logo: business.logo ?? null,
        location: publicOutletPin(business),
      },
    };
  }

  /** `GET public/booking/:token`: the guest's own booking, nothing else. */
  async tracker(
    token: string,
    now: Date = new Date(),
  ): Promise<BookingTrackerDto> {
    const { booking, business, settings, tz } = await this.byToken(token);
    return this.project(
      booking,
      business,
      settings,
      tz,
      now,
      // Pricing v3 §3.4: no review sheet without `reviews`.
      businessFeatureGranted(await this.featureAccess(business.id), 'reviews'),
    );
  }

  /**
   * `POST public/booking/:token/cancel`: until the cut-off, from pending or
   * confirmed only, written conditionally on the status just read (a staff
   * seat in between wins). Frees a table it held today.
   */
  async cancel(
    token: string,
    now: Date = new Date(),
  ): Promise<BookingTrackerDto> {
    const { booking, settings, tz } = await this.byToken(token);
    const startsAt = OnlineBookingService.startsAtOf(booking, tz);
    const problem = bookingCancelProblem(
      { status: booking.status, startsAt },
      settings.cancelCutoffMinutes,
      now,
    );
    if (problem) {
      throw new ConflictException({
        code: 'BOOKING_CANCEL_CLOSED',
        message:
          problem === 'cutoff'
            ? 'It’s too close to your booking to cancel online. Please call the restaurant.'
            : 'This booking can’t be cancelled any more.',
        details: {
          reason: problem,
          ...(problem === 'cutoff' && {
            cancelBy: bookingCancelDeadline(
              startsAt,
              settings.cancelCutoffMinutes,
            ).toISOString(),
          }),
        },
      });
    }
    const businessId = booking.businessId;
    await this.prisma.$transaction(async (tx) => {
      const written = await tx.reservation.updateMany({
        where: { id: booking.id, businessId, status: booking.status },
        data: {
          status: 'cancelled',
          cancelledAt: now,
          cancelledBy: 'guest',
        },
      });
      if (written.count !== 1) {
        throw new ConflictException({
          code: 'RESERVATION_STATUS_CONFLICT',
          message: 'This booking was just changed. Refresh.',
        });
      }
      await recordBookingOutbox(tx, businessId, booking.id, 'cancelled');
      await tx.auditLog.create({
        data: {
          businessId,
          userId: null,
          action: 'reservation.online_cancelled',
          resource: 'reservation',
          resourceId: booking.id,
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
          details: { from: booking.status, by: 'guest' } as object,
        },
      });
    });
    emitGuestBooking(this.events, businessId, booking.id, 'cancelled');
    if (booking.tableId && this.reservations) {
      await this.reservations
        .syncTableStatus(booking.tableId, businessId)
        .catch(() => undefined);
    }
    return this.tracker(token, now);
  }

  /**
   * The `.ics` LOCATION (QA-8 P3-7): "Name, street, city, state postcode"
   * so a calendar can route there, but only when the owner shows the
   * address on the guest pages (Settings › Guest pages › Contact); else the
   * name alone.
   */
  private static icsLocation(business: PublicBusiness): string {
    const settings = (business.settings ?? {}) as { storefront?: unknown };
    const visible = resolveStorefrontSettings(settings.storefront)
      .contactVisibility.address;
    const line = visible ? storefrontAddressLine(business.address) : null;
    return line ? `${business.name}, ${line}` : business.name;
  }

  /** `GET public/booking/:token/ics`: the calendar file, in the outlet's zone. */
  async ics(
    token: string,
    now: Date = new Date(),
  ): Promise<{
    filename: string;
    body: string;
  }> {
    const { booking, business, settings, tz } = await this.byToken(token);
    if (booking.status !== 'pending' && booking.status !== 'confirmed')
      throw notFound();
    const startsAt = OnlineBookingService.startsAtOf(booking, tz);
    const minutes = booking.duration ?? settings.durationMinutes;
    const body = buildBookingIcs({
      uid: `booking-${booking.id}@luna`,
      start: startsAt,
      end: new Date(startsAt.getTime() + minutes * 60_000),
      timeZone: tz,
      summary: `Table for ${booking.partySize} at ${business.name}`,
      // The business's booking page, never the tracker link: a calendar entry
      // is synced and shared, and the tracker token is the guest's credential.
      description: `${booking.status === 'confirmed' ? 'Confirmed' : 'Requested'} booking for ${booking.partySize}. Open it from your account or your booking message to change it.`,
      url: guestBookingPageUrl(business.slug),
      location: OnlineBookingService.icsLocation(business),
      now,
      tentative: booking.status === 'pending',
    });
    return { filename: `booking-${booking.reservationDate}.ics`, body };
  }

  // ==================== Account ====================

  /** `GET customer-auth/me/bookings`: the caller's own online bookings. */
  async myBookings(
    endCustomerId: string,
    now: Date = new Date(),
  ): Promise<MyBookingsResponseDto> {
    const rows = await this.prisma.reservation.findMany({
      where: { endCustomerId, source: 'online' },
      orderBy: [{ startsAt: 'desc' }, { createdAt: 'desc' }],
      take: 100,
      select: {
        id: true,
        status: true,
        reservationDate: true,
        reservationTime: true,
        startsAt: true,
        partySize: true,
        trackingToken: true,
        business: {
          select: {
            id: true,
            name: true,
            slug: true,
            logo: true,
            status: true,
          },
        },
      },
    });
    const list = rows
      .filter((r) => r.business.status !== 'deleted')
      .map((r) => {
        const live = r.status === 'pending' || r.status === 'confirmed';
        const upcoming =
          live && !!r.startsAt && r.startsAt.getTime() > now.getTime();
        return {
          id: r.id,
          status: r.status as ReservationStatus,
          date: r.reservationDate,
          time: r.reservationTime,
          startsAt: r.startsAt ? r.startsAt.toISOString() : null,
          partySize: r.partySize,
          upcoming,
          token: r.trackingToken ?? null,
          business: {
            id: r.business.id,
            name: r.business.name,
            slug: r.business.slug,
            logo: r.business.logo ?? null,
          },
        };
      });
    const upcoming = list
      .filter((b) => b.upcoming)
      .sort((a, b) => (a.startsAt ?? '').localeCompare(b.startsAt ?? ''));
    const past = list.filter((b) => !b.upcoming);
    return { bookings: [...upcoming, ...past] };
  }

  // ==================== Settings › Online bookings ====================

  private async view(
    businessId: string,
  ): Promise<OnlineBookingSettingsResponseDto> {
    const row = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { slug: true, settings: true },
    });
    if (!row) throw new NotFoundException('Business not found');
    const settings = (row.settings ?? {}) as Record<string, unknown>;
    return {
      settings: resolveOnlineBookingSettings(settings.onlineBooking),
      version: settingsVersionOf(settings, 'onlineBooking'),
      bookingUrl: guestBookingPageUrl(row.slug),
      hoursConfigured: hasBusinessHours(
        settings.businessHours as BusinessHours,
      ),
    };
  }

  getSettings(businessId: string): Promise<OnlineBookingSettingsResponseDto> {
    return this.view(businessId);
  }

  /**
   * `PUT business/:id/online-booking/settings`: merge, re-read through the
   * lenient reader (so only valid values are stored), versioned save under
   * the business row lock, audit with the changed keys only.
   */
  async updateSettings(
    businessId: string,
    dto: UpdateOnlineBookingSettingsDto,
    actor: OnlineBookingActor,
  ): Promise<OnlineBookingSettingsResponseDto> {
    const { expectedVersion, ...patch } = dto;
    await this.prisma.$transaction(async (tx) => {
      const settings = await readSettingsForUpdate(tx, businessId);
      assertSettingsVersion(settings, 'onlineBooking', expectedVersion);
      const current = resolveOnlineBookingSettings(settings.onlineBooking);
      const merged = { ...current } as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch)) {
        if (v !== undefined) merged[k] = v;
      }
      if (merged.noteTranslations === null) delete merged.noteTranslations;
      const next = resolveOnlineBookingSettings(merged);
      const changedKeys = (Object.keys(next) as (keyof typeof next)[]).filter(
        (k) => JSON.stringify(current[k]) !== JSON.stringify(next[k]),
      );
      const saved = bumpSettingsVersions({ ...settings, onlineBooking: next }, [
        'onlineBooking',
      ]);
      await tx.business.update({
        where: { id: businessId },
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input (CLAUDE.md: never strip these)
        data: { settings: saved as object },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          businessId,
          userId: actor.userId,
          action: 'online_booking.settings_updated',
          resource: 'online_booking_settings',
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- Prisma JSON input
          details: { changedKeys } as object,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        },
      });
    });
    return this.view(businessId);
  }
}
