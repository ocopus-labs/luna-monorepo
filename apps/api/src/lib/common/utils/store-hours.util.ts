/**
 * "Is the store taking orders right now, and if not, when does it open?" for
 * the public storefront (BE-24, PRD 06 ONL-FR-09, Q2).
 *
 * The server answers; the client never evaluates `settings.businessHours`. The
 * windows come from `businessHoursWindowsFor`, read in the outlet's own
 * timezone, so a browser in UTC sees the same "Opens at 11:00" as one in
 * Kolkata.
 *
 * Unconfigured hours read as open (the same fail-open default as `isOpenNow`):
 * a business that has just signed up and never set hours must still be able to
 * take an online order. A business that has configured hours and is shut on
 * every day of the coming week is closed with no `nextOpenAt`.
 *
 * Imports `date.util` and `business-hours.util` directly rather than through
 * the `src/lib/common` barrel, which pulls in ESM-only Better Auth code that
 * ts-jest cannot load.
 */

import {
  businessHoursWindowsFor,
  hasBusinessHours,
  type BusinessHours,
} from './business-hours.util';
import {
  calendarDayOf,
  formatDateOnlyInTz,
  isValidTimeZone,
  shiftCalendarDay,
  type CalendarDay,
  type InstantRange,
} from './date.util';

/** The launch default (India-only launch, decision 2026-10-06). */
export const DEFAULT_STORE_TIME_ZONE = 'Asia/Kolkata';

/** How far ahead to look for the next opening. */
const LOOKAHEAD_DAYS = 7;

export interface StoreOpenState {
  isOpen: boolean;
  /** ISO instant of the next opening when closed; null when open or never. */
  nextOpenAt: string | null;
  /** ISO instant the current window ends when open; null when unknown. */
  closesAt: string | null;
  /** False when the business never configured hours (always open). */
  hoursConfigured: boolean;
  /** The IANA zone the hours were read in. */
  timezone: string;
}

function isoDay(day: CalendarDay): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${day.year}-${pad(day.month)}-${pad(day.day)}`;
}

/**
 * The outlet's zone (the `Restaurant.timezone` column, which the business
 * module writes at creation), falling back to the launch default when it is
 * empty or not a real IANA zone.
 */
export function storeTimeZone(timezone: string | null | undefined): string {
  if (!timezone || !isValidTimeZone(timezone)) {
    return DEFAULT_STORE_TIME_ZONE;
  }
  return timezone;
}

export function storeOpenState(
  hours: BusinessHours | null | undefined,
  timezone: string | null | undefined,
  now: Date = new Date(),
): StoreOpenState {
  const tz = storeTimeZone(timezone);
  if (!hasBusinessHours(hours)) {
    return {
      isOpen: true,
      nextOpenAt: null,
      closesAt: null,
      hoursConfigured: false,
      timezone: tz,
    };
  }

  const today = calendarDayOf(formatDateOnlyInTz(now, tz));
  const windows: InstantRange[] = [];
  for (let d = 0; d <= LOOKAHEAD_DAYS; d++) {
    windows.push(
      ...businessHoursWindowsFor(hours, tz, isoDay(shiftCalendarDay(today, d))),
    );
  }
  const t = now.getTime();

  const containing = windows.filter(
    (w) => w.start.getTime() <= t && t < w.end.getTime(),
  );
  if (containing.length > 0) {
    const closesAt = Math.max(...containing.map((w) => w.end.getTime()));
    return {
      isOpen: true,
      nextOpenAt: null,
      closesAt: new Date(closesAt).toISOString(),
      hoursConfigured: true,
      timezone: tz,
    };
  }

  const upcoming = windows
    .map((w) => w.start.getTime())
    .filter((s) => s > t)
    .sort((a, b) => a - b);
  return {
    isOpen: false,
    nextOpenAt: upcoming.length ? new Date(upcoming[0]).toISOString() : null,
    closesAt: null,
    hoursConfigured: true,
    timezone: tz,
  };
}
