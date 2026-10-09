import { BadRequestException } from '@nestjs/common';
import { FINANCE_RANGE_MAX_DAYS } from '@ocopus/domain';
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
  rangeForDateStrings,
  type InstantRange,
} from './date.util';

/**
 * A finance reporting window (BE-FIN-05): two inclusive calendar dates in the
 * business's own timezone, resolved to a half-open instant range
 * `[start, end)` where `end` is midnight *after* `to`, so the last day is
 * whole. Compare with `gte: start, lt: end`, never `lte`.
 */
export interface FinanceRange extends InstantRange {
  /** `YYYY-MM-DD`, inclusive. */
  from: string;
  /** `YYYY-MM-DD`, inclusive. */
  to: string;
  timeZone: string;
}

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

function invalid(message: string): BadRequestException {
  return new BadRequestException({ code: 'FINANCE_RANGE_INVALID', message });
}

/** True for a real calendar date (`2026-02-30` is not). */
function isCalendarDate(value: string): boolean {
  const m = DATE_KEY.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === mo - 1 &&
    probe.getUTCDate() === d
  );
}

/** Whole days from `from` to `to`, inclusive of both (`5 Oct → 5 Oct` = 1). */
function inclusiveDays(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

/**
 * Parse a finance range: `YYYY-MM-DD` only, `from <= to`, at most
 * `FINANCE_RANGE_MAX_DAYS` days, in `timeZone`. Anything else is 400
 * `FINANCE_RANGE_INVALID` — never a silently widened or UTC-shifted window.
 */
export function parseFinanceRange(
  from: string | undefined | null,
  to: string | undefined | null,
  timeZone: string,
): FinanceRange {
  const f = typeof from === 'string' ? from.trim() : '';
  const t = typeof to === 'string' ? to.trim() : '';
  if (!f || !t) throw invalid('Send both from and to as YYYY-MM-DD dates.');
  if (!isCalendarDate(f) || !isCalendarDate(t)) {
    throw invalid('Dates must be real calendar dates written as YYYY-MM-DD.');
  }
  if (f > t) throw invalid('The start date must be on or before the end date.');
  if (inclusiveDays(f, t) > FINANCE_RANGE_MAX_DAYS) {
    throw invalid(
      `A range can cover at most ${FINANCE_RANGE_MAX_DAYS} days. Narrow it.`,
    );
  }
  const { start, end } = rangeForDateStrings(f, t, timeZone);
  return { from: f, to: t, start, end, timeZone };
}

/**
 * Optional variant for list filters: no dates → `null` (no window); one date
 * without the other → 400, so a half-sent range is never read as "everything".
 */
export function parseOptionalFinanceRange(
  from: string | undefined | null,
  to: string | undefined | null,
  timeZone: string,
): FinanceRange | null {
  if (!from && !to) return null;
  return parseFinanceRange(from, to, timeZone);
}

/** The business day containing `now`, as a finance range. */
export function financeDayRange(
  timeZone: string,
  now: Date = new Date(),
): FinanceRange {
  const day = formatDateOnlyInTz(now, timeZone);
  return parseFinanceRange(day, day, timeZone);
}

/**
 * The business's reporting zone and currency (`Restaurant.timezone` /
 * `.currency`). An unknown or missing zone falls back to UTC, the column
 * default, like `businessToday`.
 */
export async function businessFinanceContext(
  prisma: Pick<PrismaService, 'restaurant'>,
  restaurantId: string,
): Promise<{ timeZone: string; currency: string }> {
  const row = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { timezone: true, currency: true },
  });
  const timeZone =
    row?.timezone && isValidTimeZone(row.timezone) ? row.timezone : 'UTC';
  return { timeZone, currency: row?.currency || 'INR' };
}
