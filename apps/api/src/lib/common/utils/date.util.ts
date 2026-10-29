/**
 * Timezone-aware day boundaries.
 *
 * Every reporting bug of the "today's data shows as yesterday" family comes
 * from one of three mistakes:
 *
 *   1. `d.setHours(0,0,0,0)` -- midnight in the *server's* zone, which has
 *      nothing to do with the outlet's business day. On a UTC host an IST
 *      outlet loses its first 5.5 hours to yesterday; a US outlet pushes its
 *      evening into tomorrow.
 *   2. `new Date('2026-07-19')` -- ECMA-262 parses a bare date as *UTC*
 *      midnight, so a client-supplied range silently means something different
 *      from a server-computed one.
 *   3. `EXTRACT(HOUR FROM created_at)` -- buckets in the database session's
 *      zone, shifting every peak-hours chart.
 *
 * The fix is to make the outlet's zone an explicit argument everywhere. These
 * helpers take an IANA zone (`Restaurant.timezone`) and return **UTC instants**
 * suitable for comparing against `created_at`, which is stored as UTC.
 *
 * No dependency: Node's ICU carries the same IANA database a date library
 * would wrap. The DST-correctness that a library buys is covered here by the
 * two-pass resolution in `zonedWallClockToUtc` plus the unit tests in
 * `date.util.spec.ts`.
 *
 * Ranges are **half-open** -- `[start, end)`. The old code compared against an
 * inclusive `23:59:59.999`, which drops anything landing in the final
 * millisecond of a day. Use `>= start AND < end`, never `<= end`.
 */

/** Half-open instant range: `start` inclusive, `end` exclusive. */
export interface InstantRange {
  start: Date;
  end: Date;
}

export type DayPeriod =
  'today' | 'yesterday' | 'week' | 'month' | 'quarter' | 'year';

interface ZonedParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** `Intl.DateTimeFormat` construction is expensive; these are immutable. */
const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let fmt = FORMATTER_CACHE.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    FORMATTER_CACHE.set(timeZone, fmt);
  }
  return fmt;
}

/**
 * True if `timeZone` is a zone this runtime recognises. Use before persisting
 * a user-supplied value -- an unknown zone makes every later call throw.
 */
export function isValidTimeZone(timeZone: string): boolean {
  // Constructing an Intl.DateTimeFormat costs ~50 µs and this runs several
  // times per request on hot paths (order numbers, stats, home), so answers
  // are memoised. Bounded, because the argument can come from a request.
  const known = TIME_ZONE_VALIDITY.get(timeZone);
  if (known !== undefined) return known;
  let valid: boolean;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    valid = true;
  } catch {
    valid = false;
  }
  if (TIME_ZONE_VALIDITY.size >= TIME_ZONE_VALIDITY_MAX) {
    TIME_ZONE_VALIDITY.clear();
  }
  TIME_ZONE_VALIDITY.set(timeZone, valid);
  return valid;
}

const TIME_ZONE_VALIDITY = new Map<string, boolean>();
const TIME_ZONE_VALIDITY_MAX = 1000;

/** Wall-clock reading of `instant` as observed in `timeZone`. */
function zonedPartsOf(instant: Date, timeZone: string): ZonedParts {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const get = (type: string): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : 0;
  };
  // `hour12: false` yields hour 24 at midnight in some ICU versions.
  const hour = get('hour') % 24;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
    second: get('second'),
  };
}

/**
 * Offset in ms such that `instant + offset` equals the zone's wall clock read
 * as if it were UTC. Positive east of Greenwich.
 */
function zoneOffsetMs(instant: Date, timeZone: string): number {
  const p = zonedPartsOf(instant, timeZone);
  const asIfUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second,
  );
  // formatToParts truncates to whole seconds; ignore sub-second drift by
  // rounding the source instant down to its second as well.
  return asIfUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * The UTC instant at which the given wall-clock time occurs in `timeZone`.
 *
 * The offset depends on the instant, but the instant is what we're solving
 * for, so this iterates: guess using the offset at the naive timestamp, then
 * re-read the offset at that guess. Each candidate is then *verified* by
 * reading it back -- a DST transition means a wall clock can occur twice or
 * not at all, and an unverified guess is how a day ends up 0 hours long.
 *
 *   - Both candidates valid (ambiguous, clocks went back): take the earlier.
 *     For a day boundary this keeps the day whole -- the later choice would
 *     drop the repeated hour's orders out of every report.
 *   - Exactly one valid: take it.
 *   - Neither valid (gap, clocks jumped forward over this wall time): take the
 *     later, which is the transition instant itself -- the first moment the
 *     requested day exists. Zones that spring forward *at midnight*
 *     (America/Santiago, America/Havana) hit this on their transition day, and
 *     without it `startOfDayInTz` returns 23:00 on the *previous* day.
 */
