import { BadRequestException } from '@nestjs/common';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';

/**
 * An analytics range from a query (BE-ANA-09): `from`/`to` keys through
 * `parseFinanceRange` (400 `FINANCE_RANGE_INVALID` on a bad, reversed,
 * half-sent or > 366-day range). The old `startDate`/`endDate` and `period`
 * spellings are mapped to keys for one release; nothing means today.
 */
export interface AnalyticsRangeQuery {
  from?: string;
  to?: string;
  startDate?: string;
  endDate?: string;
  period?: string;
}

/** Rolling presets ending today, inclusive (the old `period` values). */
const PERIOD_DAYS: Record<string, number> = {
  today: 1,
  week: 7,
  month: 30,
  quarter: 90,
  year: 365,
};

const shiftKey = (key: string, days: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** `YYYY-MM-DD` out of a legacy date-or-ISO string, else the input. */
const keyOf = (v: string | undefined) =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v.trim())
    ? v.trim().slice(0, 10)
    : v;

export function resolveAnalyticsRange(
  query: AnalyticsRangeQuery,
  timeZone: string,
  now: Date = new Date(),
): FinanceRange {
  if (query.from !== undefined || query.to !== undefined) {
    return parseFinanceRange(query.from, query.to, timeZone);
  }
  if (query.startDate !== undefined || query.endDate !== undefined) {
    return parseFinanceRange(
      keyOf(query.startDate),
      keyOf(query.endDate),
      timeZone,
    );
  }
  const today = formatDateOnlyInTz(now, timeZone);
  const period = query.period?.trim();
  if (!period) return parseFinanceRange(today, today, timeZone);
  if (period === 'yesterday') {
    const y = shiftKey(today, -1);
    return parseFinanceRange(y, y, timeZone);
  }
  const days = PERIOD_DAYS[period];
  if (!days) {
    throw new BadRequestException({
      code: 'FINANCE_RANGE_INVALID',
      message: 'Send from and to as YYYY-MM-DD dates.',
    });
  }
  return parseFinanceRange(shiftKey(today, -(days - 1)), today, timeZone);
}
