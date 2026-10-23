/**
 * Online table bookings (consumer-pages-plan v2 §8, CX11; v1 §4.8 / §7.4).
 *
 * A guest picks a party size, a date and a slot on the business's guest pages,
 * proves their phone with an OTP (they must be signed in with a verified
 * phone: Q5 "required"), adds a note, and sends a request (or books outright
 * when the owner chose instant confirmation). They follow it on a tracker
 * (`/b/<token>`) that can cancel until the cut-off and hands out an `.ics`.
 *
 * This file is the pure part both the API and the web use:
 *
 * - `settings.onlineBooking` (the "Online bookings" settings section): its
 *   defaults, limits and a lenient reader;
 * - the slot grid for a date ({@link bookingSlots}), from the opening hours
 *   as wall-clock minute windows (the API reads `settings.businessHours` in
 *   the outlet's time zone), the lead time, the last-seating rule and the
 *   per-slot caps;
 * - the guest cancel window and the booking review window.
 *
 * Booking state stays the staff `Reservation` (`source = 'online'`), so the
 * Reservations screen, the floor plan's `reserved` rule and the seat flow all
 * treat an online booking exactly like one taken on the phone.
 */

import { cleanGuestText, resolveTextTranslations, type StorefrontTextTranslations } from './storefront';
import { REVIEW_WINDOW_DAYS } from './reviews';
import { RETENTION } from './retention';

/** `request`: staff confirm each booking. `instant`: a free slot is confirmed on the spot. */
export const ONLINE_BOOKING_MODES = ['request', 'instant'] as const;
export type OnlineBookingMode = (typeof ONLINE_BOOKING_MODES)[number];

/** The slot grid steps an owner can pick (minutes). */
export const ONLINE_BOOKING_SLOT_STEPS = [15, 30, 60] as const;
export type OnlineBookingSlotStep = (typeof ONLINE_BOOKING_SLOT_STEPS)[number];

/** Bounds for every number in the section (the DTO and the reader both clamp to these). */
export const ONLINE_BOOKING_LIMITS = {
  /** How long a table is held for one booking (minutes). */
  durationMin: 30,
  durationMax: 300,
  /** Largest party a guest can book online (bigger parties call). */
  partySizeMax: 50,
  /** Minimum notice before a slot (minutes). */
  leadMax: 7 * 24 * 60,
  /** How far ahead the date strip goes (days). */
  daysAheadMin: 1,
  daysAheadMax: 90,
  /** Bookings starting in one slot (any source, still live). */
  perSlotMax: 100,
  /** Covers (people) starting in one slot. */
  coversPerSlotMax: 1000,
  /** Live online bookings one phone may hold for one date. */
  perPhonePerDayMax: 10,
  /** Guest cancel cut-off before the slot (minutes). */
  cancelCutoffMax: 7 * 24 * 60,
  /** Last seating this many minutes before closing. */
  lastSeatingMax: 6 * 60,
  /** The owner's note shown on the booking page. */
  noteMax: 300,
  /** The guest's note to the restaurant. */
  guestNoteMax: 300,
  /** The name the guest gives for the booking. */
  guestNameMax: 60,
} as const;

export interface OnlineBookingSettings {
  /** Off until the owner turns it on (and the business has `reservations`). */
  enabled: boolean;
  mode: OnlineBookingMode;
  slotMinutes: OnlineBookingSlotStep;
  /** Table time per booking; also the reservation's `duration`. */
  durationMinutes: number;
  minPartySize: number;
  maxPartySize: number;
  /** A slot must start at least this long from now. */
  leadMinutes: number;
  /** Today plus this many days are bookable. */
  maxDaysAhead: number;
  /** Live bookings (any source) that may start in one slot. */
  maxBookingsPerSlot: number;
  /** Covers that may start in one slot; null = no cover cap. */
  maxCoversPerSlot: number | null;
  /** Live online bookings one phone may hold on one date. */
  maxPerPhonePerDay: number;
  /** The guest can cancel on the tracker until this long before the slot. */
  cancelCutoffMinutes: number;
  /** No slot starts later than this long before closing. */
  lastSeatingMinutes: number;
  /** Shown on the booking page ("Tables are held for 15 minutes"). */
  note: string | null;
  noteTranslations?: StorefrontTextTranslations;
}

