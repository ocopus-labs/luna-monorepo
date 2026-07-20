/**
 * Pure helpers for the account rollup: window resolution, chart bucketing and
 * open/closed derivation. Kept free of Prisma so they can be tested directly.
 */

// Imported from the util directly rather than the `src/lib/common` barrel: that
// barrel re-exports the ESM-only `@thallesp/nestjs-better-auth` decorators,
// which ts-jest cannot load, and these helpers are pure enough to test without
// stubbing an auth package.
import {
  InstantRange,
  formatDateOnlyInTz,
  startOfDayOffsetInTz,
  startOfMonthOffsetInTz,
} from 'src/lib/common/utils/date.util';
import { DashboardPeriod } from './interfaces';

/** A chart bucket: the day keys it covers and the label the axis renders. */
export interface DayBucket {
  label: string;
  days: string[];
}

export interface PeriodWindow {
  range: InstantRange;
  /** Immediately-preceding window of the same length, for `change`. */
  previous: InstantRange;
}

/**
 * Resolve a dashboard period against a timezone.
 *
 * `month`/`year` are **rolling** windows ending at the close of today, matching
 * `rangeForPeriod` in `date.util.ts`. Making them calendar-to-date here would
 * put two different definitions of "this month" in the product.
 */
export function windowForPeriod(
  period: DashboardPeriod,
  timeZone: string,
  now: Date = new Date(),
): PeriodWindow {
  const tomorrow = startOfDayOffsetInTz(now, 1, timeZone);

  switch (period) {
    case 'today': {
      const start = startOfDayOffsetInTz(now, 0, timeZone);
      return {
        range: { start, end: tomorrow },
        previous: {
          start: startOfDayOffsetInTz(now, -1, timeZone),
          end: start,
        },
      };
    }
    case '7d': {
      const start = startOfDayOffsetInTz(now, -6, timeZone);
      return {
        range: { start, end: tomorrow },
        previous: {
          start: startOfDayOffsetInTz(now, -13, timeZone),
          end: start,
        },
      };
    }
    case '30d': {
      const start = startOfDayOffsetInTz(now, -29, timeZone);
      return {
        range: { start, end: tomorrow },
        previous: {
          start: startOfDayOffsetInTz(now, -59, timeZone),
          end: start,
        },
      };
    }
    case 'month': {
      const start = startOfMonthOffsetInTz(now, -1, timeZone);
      return {
        range: { start, end: tomorrow },
        previous: {
          start: startOfMonthOffsetInTz(now, -2, timeZone),
          end: start,
        },
      };
    }
    case 'year': {
      const start = startOfMonthOffsetInTz(now, -12, timeZone);
      return {
        range: { start, end: tomorrow },
        previous: {
          start: startOfMonthOffsetInTz(now, -24, timeZone),
          end: start,
        },
      };
    }
  }
}

/** Every `YYYY-MM-DD` key the half-open range touches, in `timeZone`. */
export function dayKeysInRange(
  range: InstantRange,
  timeZone: string,
): string[] {
  const keys: string[] = [];
  let cursor = startOfDayOffsetInTz(range.start, 0, timeZone);
  // Guard against a pathological zone/range producing a non-advancing cursor.
  let guard = 0;
  while (cursor < range.end && guard++ < 800) {
    keys.push(formatDateOnlyInTz(cursor, timeZone));
    cursor = startOfDayOffsetInTz(cursor, 1, timeZone);
  }
  return keys;
}

