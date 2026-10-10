import {
  addDaysInTz,
  formatDateOnlyInTz,
  formatTimeInTz,
  startOfDayOffsetInTz,
} from 'src/lib/common/utils/date.util';
import { parseFinanceRange, type FinanceRange } from 'src/lib/common/utils/finance-range.util';
import { dayKeys } from './sales';
import type { InstantWindow } from './sql';

/**
 * What a figure is compared with (analytics-brief §3 "Comparisons", D4):
 *
 *  - **Today** (a one-day range that is the business's today): the same
 *    weekday last week, *up to the same time of day*, so a half-done day is
 *    never compared with a whole one ("vs last Fri by 14:05"). The current
 *    window is also cut at now.
 *  - **Any other range:** the range of the same length immediately before
 *    it ("vs previous 7 days").
 *
 * Wall-clock arithmetic in the business timezone (DST-safe).
 */
export interface Comparison {
  mode: 'same_weekday' | 'previous_period';
  current: InstantWindow;
  previous: InstantWindow & { from: string; to: string };
  /** `HH:mm` the comparison stops at (same-weekday mode only). */
  cutoff: string | null;
}

export function isToday(range: FinanceRange, now: Date): boolean {
  const today = formatDateOnlyInTz(now, range.timeZone);
  return range.from === today && range.to === today;
}

export function compareRange(range: FinanceRange, now: Date = new Date()): Comparison {
  const tz = range.timeZone;
  if (isToday(range, now)) {
    const prevStart = startOfDayOffsetInTz(now, -7, tz);
    const prevKey = formatDateOnlyInTz(prevStart, tz);
    return {
      mode: 'same_weekday',
      current: { start: range.start, end: now },
      previous: {
        start: prevStart,
        end: addDaysInTz(now, -7, tz),
        from: prevKey,
        to: prevKey,
      },
      cutoff: formatTimeInTz(now, tz),
    };
  }
  const days = dayKeys(range.from, range.to).length;
  const shift = (key: string, delta: number) =>
    new Date(Date.parse(`${key}T00:00:00Z`) + delta * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const prev = parseFinanceRange(shift(range.from, -days), shift(range.from, -1), tz);
  return {
    mode: 'previous_period',
    current: { start: range.start, end: range.end },
    previous: { start: prev.start, end: prev.end, from: prev.from, to: prev.to },
    cutoff: null,
  };
}

export interface Change {
  previous: number;
  change: number;
  /** One decimal; null when the base is 0 (shown as "new"). */
  changePct: number | null;
}

/** Server-side delta (never computed in the browser). */
export function changeOf(current: number, previous: number): Change {
  const change = Math.round((current - previous) * 100) / 100;
  const changePct =
    previous === 0
      ? null
      : Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
  return { previous, change, changePct };
}
