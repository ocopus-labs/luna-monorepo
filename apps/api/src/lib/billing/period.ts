import {
  isValidTimeZone,
  zonedWallClockToUtc,
} from 'src/lib/common/utils/date.util';

/** Platform month and day boundaries are Asia/Kolkata (D20). */
export const PLATFORM_TIME_ZONE = 'Asia/Kolkata';

const monthFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: PLATFORM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
});

/**
 * The IST calendar month containing `instant`, as a half-open range
 * `[start, end)`: `start` is 00:00 IST on the 1st, `end` the next month's.
 * Usage (orders per month) is counted per business in this window, never in
 * the billing period (a subscription renewing on the 15th still resets usage
 * on the 1st, BE-PA-36).
 */
export function platformMonthRange(instant: Date): { start: Date; end: Date } {
  const parts = monthFormatter.formatToParts(instant);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  return {
    start: zonedWallClockToUtc(year, month, 1, PLATFORM_TIME_ZONE),
    end: zonedWallClockToUtc(year, month + 1, 1, PLATFORM_TIME_ZONE),
  };
}

/**
 * The zone a business's bill count resets in (plans v2: "300 bills a month
 * in the business timezone"). Its own zone, falling back to IST: `UTC` is
 * the `restaurants.timezone` column default, so a business that never chose
 * a zone carries it, and an Indian outlet's month must not roll over at
 * 05:30. The assistant allowance applies the same rule (`allowanceTimezone`).
 */
export function usageTimeZone(timezone: string | null | undefined): string {
  if (!timezone || timezone === 'UTC') return PLATFORM_TIME_ZONE;
  return isValidTimeZone(timezone) ? timezone : PLATFORM_TIME_ZONE;
}

const monthFormatters = new Map<string, Intl.DateTimeFormat>();
function monthFormatterFor(zone: string): Intl.DateTimeFormat {
  let f = monthFormatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
    });
    monthFormatters.set(zone, f);
  }
  return f;
}

/**
 * The business-local calendar month containing `instant`, half-open
 * `[start, end)` from local midnight on the 1st. Orders per month are
 * counted per business in this window (never the billing period).
 */
export function businessMonthRange(
  instant: Date,
  timezone: string | null | undefined,
): { start: Date; end: Date } {
  const zone = usageTimeZone(timezone);
  const parts = monthFormatterFor(zone).formatToParts(instant);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  return {
    start: zonedWallClockToUtc(year, month, 1, zone),
    end: zonedWallClockToUtc(year, month + 1, 1, zone),
  };
}