/** Read a `YYYY-MM-DD` key back as a UTC-midnight Date, purely for labelling. */
function keyToDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`);
}

const WEEKDAY = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  timeZone: 'UTC',
});
const MONTH = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  timeZone: 'UTC',
});

/**
 * Group the window's days into axis buckets.
 *
 * The bar chart truncates any label over 3 characters, so every label here is
 * `Mon`, `Jan`, or a bare day-of-month.
 */
export function bucketsForPeriod(
  period: DashboardPeriod,
  days: string[],
): DayBucket[] {
  if (!days.length) return [];

  if (period === 'year') {
    // One bucket per calendar month present in the window.
    const byMonth = new Map<string, string[]>();
    for (const day of days) {
      const month = day.slice(0, 7);
      const group = byMonth.get(month);
      if (group) group.push(day);
      else byMonth.set(month, [day]);
    }
    return [...byMonth.entries()].map(([month, group]) => ({
      label: MONTH.format(keyToDate(`${month}-01`)),
      days: group,
    }));
  }

  if (period === '7d') {
    return days.map((day) => ({
      label: WEEKDAY.format(keyToDate(day)),
      days: [day],
    }));
  }

  // `30d` and `month`: chunk into at most 12-15 columns and label each with the
  // day-of-month it starts on.
  const target = period === '30d' ? 15 : 12;
  const size = Math.max(1, Math.ceil(days.length / target));
  const buckets: DayBucket[] = [];
  for (let i = 0; i < days.length; i += size) {
    const group = days.slice(i, i + size);
    buckets.push({
      label: String(Number(group[0].slice(8, 10))),
      days: group,
    });
  }
  return buckets;
}

/** The 12 hour-slots the `today` series renders, as `9a` … `8p`. */
export const TODAY_HOURS: number[] = Array.from(
  { length: 12 },
  (_, i) => i + 9,
);

export function hourLabel(hour: number): string {
  const suffix = hour < 12 ? 'a' : 'p';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}${suffix}`;
}

/** Hours the peak-hours chart covers, 09:00–21:00 inclusive. */
export const PEAK_HOURS: number[] = Array.from({ length: 13 }, (_, i) => i + 9);

/**
 * Fold an hour outside the rendered 9–20 window into the nearest edge bucket,
 * so the series still sums to the period total. Without this a 2am delivery
 * order is counted in `totals.revenue` but missing from every bar.
 */
export function clampToRenderedHour(hour: number): number {
  if (hour < TODAY_HOURS[0]) return TODAY_HOURS[0];
  if (hour > TODAY_HOURS[TODAY_HOURS.length - 1]) {
    return TODAY_HOURS[TODAY_HOURS.length - 1];
  }
  return hour;
}

/**
 * Signed percentage change.
 *
 * Returns `0` when there is no prior data rather than `null` or `Infinity` --
 * the KPI card hides its badge on `0`, which is the honest rendering of
 * "nothing to compare against".
 */
export function percentChange(current: number, previous: number): number {
  if (!previous) return 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/** Minutes past midnight for an `HH:MM` string, or `null` if unparseable. */
function minutesOfDay(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export interface BusinessHours {
  [day: string]: { open?: string; close?: string; isClosed?: boolean };
}

/**
 * Whether an outlet is open right now, per its own `settings.businessHours`
 * read in its own timezone.
 *
 * A window whose close is at or before its open is treated as crossing
 * midnight (a bar closing at 02:00), so the outlet stays open into the small
 * hours instead of reading as closed all day. Outlets with no configured hours
 * are reported open -- absence of configuration is not evidence of closure, and
 * showing every unconfigured outlet as shut would be worse than the reverse.
 */
export function isOpenNow(
  hours: BusinessHours | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): boolean {
  if (!hours || typeof hours !== 'object') return true;

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);

  const read = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? '';

  const today = read('weekday');
  const nowMinutes = (Number(read('hour')) % 24) * 60 + Number(read('minute'));

  const todayIndex = DAY_NAMES.indexOf(today);
  const yesterday =
    todayIndex >= 0 ? DAY_NAMES[(todayIndex + 6) % 7] : undefined;

  const withinDay = (
    day: string | undefined,
    minutes: number,
    spillover: boolean,
  ): boolean => {
    if (!day) return false;
    const entry = hours[day];
    if (!entry || entry.isClosed) return false;
    const open = minutesOfDay(entry.open);
    const close = minutesOfDay(entry.close);
    if (open === null || close === null) return false;

    if (close > open) {
      // Same-day window; a spillover check can never match one.
      return !spillover && minutes >= open && minutes < close;
    }
    // Crosses midnight.
    return spillover ? minutes < close : minutes >= open;
  };

  if (!hours[today] && !(yesterday && hours[yesterday])) {
    // No entry for the relevant days at all -- treat as unconfigured, not shut.
    return true;
  }

  return (
    withinDay(today, nowMinutes, false) ||
    withinDay(yesterday, nowMinutes, true)
  );
}