export function zonedWallClockToUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string,
  hour = 0,
  minute = 0,
  second = 0,
): Date {
  // Date.UTC normalises overflow (month 13, day 32) for us; read the target
  // back out of it so the verification below compares like with like.
  const naive = Date.UTC(year, month - 1, day, hour, minute, second);
  const target = new Date(naive);

  const first = naive - zoneOffsetMs(target, timeZone);
  const second_ = naive - zoneOffsetMs(new Date(first), timeZone);

  const lands = (ts: number): boolean => {
    const p = zonedPartsOf(new Date(ts), timeZone);
    return (
      p.year === target.getUTCFullYear() &&
      p.month === target.getUTCMonth() + 1 &&
      p.day === target.getUTCDate() &&
      p.hour === target.getUTCHours() &&
      p.minute === target.getUTCMinutes()
    );
  };

  const firstOk = lands(first);
  const secondOk = lands(second_);

  if (firstOk && secondOk) return new Date(Math.min(first, second_));
  if (secondOk) return new Date(second_);
  if (firstOk) return new Date(first);
  return new Date(Math.max(first, second_));
}

/** UTC instant of midnight starting the calendar day that contains `instant`. */
export function startOfDayInTz(instant: Date, timeZone: string): Date {
  const p = zonedPartsOf(instant, timeZone);
  return zonedWallClockToUtc(p.year, p.month, p.day, timeZone);
}

/**
 * Shift by whole calendar days on the *wall clock*, then re-resolve. Not the
 * same as adding 86_400_000 ms: a DST boundary makes some local days 23 or 25
 * hours long, and naive ms arithmetic drifts the boundary by an hour.
 */
export function addDaysInTz(
  instant: Date,
  days: number,
  timeZone: string,
): Date {
  const p = zonedPartsOf(instant, timeZone);
  return zonedWallClockToUtc(
    p.year,
    p.month,
    p.day + days,
    timeZone,
    p.hour,
    p.minute,
    p.second,
  );
}

/** Shift by whole calendar months on the wall clock. */
export function addMonthsInTz(
  instant: Date,
  months: number,
  timeZone: string,
): Date {
  const p = zonedPartsOf(instant, timeZone);
  return zonedWallClockToUtc(
    p.year,
    p.month + months,
    p.day,
    timeZone,
    p.hour,
    p.minute,
    p.second,
  );
}

/**
 * Midnight of the calendar day `dayDelta` days from the one containing
 * `instant`.
 *
 * Day *boundaries* must be built with this, not with `addDaysInTz`. The latter
 * preserves time-of-day, which is right for its own name but wrong here: on a
 * zone that springs forward at midnight the day starts at 01:00, and adding 24
 * wall-clock hours to that overshoots an hour into the following day.
 */
export function startOfDayOffsetInTz(
  instant: Date,
  dayDelta: number,
  timeZone: string,
): Date {
  const p = zonedPartsOf(instant, timeZone);
  return zonedWallClockToUtc(p.year, p.month, p.day + dayDelta, timeZone);
}

/** Midnight of the day `monthDelta` months from the one containing `instant`. */
export function startOfMonthOffsetInTz(
  instant: Date,
  monthDelta: number,
  timeZone: string,
): Date {
  const p = zonedPartsOf(instant, timeZone);
  return zonedWallClockToUtc(p.year, p.month + monthDelta, p.day, timeZone);
}

/** Half-open range covering the calendar day that contains `instant`. */
export function dayRangeInTz(instant: Date, timeZone: string): InstantRange {
  return {
    start: startOfDayOffsetInTz(instant, 0, timeZone),
    end: startOfDayOffsetInTz(instant, 1, timeZone),
  };
}

/**
 * Resolve a reporting period against an outlet's zone.
 *
 * Window semantics are deliberately unchanged from the code this replaces:
 * `week`/`month`/`quarter`/`year` are *rolling* windows ending at the close of
 * today, not calendar-to-date. Switching them to calendar periods would move
 * every historical number a business has already looked at -- worth doing
 * consciously, not as a side effect of a timezone fix.
 *
 * CH-FX3: `week` is the last 7 days including today (6 days back), as the
 * app's "Last 7 days" (`7d` in `account.util.ts`, the finance presets).
 * It used to start 7 days back: 8 calendar days.
 */