export const DEFAULT_ONLINE_BOOKING_SETTINGS: OnlineBookingSettings = {
  enabled: false,
  mode: 'request',
  slotMinutes: 30,
  durationMinutes: 90,
  minPartySize: 1,
  maxPartySize: 8,
  leadMinutes: 60,
  maxDaysAhead: 30,
  maxBookingsPerSlot: 4,
  maxCoversPerSlot: null,
  maxPerPhonePerDay: 1,
  cancelCutoffMinutes: 120,
  lastSeatingMinutes: 60,
  note: null,
};

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function int(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
}

/**
 * `settings.onlineBooking` read leniently: never throws; anything missing or
 * out of bounds falls back to its default, field by field. A minimum party
 * above the maximum takes the maximum.
 */
export function resolveOnlineBookingSettings(raw: unknown): OnlineBookingSettings {
  const d = DEFAULT_ONLINE_BOOKING_SETTINGS;
  const L = ONLINE_BOOKING_LIMITS;
  const r = obj(raw);
  const maxPartySize = int(r.maxPartySize, 1, L.partySizeMax, d.maxPartySize);
  const minPartySize = Math.min(int(r.minPartySize, 1, L.partySizeMax, d.minPartySize), maxPartySize);
  const noteRaw = cleanGuestText(r.note, { multiline: true }).slice(0, L.noteMax).trim();
  const note = noteRaw || null;
  const noteTranslations = note ? resolveTextTranslations(r.noteTranslations, L.noteMax, true) : undefined;
  return {
    enabled: r.enabled === true,
    mode: (ONLINE_BOOKING_MODES as readonly unknown[]).includes(r.mode) ? (r.mode as OnlineBookingMode) : d.mode,
    slotMinutes: (ONLINE_BOOKING_SLOT_STEPS as readonly unknown[]).includes(r.slotMinutes)
      ? (r.slotMinutes as OnlineBookingSlotStep)
      : d.slotMinutes,
    durationMinutes: int(r.durationMinutes, L.durationMin, L.durationMax, d.durationMinutes),
    minPartySize,
    maxPartySize,
    leadMinutes: int(r.leadMinutes, 0, L.leadMax, d.leadMinutes),
    maxDaysAhead: int(r.maxDaysAhead, L.daysAheadMin, L.daysAheadMax, d.maxDaysAhead),
    maxBookingsPerSlot: int(r.maxBookingsPerSlot, 1, L.perSlotMax, d.maxBookingsPerSlot),
    maxCoversPerSlot: r.maxCoversPerSlot === null ? null : int(r.maxCoversPerSlot, 1, L.coversPerSlotMax, 0) || null,
    maxPerPhonePerDay: int(r.maxPerPhonePerDay, 1, L.perPhonePerDayMax, d.maxPerPhonePerDay),
    cancelCutoffMinutes: int(r.cancelCutoffMinutes, 0, L.cancelCutoffMax, d.cancelCutoffMinutes),
    lastSeatingMinutes: int(r.lastSeatingMinutes, 0, L.lastSeatingMax, d.lastSeatingMinutes),
    note,
    ...(noteTranslations && { noteTranslations }),
  };
}

/**
 * The settings a guest actually books against, clamped to what the floor can
 * seat (QA-8 P2-1): a business with three 2-seat tables must never confirm a
 * party of 8.
 *
 * `tableSeats` is each bookable table's capacity (the API passes every table
 * that isn't out of service). With no tables set up nothing is
 * clamped: the business takes bookings without a floor plan.
 *
 * - Party: an explicit owner maximum stays authoritative but can't pass the
 *   seats on the whole floor (tables can be pushed together, so not the
 *   largest table); with no explicit maximum the default becomes the largest
 *   table, never more than the default.
 * - Covers per slot: an explicit cap is clamped to the floor's seats; no cap
 *   becomes the floor's seats.
 * - A minimum above the clamped maximum takes the maximum.
 */
