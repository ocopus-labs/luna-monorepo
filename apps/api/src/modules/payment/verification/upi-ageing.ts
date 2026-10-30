import { Prisma } from '@prisma/client';
import { toMinorUnits } from '../payment-summary';

/**
 * UI-4d — how long the UPI still to verify has been waiting, for Payments ›
 * UPI to verify: every unverified offline UPI payment of the business (not
 * just the 200 rows the list carries), by days since the till took it
 * (`client_captured_at`, else when it reached us) on the business's own
 * calendar: today or yesterday, 2–6 days, a week or more. Per currency,
 * never summed across. Reads only; scoped by `business_id`.
 */

export const UPI_AGE_BUCKETS = ['recent', 'week', 'older'] as const;
export type UpiAgeBucket = (typeof UPI_AGE_BUCKETS)[number];

export interface UpiAgeingRow {
  currency: string;
  bucket: string;
  count: number;
  amount: Prisma.Decimal | string | number | null;
}

export interface UpiAgeing {
  currency: string;
  count: number;
  amount: number;
  /** Every bucket, in order (zeros kept: the page drops them). */
  buckets: Array<{ id: UpiAgeBucket; count: number; amount: number }>;
}

/**
 * `payments.created_at` / `client_captured_at` are UTC-naive timestamps: read
 * as UTC first, then into the business clock (`now()` is already timestamptz).
 */
export function upiAgeingSql(businessId: string, timeZone: string): Prisma.Sql {
  return Prisma.sql`
    SELECT q.currency,
           CASE WHEN q.age <= 1 THEN 'recent' WHEN q.age <= 6 THEN 'week' ELSE 'older' END AS bucket,
           COUNT(*)::int AS count, COALESCE(SUM(q.amount), 0) AS amount
      FROM (
        SELECT p.currency, p.amount,
               ((now() AT TIME ZONE ${timeZone})::date
                 - ((COALESCE(p.client_captured_at, p.created_at) AT TIME ZONE 'UTC')
                     AT TIME ZONE ${timeZone})::date) AS age
          FROM payments p
         WHERE p.business_id = ${businessId}
           AND p.deleted_at IS NULL
           AND p.method = 'upi'
           AND p.verification = 'unverified'
      ) q
     GROUP BY 1, 2`;
}

/** Fold the grouped rows: one entry per currency, buckets in order (pure). */
export function foldUpiAgeing(rows: readonly UpiAgeingRow[]): UpiAgeing[] {
  const byCurrency = new Map<
    string,
    Map<UpiAgeBucket, { count: number; minor: number }>
  >();
  for (const r of rows) {
    const bucket = (UPI_AGE_BUCKETS as readonly string[]).includes(r.bucket)
      ? (r.bucket as UpiAgeBucket)
      : 'older';
    const cells =
      byCurrency.get(r.currency) ??
      new Map<UpiAgeBucket, { count: number; minor: number }>();
    const cell = cells.get(bucket) ?? { count: 0, minor: 0 };
    cell.count += r.count;
    cell.minor += toMinorUnits(r.amount);
    cells.set(bucket, cell);
    byCurrency.set(r.currency, cells);
  }
  return [...byCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, cells]) => {
      const buckets = UPI_AGE_BUCKETS.map((id) => {
        const c = cells.get(id) ?? { count: 0, minor: 0 };
        return { id, count: c.count, amount: c.minor / 100 };
      });
      const minor = UPI_AGE_BUCKETS.reduce(
        (a, id) => a + (cells.get(id)?.minor ?? 0),
        0,
      );
      return {
        currency,
        count: buckets.reduce((a, b) => a + b.count, 0),
        amount: minor / 100,
        buckets,
      };
    });
}