export function rangeForPeriod(
  period: DayPeriod,
  timeZone: string,
  now: Date = new Date(),
): InstantRange {
  const todayStart = startOfDayOffsetInTz(now, 0, timeZone);
  const tomorrowStart = startOfDayOffsetInTz(now, 1, timeZone);

  switch (period) {
    case 'today':
      return { start: todayStart, end: tomorrowStart };
    case 'yesterday':
      return {
        start: startOfDayOffsetInTz(now, -1, timeZone),
        end: todayStart,
      };
    case 'week':
      return {
        start: startOfDayOffsetInTz(now, -6, timeZone),
        end: tomorrowStart,
      };
    case 'month':
      return {
        start: startOfMonthOffsetInTz(now, -1, timeZone),
        end: tomorrowStart,
      };
    case 'quarter':
      return {
        start: startOfMonthOffsetInTz(now, -3, timeZone),
        end: tomorrowStart,
      };
    case 'year':
      return {
        start: startOfMonthOffsetInTz(now, -12, timeZone),
        end: tomorrowStart,
      };
  }
}

/**
 * Calendar date (`YYYY-MM-DD`) of `instant` as seen in `timeZone`.
 *
 * This is the correct key for a `@db.Date` column such as
 * `AnalyticsDaily.date`. Writing a server-local midnight `Date` there instead
 * lets Postgres truncate it in UTC, which files the rollup under the wrong day.
 */
export function formatDateOnlyInTz(instant: Date, timeZone: string): string {
  const p = zonedPartsOf(instant, timeZone);
  const mm = String(p.month).padStart(2, '0');
  const dd = String(p.day).padStart(2, '0');
  return `${p.year}-${mm}-${dd}`;
}

