import { Prisma } from '@prisma/client';
import { dec, ZERO, type Decimal } from 'src/lib/inventory';
import type { PayableToBillDto } from './dto';

/**
 * UI-4c — goods received but not billed yet, for the Payables summary and a
 * supplier's statement page: the receipts RX-05 `billable` would offer
 * (a line with quantity past its billed quantity, or freight / other
 * charges no bill carries), valued at the receipt price, and how many days
 * ago each arrived on the business's own calendar (0–6 this week, 7–27 one
 * to four weeks, 28+ older). The same rule and buckets as HQ › Purchasing
 * (RX-43 / UI-4a), for one business. Reads only; scoped by `business_id`.
 */

/** Who and when a to-bill read is for. */
export interface ToBillContext {
  businessId: string;
  supplierId: string | null;
  today: string;
  timeZone: string;
  currency: string;
}

export interface ToBillRow {
  supplier_id: string | null;
  receipts: number;
  value: Prisma.Decimal | string | null;
  oldest: Date | null;
  week: number;
  month: number;
  older: number;
  week_value: Prisma.Decimal | string | null;
  month_value: Prisma.Decimal | string | null;
  older_value: Prisma.Decimal | string | null;
}

/** One statement, grouped by supplier (`supplier_id` null = a receipt without one). */
export function toBillSql(
  businessId: string,
  today: string,
  timeZone: string,
  supplierId: string | null,
): Prisma.Sql {
  const sup = supplierId
    ? Prisma.sql`AND r.supplier_id = ${supplierId}`
    : Prisma.empty;
  return Prisma.sql`
    SELECT q.supplier_id, COUNT(*)::int AS receipts,
           SUM(q.value) AS value, MIN(q.received_at) AS oldest,
           COUNT(*) FILTER (WHERE q.age < 7)::int AS week,
           COUNT(*) FILTER (WHERE q.age >= 7 AND q.age < 28)::int AS month,
           COUNT(*) FILTER (WHERE q.age >= 28)::int AS older,
           COALESCE(SUM(q.value) FILTER (WHERE q.age < 7), 0) AS week_value,
           COALESCE(SUM(q.value) FILTER (WHERE q.age >= 7 AND q.age < 28), 0) AS month_value,
           COALESCE(SUM(q.value) FILTER (WHERE q.age >= 28), 0) AS older_value
      FROM (
        SELECT r.supplier_id, r.received_at,
               COALESCE(u.value, 0)
                 + CASE WHEN r.charges_bill_id IS NULL
                        THEN r.freight_amount + r.other_charges ELSE 0 END AS value,
               ${today}::date - ((r.received_at AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone})::date AS age
          FROM purchase_receipts r
          LEFT JOIN LATERAL (
            SELECT COUNT(*) AS n, SUM(round((l.qty - l.billed_qty) * l.unit_cost, 2)) AS value
              FROM purchase_receipt_lines l
             WHERE l.business_id = r.business_id AND l.receipt_id = r.id
               AND l.qty > l.billed_qty
          ) u ON true
         WHERE r.business_id = ${businessId} ${sup}
           AND (u.n > 0
                OR (r.charges_bill_id IS NULL AND r.freight_amount + r.other_charges > 0))
      ) q
     GROUP BY q.supplier_id`;
}

const m2 = (d: Decimal) => d.toFixed(2);

/** Fold the per-supplier rows into one figure (the business currency: bills carry none). */
export function foldToBill(
  rows: ToBillRow[],
  currency: string,
  timeZone: string,
): PayableToBillDto | null {
  if (!rows.length) return null;
  let value = ZERO;
  let week = ZERO;
  let month = ZERO;
  let older = ZERO;
  let receipts = 0;
  let weekN = 0;
  let monthN = 0;
  let olderN = 0;
  let oldest: Date | null = null;
  const suppliers = new Set<string>();
  for (const r of rows) {
    receipts += Number(r.receipts);
    weekN += Number(r.week);
    monthN += Number(r.month);
    olderN += Number(r.older);
    value = value.add(dec(r.value ?? 0));
    week = week.add(dec(r.week_value ?? 0));
    month = month.add(dec(r.month_value ?? 0));
    older = older.add(dec(r.older_value ?? 0));
    oldest = earlier(oldest, r.oldest);
    if (r.supplier_id) suppliers.add(r.supplier_id);
  }
  return {
    currency,
    receipts,
    suppliers: suppliers.size,
    value: m2(value),
    oldest: oldest ? businessDate(oldest, timeZone) : null,
    thisWeek: { receipts: weekN, value: m2(week) },
    thisMonth: { receipts: monthN, value: m2(month) },
    older: { receipts: olderN, value: m2(older) },
  };
}

/** The earlier of two instants (either may be missing). */
function earlier(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return b < a ? b : a;
}

/** `YYYY-MM-DD` of an instant on the business's calendar. */
function businessDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}
