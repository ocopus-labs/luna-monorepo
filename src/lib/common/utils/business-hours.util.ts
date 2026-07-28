/**
 * Opening hours as bookable time, rather than as a badge.
 *
 * `settings.businessHours` is an untyped blob on `Restaurant.settings`: a flat
 * map of capitalised English weekday name to `{ open, close, isClosed }`, with
 * `HH:mm` values. Nothing validates its inner shape -- the DTO carries a bare
 * `@IsObject()` -- so every consumer has to parse it defensively.
 *
 * There is already one consumer, `isOpenNow` in `modules/account/account.util.ts`,
 * which answers "is this outlet open right now" for the multi-outlet dashboard.
 * It is deliberately **fail-open**: an outlet with no configured hours reads as
 * open, because showing every unconfigured outlet as shut would be worse than
 * the reverse.
 *
 * That default is right for a badge and wrong for a booking. This module answers
 * the different question the availability engine asks -- *which instants on this
 * date is the business open* -- and returns an empty list when it cannot tell.
 * An empty list means "no windows", and the caller decides what that means;
 * it must never mean "all day".
 *
 * Imports `date.util` directly rather than through the `src/lib/common` barrel:
 * that barrel re-exports the ESM-only Better Auth decorators, which ts-jest
 * cannot load, and this module has to stay cheap to unit-test.
 */

import {
  calendarDayOf,
  minutesOfDay,
  shiftCalendarDay,
  weekdayIndexOf,
  zonedWallClockToUtc,
  type CalendarDay,
  type InstantRange,
} from './date.util';

/** 0 = Sunday, matching `weekdayIndexOf`. */
const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

export interface BusinessHoursEntry {
  open?: string;
  close?: string;
  isClosed?: boolean;
}

export interface BusinessHours {
  [day: string]: BusinessHoursEntry | undefined;
}

/**
 * Day keys are written `Monday`…`Sunday` by the settings UI, but nothing
 * enforces that -- the DTO validates only that `businessHours` is an object, so
 * an API-written or seeded tenant may hold `monday`. Both spellings already
 * exist in the repo's own fixtures. A casing mismatch would degrade silently to
 * "closed all day", which for bookings means an outlet that can take none.
 */
function entryFor(
  hours: BusinessHours,
  day: CalendarDay,
): BusinessHoursEntry | undefined {
  const name = DAY_NAMES[weekdayIndexOf(day)];
  const direct = hours[name];
  if (direct) return direct;

  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(hours)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/** The window a single day's entry opens, or `null` if it opens none. */
function windowFor(
  hours: BusinessHours,
  day: CalendarDay,
  timeZone: string,
): { range: InstantRange; crossesMidnight: boolean } | null {
  const entry = entryFor(hours, day);
  if (!entry || entry.isClosed) return null;

  const open = minutesOfDay(entry.open);
  const close = minutesOfDay(entry.close);
  if (open === null || close === null) return null;

  // Equal endpoints are a zero-length window, not a 24-hour one. Treating
  // `09:00`-`09:00` as "open all day" would let a booking be made on what is
  // almost certainly a data-entry mistake.
  if (open === close) return null;

  const crossesMidnight = close < open;
  const endDay = crossesMidnight ? shiftCalendarDay(day, 1) : day;

  return {
    crossesMidnight,
    range: {
      start: zonedWallClockToUtc(
        day.year,
        day.month,
        day.day,
        timeZone,
        Math.floor(open / 60),
        open % 60,
      ),
      end: zonedWallClockToUtc(
        endDay.year,
        endDay.month,
        endDay.day,
        timeZone,
        Math.floor(close / 60),
        close % 60,
      ),
    },
  };
}

/**
 * Every half-open `[start, end)` instant range during which the outlet is open
 * on the given calendar date, resolved in the outlet's own timezone.
 *
 * Two windows can be returned for one date: a bar whose Saturday entry reads
 * `22:00`-`02:00` is open for the first two hours of Sunday as well, so the
 * previous day is consulted and included when it spills over. `isOpenNow` does
 * the same thing for the same reason.
 *
 * Returns `[]` for an unconfigured, closed, or unparseable day. That is the
 * deliberate difference from `isOpenNow`, which returns `true` in the
 * unconfigured case.
 *
 * The caller still owns two things this cannot know: whether a booking may
 * extend past the outlet's closing time, and whether a booking may cross
 * midnight at all. A window that crosses midnight is reported honestly here;
 * clamping it is the availability engine's decision.
 */
export function businessHoursWindowsFor(
  hours: BusinessHours | null | undefined,
  timeZone: string,
  day: Date | string,
): InstantRange[] {
  if (!hours || typeof hours !== 'object') return [];

  const today = calendarDayOf(day);
  const yesterday = shiftCalendarDay(today, -1);
  const windows: InstantRange[] = [];

  // Yesterday only matters if it runs past its own midnight into today.
  const spilled = windowFor(hours, yesterday, timeZone);
  if (spilled?.crossesMidnight) windows.push(spilled.range);

  const own = windowFor(hours, today, timeZone);
  if (own) windows.push(own.range);

  return windows.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/**
 * True if the outlet is open across the whole of `[start, end)` on that date.
 *
 * A booking must sit inside one window, not be covered by the union of two --
 * a bar open `22:00`-`02:00` and again `10:00`-`14:00` is shut in between, and
 * a booking spanning the gap is not servable.
 */
export function isWithinBusinessHours(
  hours: BusinessHours | null | undefined,
  timeZone: string,
  day: Date | string,
  start: Date,
  end: Date,
): boolean {
  return businessHoursWindowsFor(hours, timeZone, day).some(
    (w) =>
      w.start.getTime() <= start.getTime() && w.end.getTime() >= end.getTime(),
  );
}