/** Wall-clock `HH:mm` (24 h) of `instant` in `timeZone`, e.g. for CSV exports. */
export function formatTimeInTz(instant: Date, timeZone: string): string {
  const p = zonedPartsOf(instant, timeZone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/**
 * The value to write to (or look up in) a Postgres `DATE` column for the
 * calendar day `instant` falls on in `timeZone`.
 *
 * A `@db.Date` column carries no time and no offset, and Prisma truncates the
 * `Date` it is handed **in UTC**. Passing a server-local midnight therefore
 * files the row under the previous day on any negative-offset host. That is
 * especially quiet for `AnalyticsDaily`, which is uniquely keyed on
 * `(businessId, date)`: the rollup updates the *wrong* row idempotently, so
 * the mistake never raises an error -- it just reports yesterday's totals.
 *
 * Returns UTC midnight of the outlet's calendar date, which truncates to
 * exactly that date.
 */
export function dateOnlyKeyInTz(instant: Date, timeZone: string): Date {
  return new Date(`${formatDateOnlyInTz(instant, timeZone)}T00:00:00.000Z`);
}

/**
 * Interpret a bare `YYYY-MM-DD` as midnight **in the outlet's zone**.
 *
 * `new Date('2026-07-19')` would read it as UTC midnight instead, which is how
 * a client-supplied range ends up meaning a different window than the server's
 * own. Throws on malformed input rather than yielding an Invalid Date that
 * silently poisons a query.
 */
export function parseDateOnlyInTz(dateStr: string, timeZone: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) {
    throw new Error(
      `Expected a YYYY-MM-DD date, received "${dateStr}". Timestamps must be resolved against an outlet timezone, not parsed as UTC.`,
    );
  }
  const [, y, m, d] = match;
  return zonedWallClockToUtc(Number(y), Number(m), Number(d), timeZone);
}

/**
 * `HH:mm`, 24-hour, zero-padded. The wire format for every wall-clock field in
 * the system -- `Shift.startTime`/`endTime`, `ShiftTemplate`, and the
 * `settings.businessHours` blob. Shared so a fourth spelling cannot appear.
 *
 * Note it forbids `24:00`: an end-of-day boundary is `23:59`, or the window is
 * expressed as crossing midnight.
 */
export const WALL_CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A calendar date with no time and no offset. */
export interface CalendarDay {
  year: number;
  month: number; // 1-12
  day: number;
}

/**
 * Read a calendar date out of either a `YYYY-MM-DD` string or a `@db.Date`
 * value.
 *
 * The `Date` branch reads **UTC** components deliberately. Prisma hands back a
 * `@db.Date` column as UTC midnight, so `getFullYear()` on a negative-offset
 * host returns the *previous* day -- the same class of bug `dateOnlyKeyInTz`
 * exists to prevent on the way in. Do not "fix" this by routing it through
 * `formatDateOnlyInTz`: a bare calendar date has no zone to be converted from.
 */
export function calendarDayOf(day: Date | string): CalendarDay {
  if (typeof day === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
    if (!match) {
      throw new Error(
        `Expected a YYYY-MM-DD date, received "${day}". Timestamps must be resolved against an outlet timezone, not parsed as UTC.`,
      );
    }
    return {
      year: Number(match[1]),
      month: Number(match[2]),
      day: Number(match[3]),
    };
  }
  if (Number.isNaN(day.getTime())) {
    throw new Error('Expected a valid Date, received an Invalid Date.');
  }
  return {
    year: day.getUTCFullYear(),
    month: day.getUTCMonth() + 1,
    day: day.getUTCDate(),
  };
}

/** The calendar date `delta` days from `day`. Pure arithmetic -- no zone, so no DST. */
export function shiftCalendarDay(day: CalendarDay, delta: number): CalendarDay {
  const shifted = new Date(Date.UTC(day.year, day.month - 1, day.day + delta));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/** 0 = Sunday. A calendar date has one weekday regardless of timezone. */
export function weekdayIndexOf(day: CalendarDay): number {
  return new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
}

/** Minutes past midnight for an `HH:mm` string, or `null` if unparseable. */
export function minutesOfDay(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * The UTC instant at which `HH:mm` on a given calendar date occurs in an
 * outlet's zone.
 *
 * This is the composition the whole scheduling surface needs and did not have.
 * `Shift.date` is a bare `@db.Date` and `Shift.startTime` is a bare string;
 * neither carries a zone, so a shift row is meaningless without
 * `Restaurant.timezone` and the two must be combined in exactly one place.
 * Before this there were three separate `HH:mm` parsers --
 * `account.util.ts`, `schedule.service.ts` (which returns `NaN` on bad input
 * and reports no conflict as a result), and one inlined in
 * `reservation.service.ts`.
 *
 * Throws on a malformed time rather than yielding an Invalid Date, because the
 * caller is about to write it to a booking.
 */
export function wallClockStringToUtc(
  day: Date | string,
  time: string,
  timeZone: string,
): Date {
  const trimmed = typeof time === 'string' ? time.trim() : '';
  if (!WALL_CLOCK_TIME_PATTERN.test(trimmed)) {
    throw new Error(
      `Expected a 24-hour HH:mm time, received "${String(time)}".`,
    );
  }
  const [hour, minute] = trimmed.split(':').map(Number);
  return wallClockMinutesToUtc(day, hour * 60 + minute, timeZone);
}

/**
 * Minutes past midnight that `instant` reads as on the outlet's wall clock.
 *
 * The inverse of `wallClockMinutesToUtc`, and the way to find out whether a
 * wall-clock time actually happened: a DST gap has no instant, so composing
 * 02:30 on a spring-forward day and reading it back returns 03:30. Round-trip
 * inequality is the only reliable signal that a requested local time does not
 * exist -- without it a slot grid emits the missing hour anyway, as a duplicate
 * of the hour after it and, once a duration is added, as a zero-length booking.
 */
export function wallClockMinutesOf(instant: Date, timeZone: string): number {
  const p = zonedPartsOf(instant, timeZone);
  return p.hour * 60 + p.minute;
}

/**
 * The UTC instant `minutes` after midnight of `day`, in the outlet's zone.
 *
 * `minutes` may sit outside `[0, 1440)` and is normalised onto the neighbouring
 * calendar date. That is what makes a window expressed relative to one day
 * usable: a bar open until `02:00` is `[1320, 1560)` on its own day and
 * `[-120, 120)` seen from the next, and slot arithmetic wants to add durations
 * without special-casing the boundary.
 *
 * Each result is resolved independently through `zonedWallClockToUtc` rather
 * than by adding milliseconds to a previous instant. That is the deliberate
 * choice: a booking grid is a local-time artefact -- the salon means 10:00,
 * 10:15, 10:30 as *they* experience them -- so on a DST day the grid stays
 * aligned to the wall clock and the day honestly holds an hour more or less
 * capacity than usual.
 */
export function wallClockMinutesToUtc(
  day: Date | string,
  minutes: number,
  timeZone: string,
): Date {
  if (!Number.isFinite(minutes)) {
    throw new Error(`Expected a finite minute offset, received ${minutes}.`);
  }
  const base = calendarDayOf(day);
  const dayDelta = Math.floor(minutes / 1440);
  const within = minutes - dayDelta * 1440;
  const target = dayDelta === 0 ? base : shiftCalendarDay(base, dayDelta);
  return zonedWallClockToUtc(
    target.year,
    target.month,
    target.day,
    timeZone,
    Math.floor(within / 60),
    within % 60,
  );
}

/**
 * Half-open range spanning two inclusive calendar dates in `timeZone`.
 * `end` lands on midnight *following* `endDateStr`, so the last day is whole.
 */
export function rangeForDateStrings(
  startDateStr: string,
  endDateStr: string,
  timeZone: string,
): InstantRange {
  const start = parseDateOnlyInTz(startDateStr, timeZone);
  const endDayStart = parseDateOnlyInTz(endDateStr, timeZone);
  return { start, end: startOfDayOffsetInTz(endDayStart, 1, timeZone) };
}
