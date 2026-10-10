import { zonedWallClockToUtc } from 'src/lib/common/utils/date.util';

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
