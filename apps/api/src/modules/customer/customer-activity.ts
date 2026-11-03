import { Prisma } from '@prisma/client';
import {
  formatDateOnlyInTz,
  zonedWallClockToUtc,
} from 'src/lib/common/utils/date.util';

/**
 * Who comes back (UI-4e, the customers page's charts): counts of the
 * business's own listed customers, never a name, contact or amount, so the
 * same roles as the figure strip may read it (STAFF and ACCOUNTANT too).
 *
 * - `months`: the last six months on the business's calendar. A customer is
 *   counted once in a month they had a completed order; `newCustomers` are
 *   the ones whose first completed order was that month, `returningCustomers`
 *   the rest. Orders are dated by placement (`created_at`), as the profile's
 *   visits and the order history are.
 * - `recency`: every listed customer with a completed order, bucketed by how
 *   long since their last one × how many they have had (recency × frequency).
 *   `neverVisited` counts listed customers with none.
 *
 * Tenant scoped on every table (`business_id` on orders and customers, and
 * the join pins the order's business). Two grouped statements; no row ever
 * leaves the database.
 */

export const RECENCY_BUCKETS = ['r30', 'r90', 'r180', 'r365', 'older'] as const;
export const FREQUENCY_BUCKETS = ['f1', 'f2', 'f4', 'f10'] as const;
export type RecencyBucket = (typeof RECENCY_BUCKETS)[number];
export type FrequencyBucket = (typeof FREQUENCY_BUCKETS)[number];

/** Days since the last visit that close each recency bucket (the last is open). */
const RECENCY_DAYS: Record<Exclude<RecencyBucket, 'older'>, number> = {
  r30: 30,
  r90: 90,
  r180: 180,
  r365: 365,
};

export const ACTIVITY_MONTHS = 6;

export interface CustomerActivityMonth {
  /** `YYYY-MM` on the business calendar. */
  month: string;
  newCustomers: number;
  returningCustomers: number;
}

export interface CustomerActivityCell {
  recency: RecencyBucket;
  frequency: FrequencyBucket;
  customers: number;
}

export interface CustomerActivity {
  months: CustomerActivityMonth[];
  recency: CustomerActivityCell[];
  neverVisited: number;
  /** Customers with at least one completed order (the sum of `recency`). */
  withVisits: number;
}

type Db = { $queryRaw: Prisma.TransactionClient['$queryRaw'] };

/** The six `YYYY-MM` keys ending with the current business month, oldest first. */
export function activityMonthKeys(now: Date, timeZone: string): string[] {
  const [y, m] = formatDateOnlyInTz(now, timeZone).split('-').map(Number);
  const keys: string[] = [];
  for (let i = ACTIVITY_MONTHS - 1; i >= 0; i--) {
    const idx = y * 12 + (m - 1) - i;
    const yy = Math.floor(idx / 12);
    const mm = (idx % 12) + 1;
    keys.push(`${yy}-${String(mm).padStart(2, '0')}`);
  }
  return keys;
}

/** 00:00 on the 1st of the first month in {@link activityMonthKeys}, as UTC. */
export function activitySince(keys: readonly string[], timeZone: string): Date {
  const [y, m] = keys[0].split('-').map(Number);
  return zonedWallClockToUtc(y, m, 1, timeZone);
}

/** The completed-order filter shared by both statements (alias `o`). */
const COMPLETED_ORDERS = Prisma.sql`o.customer_id IS NOT NULL
      AND o.deleted_at IS NULL
      AND o.status = 'completed'`;

export function activityMonthsSql(
  businessId: string,
  timeZone: string,
  since: Date,
): Prisma.Sql {
  // Columns are UTC-naive: read them as UTC before the business zone.
  const localMonth = (col: Prisma.Sql) =>
    Prisma.sql`date_trunc('month', (${col} AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone})`;
  // One pass over the business's completed orders: each customer's first
  // order (over all time, a window) beside every month they came in. No
  // correlated subquery, so a generic plan can't turn it into a loop.
  return Prisma.sql`
    SELECT to_char(x.mon, 'YYYY-MM') AS month,
           COUNT(*) AS visitors,
           COUNT(*) FILTER (WHERE x.mon = x.first_mon) AS new_visitors
    FROM (
      SELECT DISTINCT o.customer_id,
             ${localMonth(Prisma.sql`o.created_at`)} AS mon,
             ${localMonth(Prisma.sql`MIN(o.created_at) OVER (PARTITION BY o.customer_id)`)} AS first_mon,
             o.created_at >= ${since} AS in_window
      FROM orders o
      JOIN customers c
        ON c.id = o.customer_id AND c.business_id = o.business_id
       AND c.status IN ('active', 'inactive')
      WHERE o.business_id = ${businessId} AND ${COMPLETED_ORDERS}
    ) x
    WHERE x.in_window
    GROUP BY x.mon
    ORDER BY x.mon`;
}

