// UI-4d: how busy the outlet was, as counts only (Orders overview hour chart,
// Order history day calendar). One SQL aggregate over the window, grouped by
// the business's own day and hour; no money, so no role filtering and no
// tax point (orders are dated by when they were placed, as the history list
// filters them).
import {
  featureGranted,
  type BusinessId,
  type FeatureTier,
} from '@ocopus/domain';
import { Prisma } from '@prisma/client';
import {
  businessFinanceContext,
  parseFinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import type { PrismaService } from 'src/modules/prisma';

type ActivityRow = {
  day: string;
  hour: number;
  orders: bigint | number;
  cancelled: bigint | number;
};

export interface OrderActivityDay {
  /** `YYYY-MM-DD` in the business time zone. */
  date: string;
  /** Orders placed that day, cancelled ones left out. */
  orders: number;
  cancelled: number;
}

export interface OrderActivityHour {
  /** 0–23, the business's clock. */
  hour: number;
  orders: number;
}

export interface OrderActivity {
  from: string;
  to: string;
  timeZone: string;
  /** Every day of the window, oldest first (zero days included). */
  days: OrderActivityDay[];
  /** All 24 hours, summed over the window. */
  hours: OrderActivityHour[];
}

/** Every `YYYY-MM-DD` from `from` to `to`, inclusive (calendar days). */
export function dayKeys(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** Fold the (day, hour) groups into the full day list and the 24 hours. */
export function foldActivity(
  rows: ActivityRow[],
  from: string,
  to: string,
  timeZone: string,
): OrderActivity {
  const byDay = new Map<string, OrderActivityDay>();
  for (const date of dayKeys(from, to)) {
    byDay.set(date, { date, orders: 0, cancelled: 0 });
  }
  const hours: OrderActivityHour[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    orders: 0,
  }));
  for (const r of rows) {
    const day = byDay.get(r.day);
    const orders = Number(r.orders);
    const cancelled = Number(r.cancelled);
    if (day) {
      day.orders += orders;
      day.cancelled += cancelled;
    }
    const h = hours[Number(r.hour)];
    if (h) h.orders += orders;
  }
  return { from, to, timeZone, days: [...byDay.values()], hours };
}

/**
 * Orders placed per business day and per hour of the business's clock over
 * `from`..`to` (inclusive `YYYY-MM-DD` days, at most a year:
 * `parseFinanceRange`). Tenant-scoped on `business_id`; deleted orders
 * left out; the time zone is the business's, never the caller's. Uses the
 * `(business_id, created_at)` index.
 */
export async function orderActivity(
  prisma: PrismaService,
  businessId: BusinessId,
  from: string,
  to: string,
): Promise<OrderActivity> {
  const { timeZone } = await businessFinanceContext(prisma, businessId);
  const range = parseFinanceRange(from, to, timeZone);
  const rows = await prisma.$queryRaw<ActivityRow[]>(Prisma.sql`
      SELECT
        to_char(((o.created_at AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone})::date, 'YYYY-MM-DD') AS day,
        EXTRACT(HOUR FROM ((o.created_at AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}))::int AS hour,
        COUNT(*) FILTER (WHERE o.status <> 'cancelled') AS orders,
        COUNT(*) FILTER (WHERE o.status = 'cancelled') AS cancelled
      FROM orders o
      WHERE o.business_id = ${businessId}
        AND o.deleted_at IS NULL
        AND o.created_at >= ${range.start}
        AND o.created_at < ${range.end}
      GROUP BY 1, 2`);
  return foldActivity(rows, range.from, range.to, timeZone);
}

/**
 * Whether the business's plan includes `full-analytics`, which gates the
 * hourly counts (the same counts as `analytics/peak-hours`): the
 * `FeatureAccessGuard` grant rule for a plan-only feature (grace never opens
 * it). The business is the guard-attached `req.businessUser.business`.
 */
export function activityHoursGranted(
  business:
    | {
        tier?: FeatureTier | null;
        enabledFeatures?: string[] | null;
        grants?: string[] | null;
      }
    | null
    | undefined,
): boolean {
  if (!business) return false;
  return featureGranted(
    business.tier ?? 'FREE',
    'full-analytics',
    business.enabledFeatures ?? [],
    business.grants ?? [],
  );
}
