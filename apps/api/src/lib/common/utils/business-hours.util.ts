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
  wallClockMinutesToUtc,
  weekdayIndexOf,
  type CalendarDay,
  type InstantRange,
} from './date.util';

/**
 * A wall-clock window on a nominated day, in minutes from that day's midnight.
 *
 * `start` may be negative and `end` may exceed 1440: a bar open `22:00`-`02:00`
 * is `[1320, 1560)` on its own day and `[-120, 120)` seen from the next. Keeping
 * the boundary in the numbers, rather than splitting windows at midnight, is
 * what lets slot arithmetic add a duration without a special case.
 *
 * Zone-free on purpose. `settings.businessHours` is wall-clock data; the outlet
 * timezone is needed only to turn these into instants.
 */
export interface MinuteWindow {
  start: number;
  end: number;
}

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

/**
 * The window a single day's entry opens, expressed in minutes from that day's
 * own midnight, or `null` if it opens none.
 */
function windowFor(
  hours: BusinessHours,
  day: CalendarDay,
): MinuteWindow | null {
  const entry = entryFor(hours, day);
  if (!entry || entry.isClosed) return null;

  const open = minutesOfDay(entry.open);
  const close = minutesOfDay(entry.close);
  if (open === null || close === null) return null;

  // Equal endpoints are a zero-length window, not a 24-hour one. Treating
  // `09:00`-`09:00` as "open all day" would let a booking be made on what is
  // almost certainly a data-entry mistake.
  if (open === close) return null;

  // A close at or before the open crosses midnight, so it lands on the
  // following day: 22:00-02:00 becomes [1320, 1560).
  return { start: open, end: close < open ? close + 1440 : close };
}

/**
 * Whether the outlet has said anything at all about when it is open.
 *
 * This is the distinction that decides what an empty window list *means*, and
 * they are not the same fact:
 *
 *  - configured, and shut on this day -> genuinely closed, offer nothing;
 *  - never configured -> the outlet has expressed no opinion, and treating
 *    silence as "shut" makes it permanently unbookable with no explanation.
 *
 * The second case is the normal state of a business that has just signed up:
 * `businessHours` is optional on the settings blob and the onboarding wizard
 * does not require it. Availability was intersecting staff shifts with an empty
 * set and returning nothing on every date, forever, for every such tenant.
 *
 * An object with no usable entries counts as unconfigured -- a `{}` written by
 * a settings save is silence, not a declaration that the business never opens.
 */
export function hasBusinessHours(
  hours: BusinessHours | null | undefined,
): boolean {
  if (!hours || typeof hours !== 'object') return false;
  return Object.values(hours).some(
    (entry) => entry != null && typeof entry === 'object',
  );
}

/**
 * Opening windows for a calendar date as wall-clock minute offsets from that
 * date's midnight, including any spillover from the previous day.
 *
 * This is the form the availability engine works in. Slot stepping is
 * wall-clock arithmetic, and doing it in minutes keeps DST out of the loop
 * entirely -- the offsets are the same on a 23-hour day as on any other, and
 * the single conversion to instants at the end is where the transition gets
 * accounted for exactly once.
 */
export function businessHoursMinuteWindowsFor(
  hours: BusinessHours | null | undefined,
  day: Date | string,
): MinuteWindow[] {
  if (!hours || typeof hours !== 'object') return [];

  const today = calendarDayOf(day);
  const windows: MinuteWindow[] = [];

  // Yesterday matters only where it runs past its own midnight into today,
  // which shows up here as an end beyond 1440. Rebased onto today, that is a
  // negative start.
  const spilled = windowFor(hours, shiftCalendarDay(today, -1));
  if (spilled && spilled.end > 1440) {
    windows.push({ start: spilled.start - 1440, end: spilled.end - 1440 });
  }

  const own = windowFor(hours, today);
  if (own) windows.push(own);

  return windows.sort((a, b) => a.start - b.start);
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
  return businessHoursMinuteWindowsFor(hours, day).map((w) => ({
    start: wallClockMinutesToUtc(day, w.start, timeZone),
    end: wallClockMinutesToUtc(day, w.end, timeZone),
  }));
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

/** `HH:mm`, 24 h. Mirrors `@ocopus/domain` WALL_CLOCK_TIME_PATTERN. */
const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

export type BusinessHoursProblem =
  | 'unknown_day'
  | 'not_an_object'
  | 'invalid_time'
  | 'same_open_close';

/**
 * Check `settings.businessHours` on write (BE-SET-06) and return it with the
 * day keys normalised to `Monday`…`Sunday`. The reader tolerates lower-case
 * keys for old rows; new writes stop producing them.
 *
 * Rules: every key is a weekday (any case, each at most once); an open day has
 * both times as `HH:mm` and they differ (a close at or before the open crosses
 * midnight, 22:00–02:00); a closed day may omit its times.
 */
export function normaliseBusinessHoursInput(
  input: unknown,
):
  | { ok: true; hours: Record<string, BusinessHoursEntry> }
  | { ok: false; day: string | null; reason: BusinessHoursProblem } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, day: null, reason: 'not_an_object' };
  }
  const out: Record<string, BusinessHoursEntry> = {};
  for (const [rawKey, rawEntry] of Object.entries(input)) {
    const day = DAY_NAMES.find((d) => d.toLowerCase() === rawKey.toLowerCase());
    if (!day || out[day]) return { ok: false, day: rawKey, reason: 'unknown_day' };
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      return { ok: false, day, reason: 'not_an_object' };
    }
    const entry = rawEntry as Record<string, unknown>;
    const isClosed = entry.isClosed === true;
    const open = typeof entry.open === 'string' ? entry.open : '';
    const close = typeof entry.close === 'string' ? entry.close : '';
    if (isClosed) {
      if ((open && !HH_MM.test(open)) || (close && !HH_MM.test(close))) {
        return { ok: false, day, reason: 'invalid_time' };
      }
    } else {
      if (!HH_MM.test(open) || !HH_MM.test(close)) {
        return { ok: false, day, reason: 'invalid_time' };
      }
      if (open === close) return { ok: false, day, reason: 'same_open_close' };
    }
    out[day] = { open, close, isClosed };
  }
  return { ok: true, hours: out };
}