export function activityRecencySql(businessId: string, now: Date): Prisma.Sql {
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  return Prisma.sql`
    WITH v AS (
      SELECT o.customer_id, COUNT(*) AS visits, MAX(o.created_at) AS last_at
      FROM orders o
      WHERE o.business_id = ${businessId} AND ${COMPLETED_ORDERS}
      GROUP BY o.customer_id
    )
    SELECT CASE
             WHEN v.customer_id IS NULL THEN 'none'
             WHEN v.last_at >= ${ago(RECENCY_DAYS.r30)} THEN 'r30'
             WHEN v.last_at >= ${ago(RECENCY_DAYS.r90)} THEN 'r90'
             WHEN v.last_at >= ${ago(RECENCY_DAYS.r180)} THEN 'r180'
             WHEN v.last_at >= ${ago(RECENCY_DAYS.r365)} THEN 'r365'
             ELSE 'older' END AS recency,
           CASE
             WHEN v.customer_id IS NULL THEN 'none'
             WHEN v.visits = 1 THEN 'f1'
             WHEN v.visits <= 3 THEN 'f2'
             WHEN v.visits <= 9 THEN 'f4'
             ELSE 'f10' END AS frequency,
           COUNT(*) AS customers
    FROM customers c
    LEFT JOIN v ON v.customer_id = c.id
    WHERE c.business_id = ${businessId}
      AND c.status IN ('active', 'inactive')
    GROUP BY 1, 2`;
}

interface MonthRow {
  month: string;
  visitors: bigint | number;
  new_visitors: bigint | number;
}
interface RecencyRow {
  recency: string;
  frequency: string;
  customers: bigint | number;
}

/** Customers per `recency|frequency` cell; `none` (no visit) apart. */
function tallyCells(cells: readonly RecencyRow[]): {
  count: Map<string, number>;
  neverVisited: number;
} {
  const count = new Map<string, number>();
  let neverVisited = 0;
  for (const r of cells) {
    const n = Number(r.customers);
    const key = `${r.recency}|${r.frequency}`;
    if (r.recency === 'none') neverVisited += n;
    else count.set(key, (count.get(key) ?? 0) + n);
  }
  return { count, neverVisited };
}

/** Every month key present (zeros filled), every bucket pair present (zeros filled). */
export function foldActivity(
  keys: readonly string[],
  months: readonly MonthRow[],
  cells: readonly RecencyRow[],
): CustomerActivity {
  const byMonth = new Map(months.map((r) => [r.month, r]));
  const outMonths = keys.map((month) => {
    const r = byMonth.get(month);
    const visitors = Number(r?.visitors ?? 0);
    const fresh = Math.min(visitors, Number(r?.new_visitors ?? 0));
    return { month, newCustomers: fresh, returningCustomers: visitors - fresh };
  });
  const { count, neverVisited } = tallyCells(cells);
  const recency: CustomerActivityCell[] = RECENCY_BUCKETS.flatMap((rb) =>
    FREQUENCY_BUCKETS.map((fb) => ({
      recency: rb,
      frequency: fb,
      customers: count.get(`${rb}|${fb}`) ?? 0,
    })),
  );
  const withVisits = recency.reduce((sum, c) => sum + c.customers, 0);
  return { months: outMonths, recency, neverVisited, withVisits };
}

export async function loadCustomerActivity(
  prisma: Db,
  businessId: string,
  timeZone: string,
  now: Date = new Date(),
): Promise<CustomerActivity> {
  const keys = activityMonthKeys(now, timeZone);
  const since = activitySince(keys, timeZone);
  // Two statements, one after the other: they are the request's only reads.
  const months = await prisma.$queryRaw<MonthRow[]>(
    activityMonthsSql(businessId, timeZone, since),
  );
  const cells = await prisma.$queryRaw<RecencyRow[]>(
    activityRecencySql(businessId, now),
  );
  return foldActivity(keys, months, cells);
}