export function bookingSettingsForSeating(
  settings: OnlineBookingSettings,
  raw: unknown,
  tableSeats: readonly number[],
): OnlineBookingSettings {
  const seats = tableSeats.filter((c) => Number.isInteger(c) && c > 0);
  if (seats.length === 0) return settings;
  const total = seats.reduce((n, c) => n + c, 0);
  const largest = Math.max(...seats);
  const r = obj(raw);
  const explicitParty = typeof r.maxPartySize === 'number' && settings.maxPartySize === r.maxPartySize;
  const maxPartySize = Math.max(1, explicitParty ? Math.min(settings.maxPartySize, total) : Math.min(settings.maxPartySize, largest));
  return {
    ...settings,
    maxPartySize,
    minPartySize: Math.min(settings.minPartySize, maxPartySize),
    maxCoversPerSlot: settings.maxCoversPerSlot === null ? total : Math.min(settings.maxCoversPerSlot, total),
  };
}

// ── Dates and times ─────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A real calendar date written `YYYY-MM-DD`. */
export function isBookingDate(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** `HH:mm`, 24 h. */
export function isBookingTime(v: unknown): v is string {
  return typeof v === 'string' && TIME_RE.test(v);
}

/** `HH:mm` → minutes from midnight. */
export function bookingTimeToMinutes(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

/** Minutes from midnight (0–1439) → `HH:mm`. */
export function minutesToBookingTime(minutes: number): string {
  const m = ((minutes % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Whole days from `from` to `to` (both `YYYY-MM-DD`); negative when `to` is earlier. */
export function bookingDaysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** `YYYY-MM-DD` plus `days`. */
export function addBookingDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The bookable dates: today (outlet time) through `maxDaysAhead` days on. */
export function bookingDateRange(today: string, settings: Pick<OnlineBookingSettings, 'maxDaysAhead'>): string[] {
  const out: string[] = [];
  for (let i = 0; i <= settings.maxDaysAhead; i++) out.push(addBookingDays(today, i));
  return out;
}

// ── Slots ───────────────────────────────────────────────────────────────

/** An opening window on the date, wall-clock minutes from its midnight (may start < 0 or end > 1440). */
export interface BookingMinuteWindow {
  start: number;
  end: number;
}

/** A live booking already taking a slot (any source). */
export interface BookingSlotLoad {
  /** `HH:mm` the booking starts. */
  time: string;
  partySize: number;
}

export type BookingSlotUnavailable = 'full' | 'too_soon';

export interface BookingSlot {
  /** `HH:mm` on the date. */
  time: string;
  available: boolean;
  /** Why it can't be booked (only when `available` is false). */
  reason?: BookingSlotUnavailable;
}

export type BookingDateProblem = 'invalid_date' | 'past' | 'too_far';

/**
 * Whether a date can be booked at all, given today in the outlet's zone.
 * Null when it can.
 */
export function bookingDateProblem(
  date: string,
  today: string,
  settings: Pick<OnlineBookingSettings, 'maxDaysAhead'>,
): BookingDateProblem | null {
  if (!isBookingDate(date)) return 'invalid_date';
  const ahead = bookingDaysBetween(today, date);
  if (ahead < 0) return 'past';
  if (ahead > settings.maxDaysAhead) return 'too_far';
  return null;
}

/**
 * The slot grid for one date. Pure: the caller supplies the date's opening
 * windows (wall-clock minutes, from `settings.businessHours` in the outlet's
 * zone), "now" as minutes from the date's midnight in the outlet's zone
 * (negative or > 1440 when the date is not today; `null` = not today and in
 * the future), and the live bookings on the date.
 *
 * - Slots step by `slotMinutes` from each window's start, rounded up to the
 *   step, and stay on the date itself (a window spilling from yesterday
 *   counts only from 00:00; one running past midnight stops at 23:59).
 * - The last slot starts `lastSeatingMinutes` before the window closes.
 * - A slot sooner than `leadMinutes` from now is `too_soon`.
 * - A slot with `maxBookingsPerSlot` live bookings starting in it, or whose
 *   covers plus this party would pass `maxCoversPerSlot`, is `full`.
 *
 * No windows (closed, or hours never set) = no slots: a booking page must not
 * offer a time the business never said it is open.
 */
export function bookingSlots(input: {
  windows: readonly BookingMinuteWindow[];
  settings: Pick<
    OnlineBookingSettings,
    'slotMinutes' | 'leadMinutes' | 'lastSeatingMinutes' | 'maxBookingsPerSlot' | 'maxCoversPerSlot'
  >;
  nowMinutes: number | null;
  partySize: number;
  load: readonly BookingSlotLoad[];
}): BookingSlot[] {
  const { settings, partySize } = input;
  const step = settings.slotMinutes;
  const starts = new Set<number>();
  for (const w of input.windows) {
    const from = Math.max(0, Math.ceil(w.start / step) * step);
    const last = Math.min(1439, w.end - settings.lastSeatingMinutes);
    for (let t = from; t <= last; t += step) starts.add(t);
  }
  const counts = new Map<string, { bookings: number; covers: number }>();
  for (const b of input.load) {
    const c = counts.get(b.time) ?? { bookings: 0, covers: 0 };
    c.bookings += 1;
    c.covers += Math.max(0, b.partySize);
    counts.set(b.time, c);
  }
  const earliest = input.nowMinutes === null ? -Infinity : input.nowMinutes + settings.leadMinutes;
  return [...starts]
    .sort((a, b) => a - b)
    .map((t) => {
      const time = minutesToBookingTime(t);
      if (t < earliest) return { time, available: false, reason: 'too_soon' as const };
      const c = counts.get(time) ?? { bookings: 0, covers: 0 };
      const full =
        c.bookings >= settings.maxBookingsPerSlot ||
        (settings.maxCoversPerSlot !== null && c.covers + partySize > settings.maxCoversPerSlot);
      return full ? { time, available: false, reason: 'full' as const } : { time, available: true };
    });
}

// ── The guest's cancel window and review ────────────────────────────────

/** The instant the guest can no longer cancel on the tracker. */
export function bookingCancelDeadline(startsAt: Date, cancelCutoffMinutes: number): Date {
  return new Date(startsAt.getTime() - cancelCutoffMinutes * 60_000);
}

/** Statuses a guest may still cancel from (the staff haven't seated them yet). */
export const GUEST_CANCELLABLE_BOOKING_STATUSES = ['pending', 'confirmed'] as const;

export type BookingCancelProblem = 'status' | 'cutoff';

/** Null when the guest may cancel now; otherwise why not. */
export function bookingCancelProblem(
  booking: { status: string; startsAt: Date },
  cancelCutoffMinutes: number,
  now: Date,
): BookingCancelProblem | null {
  if (!(GUEST_CANCELLABLE_BOOKING_STATUSES as readonly string[]).includes(booking.status)) return 'status';
  if (now.getTime() >= bookingCancelDeadline(booking.startsAt, cancelCutoffMinutes).getTime()) return 'cutoff';
  return null;
}

/** A booking can be reviewed once the party was seated (the visit happened). */
export const REVIEWABLE_BOOKING_STATUSES = ['seated', 'completed'] as const;

export type BookingReviewEligibility = 'ok' | 'not_yet' | 'window_closed';

/** The same 30 days as an order, counted from the booked slot. */
export function bookingReviewWindowEndsAt(startsAt: Date): Date {
  return new Date(startsAt.getTime() + REVIEW_WINDOW_DAYS * 86_400_000);
}

export function bookingReviewEligibility(
  booking: { status: string; startsAt: Date },
  now: Date,
): BookingReviewEligibility {
  if (!(REVIEWABLE_BOOKING_STATUSES as readonly string[]).includes(booking.status)) return 'not_yet';
  if (now.getTime() >= bookingReviewWindowEndsAt(booking.startsAt).getTime()) return 'window_closed';
  return 'ok';
}

/** Who ended a booking (`reservations.cancelled_by`). */
export const BOOKING_CANCELLED_BY = ['guest', 'staff'] as const;
export type BookingCancelledBy = (typeof BOOKING_CANCELLED_BY)[number];

/** The guest notification moments a booking has (CX10 templates). */
export const BOOKING_EVENTS = ['booking_requested', 'booking_confirmed', 'booking_cancelled'] as const;
export type BookingEvent = (typeof BOOKING_EVENTS)[number];

/** The tracker link stays readable this long after the booked date (then the token is cleared). */
export const BOOKING_TRACKER_DAYS = RETENTION.bookingTrackerDays;
