// CH-10: the reporting windows the order stats read (OrderService.statsRange
// / daysWindow / assertWindow, unchanged): whole business days in the
// business's own time zone (BE-ANA-03), bounded (MAX_REVENUE_WINDOW_DAYS).
import type { BusinessId } from '@ocopus/domain';
import { BadRequestException } from '@nestjs/common';
import {
  businessFinanceContext,
  parseFinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { MAX_REVENUE_WINDOW_DAYS } from 'src/lib/payments';
import { resolveAnalyticsRange } from 'src/lib/reporting';
import type { PrismaService } from 'src/modules/prisma';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** `getOrderStats`' window: one business day, or a named period. */
export interface StatsWindowQuery {
  date?: string;
  period?: string;
}

function windowInRange(days: number): boolean {
  if (!Number.isFinite(days)) return false;
  return days >= 1 && days <= MAX_REVENUE_WINDOW_DAYS;
}

/** Reporting windows are bounded so a query can't scan unbounded history. */
export function assertWindow(days: number): void {
  if (windowInRange(days)) return;
  throw new BadRequestException(
    `days must be between 1 and ${MAX_REVENUE_WINDOW_DAYS}`,
  );
}

function dayKey(date: string): string {
  const key = date.trim().slice(0, 10);
  if (!DATE_KEY.test(key)) {
    throw new BadRequestException('Invalid date');
  }
  return key;
}

/**
 * The business's reporting context and a window of whole business days
 * (BE-ANA-03): `date` is a `YYYY-MM-DD` day in the business timezone; a
 * `period` is that many days ending today (`yesterday` the day before).
 */
export async function statsRange(
  prisma: PrismaService,
  businessId: BusinessId,
  query: StatsWindowQuery,
) {
  const now = new Date();
  const { timeZone, currency } = await businessFinanceContext(
    prisma,
    businessId,
  );
  const { date, period } = query;
  if (date !== undefined && date !== '') {
    const key = dayKey(date);
    return { timeZone, currency, range: parseFinanceRange(key, key, timeZone) };
  }
  return {
    timeZone,
    currency,
    range: resolveAnalyticsRange({ period: period || 'today' }, timeZone, now),
  };
}

/** Whole business days ending today: `days` of them (top items, trends). */
export async function daysWindow(
  prisma: PrismaService,
  businessId: BusinessId,
  days: number,
) {
  assertWindow(days);
  const { timeZone, currency } = await businessFinanceContext(
    prisma,
    businessId,
  );
  const today = formatDateOnlyInTz(new Date(), timeZone);
  const from = new Date(
    Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  return {
    timeZone,
    currency,
    range: parseFinanceRange(from, today, timeZone),
  };
}
