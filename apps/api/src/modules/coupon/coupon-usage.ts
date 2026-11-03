// UI-4e: how a coupon has been used, week by week (the coupon page's bar
// chart). One SQL aggregate over the coupon's redemptions in the last 26
// weeks, grouped by the business's own Monday-started week. Counts and the
// discount given; no customer, no order, no phone. MANAGER+ only (the coupon
// detail's guard), in the business's currency.
import { Prisma } from '@prisma/client';
import { businessFinanceContext } from 'src/lib/common/utils/finance-range.util';
import {
  formatDateOnlyInTz,
  rangeForDateStrings,
} from 'src/lib/common/utils/date.util';
import type { PrismaService } from 'src/modules/prisma';

/** Weeks the chart covers, the current one included. */
export const COUPON_USAGE_WEEKS = 26;

type UsageRow = {
  week: string;
  uses: bigint | number;
  released: bigint | number;
  discount: Prisma.Decimal | string | number | null;
};

export interface CouponUsageWeek {
  /** Monday of the week, `YYYY-MM-DD` in the business time zone. */
  weekStart: string;
  /** Uses that still stand (not given back). */
  uses: number;
  /** Uses given back (order cancelled, refunded in full, coupon removed). */
  released: number;
  /** Discount given on the uses that stand, to the paisa (a decimal string). */
  discount: string;
}

export interface CouponUsage {
  timeZone: string;
  currency: string;
  /** Every week of the window, oldest first (zero weeks included). */
  weeks: CouponUsageWeek[];
  /** Discount given over the window on the uses that stand (decimal string). */
  discount: string;
}

/** `YYYY-MM-DD` plus `days` calendar days. */
function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** The Monday on or before a calendar day. */
export function mondayOf(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}

/** The window: Monday 25 weeks before this week's Monday, through today. */
export function usageWindow(
  today: string,
  weeks = COUPON_USAGE_WEEKS,
): { from: string; to: string; mondays: string[] } {
  const thisMonday = mondayOf(today);
  const from = addDays(thisMonday, -7 * (weeks - 1));
  const mondays = Array.from({ length: weeks }, (_, i) => addDays(from, 7 * i));
  return { from, to: today, mondays };
}

/** Fold the grouped rows into the full week list (zero weeks kept). */
export function foldUsage(
  rows: UsageRow[],
  mondays: string[],
  timeZone: string,
  currency: string,
): CouponUsage {
  const byWeek = new Map(rows.map((r) => [r.week, r]));
  const total = rows.reduce(
    (sum, r) => sum.plus(new Prisma.Decimal(r.discount ?? 0)),
    new Prisma.Decimal(0),
  );
  return {
    timeZone,
    currency,
    discount: total.toFixed(2),
    weeks: mondays.map((weekStart) => {
      const r = byWeek.get(weekStart);
      return {
        weekStart,
        uses: r ? Number(r.uses) : 0,
        released: r ? Number(r.released) : 0,
        discount: new Prisma.Decimal(r?.discount ?? 0).toFixed(2),
      };
    }),
  };
}

/**
 * When a use happened: the order's tax point (as the promotions report
 * buckets it, so an offline sale synced next day lands on its own day), else
 * when the coupon was applied. All UTC-naive columns.
 */
const USE_TIME = Prisma.sql`COALESCE(o.supplied_at, o.invoiced_at, o.created_at, r.created_at)`;

/**
 * Uses of one coupon per week of the business's calendar, for the last 26
 * weeks. Tenant-scoped on `business_id` and the coupon id; the use time is
 * UTC-naive, read `AT TIME ZONE 'UTC'` before the business zone.
 * Only uses on orders in today's business currency count (a use on an order
 * in an older currency is left out, as the promotions report does), and
 * none on a soft-deleted order; a use with no order counts as it stands.
 */
export async function couponUsage(
  prisma: PrismaService,
  businessId: string,
  couponId: string,
  now: Date = new Date(),
): Promise<CouponUsage> {
  const { timeZone, currency } = await businessFinanceContext(
    prisma,
    businessId,
  );
  const window = usageWindow(formatDateOnlyInTz(now, timeZone));
  const { start, end } = rangeForDateStrings(window.from, window.to, timeZone);
  const rows = await prisma.$queryRaw<UsageRow[]>(Prisma.sql`
      SELECT
        to_char(date_trunc('week', (${USE_TIME} AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS week,
        COUNT(*) FILTER (WHERE r.released_at IS NULL) AS uses,
        COUNT(*) FILTER (WHERE r.released_at IS NOT NULL) AS released,
        COALESCE(SUM(r.discount_amount) FILTER (WHERE r.released_at IS NULL), 0) AS discount
      FROM coupon_redemptions r
      LEFT JOIN orders o ON o.id = r.order_id AND o.business_id = ${businessId}
      WHERE r.business_id = ${businessId}
        AND r.coupon_id = ${couponId}
        AND ${USE_TIME} >= ${start}
        AND ${USE_TIME} < ${end}
        AND o.deleted_at IS NULL
        AND COALESCE(o.currency, ${currency}) = ${currency}
      GROUP BY 1`);
  return foldUsage(rows, window.mondays, timeZone, currency);
}
