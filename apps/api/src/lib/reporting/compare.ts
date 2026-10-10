import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  addDaysInTz,
  formatDateOnlyInTz,
  formatTimeInTz,
  startOfDayOffsetInTz,
} from 'src/lib/common/utils/date.util';
import {
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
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
  /**
   * `same_weekday`: one day vs the same weekday a week earlier;
   * `previous_week`: a 2–7 day range vs the same days a week earlier;
   * `previous_period`: the range of the same length just before.
   */
  mode: 'same_weekday' | 'previous_week' | 'previous_period';
  current: InstantWindow;
  previous: InstantWindow & { from: string; to: string };
  /**
   * The whole comparison period (`previous.from..to`, uncut): the hour
   * chart's ghost shows all of last Saturday, so the shape of the rest of the
   * day is visible; only the figures' deltas stop at the same time.
   */
  ghost: InstantWindow;
  /** `HH:mm` the comparison stops at (same-weekday mode only). */
  cutoff: string | null;
}

export function isToday(range: FinanceRange, now: Date): boolean {
  const today = formatDateOnlyInTz(now, range.timeZone);
  return range.from === today && range.to === today;
}

export function compareRange(
  range: FinanceRange,
  now: Date = new Date(),
): Comparison {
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
      ghost: { start: prevStart, end: startOfDayOffsetInTz(now, -6, tz) },
      cutoff: formatTimeInTz(now, tz),
    };
  }
  const days = dayKeys(range.from, range.to).length;
  const shift = (key: string, delta: number) =>
    new Date(Date.parse(`${key}T00:00:00Z`) + delta * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const prev = parseFinanceRange(
    shift(range.from, -days),
    shift(range.from, -1),
    tz,
  );
  return {
    mode: 'previous_period',
    current: { start: range.start, end: range.end },
    previous: {
      start: prev.start,
      end: prev.end,
      from: prev.from,
      to: prev.to,
    },
    ghost: { start: prev.start, end: prev.end },
    cutoff: null,
  };
}

/** What an analytics range is compared with (`?compare=`). */
export type CompareMode = 'prev' | 'week';

export const COMPARE_MODES: readonly CompareMode[] = ['prev', 'week'];

const shiftKey = (key: string, delta: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + delta * 86_400_000)
    .toISOString()
    .slice(0, 10);

/**
 * The analytics page's comparison (an09 "vs previous period" · "vs same
 * period last week"): `prev` is the range of the same length just before,
 * `week` the same days a week earlier (ranges of up to 7 days only; 400
 * `ANALYTICS_COMPARE_INVALID` otherwise). With no mode, today compares with
 * the same weekday last week (D4) and any other range with the previous
 * period, exactly as `compareRange`.
 *
 * A range that holds now (it ends today, or later) is still open, so both
 * sides stop at the same wall-clock time (D4 widened to ranges): the current
 * window at now, the previous one at now minus the shift; `ghost` keeps the
 * whole previous range for the trend's comparison series.
 */
export function compareWindows(
  range: FinanceRange,
  mode: CompareMode | undefined,
  now: Date = new Date(),
): Comparison {
  const tz = range.timeZone;
  const days = dayKeys(range.from, range.to).length;
  const resolved: CompareMode = mode ?? (isToday(range, now) ? 'week' : 'prev');
  if (resolved === 'week' && days > 7) {
    throw new BadRequestException({
      code: 'ANALYTICS_COMPARE_INVALID',
      message:
        'Compare with the same period last week works for ranges of up to 7 days.',
    });
  }
  const shift = resolved === 'week' ? 7 : days;
  const prev = parseFinanceRange(
    shiftKey(range.from, -shift),
    shiftKey(range.to, -shift),
    tz,
  );
  // Still open: now falls inside the range (it ends today, or later).
  const open = range.start <= now && now < range.end;
  const cmpMode: Comparison['mode'] =
    resolved === 'prev'
      ? 'previous_period'
      : days === 1
        ? 'same_weekday'
        : 'previous_week';
  return {
    mode: cmpMode,
    current: { start: range.start, end: open ? now : range.end },
    previous: {
      start: prev.start,
      end: open ? addDaysInTz(now, -shift, tz) : prev.end,
      from: prev.from,
      to: prev.to,
    },
    ghost: { start: prev.start, end: prev.end },
    cutoff: open ? formatTimeInTz(now, tz) : null,
  };
}

export interface Change {
  previous: number;
  change: number;
  /** One decimal; null when the base is 0 (shown as "new"). */
  changePct: number | null;
}

/** Server-side delta (never computed in the browser), in decimal maths. */
export function changeOf(current: number, previous: number): Change {
  const diff = new Prisma.Decimal(current).minus(previous);
  const change = diff
    .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
  const changePct =
    previous === 0
      ? null
      : diff
          .dividedBy(new Prisma.Decimal(previous).abs())
          .times(100)
          .toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP)
          .toNumber();
  return { previous, change, changePct };
}
