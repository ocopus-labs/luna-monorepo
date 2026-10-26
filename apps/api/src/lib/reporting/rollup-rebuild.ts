import { Prisma } from '@prisma/client';
import { itemLinesSql } from './orders';
import {
  ROLLUP_DIMENSIONS_VERSION,
  businessDayWindow,
  recomputeSalesDay,
  type RollupClient,
} from './rollup';
import { localDaySql } from './sql';

/**
 * RX-33: the rollup rebuild (support script `scripts/rebuild-sales-daily.ts`)
 * and its parity check. A day is rebuilt with the same `recomputeSalesDay`
 * the processor and the nightly repair use, so a rebuilt day and a live one
 * agree by construction; the parity check proves it against the orders.
 */

/** Runs `fn` in one transaction (Prisma `$transaction`, or a PGlite tx). */
export type RunInTransaction = <T>(
  fn: (tx: RollupClient) => Promise<T>,
) => Promise<T>;

/** Thrown inside a dry-run transaction so it rolls back. */
class DryRunRollback extends Error {
  constructor(readonly payload: DayRebuild) {
    super('dry run');
  }
}

export interface DayRebuild {
  day: string;
  /** The day's rows (figures and item rows) differ from what is stored. */
  changed: boolean;
  /** The stored day was missing, or computed on an older dimensions version or zone. */
  stale: boolean;
  rows: number;
  itemRows: number;
}

/**
 * One business day's stored rollup, as comparable text (no `computed_at`),
 * plus whether its `sales_daily_days` row is current.
 */
async function snapshot(
  tx: RollupClient,
  businessId: string,
  day: string,
  timeZone: string,
): Promise<{ text: string; stale: boolean }> {
  const [figures, items, meta] = await Promise.all([
    tx.$queryRaw<Array<{ r: string }>>(Prisma.sql`
      SELECT concat_ws('|', currency, order_source, invoice_count, invoice_value,
               taxable_value, tax, discount, service_charge, credit_note_count,
               credit_note_value, credit_note_taxable, credit_note_tax,
               orders_placed, orders_cancelled) AS r
      FROM sales_daily
      WHERE business_id = ${businessId} AND business_day = ${day}::date
      ORDER BY 1`),
    tx.$queryRaw<Array<{ r: string }>>(Prisma.sql`
      SELECT concat_ws('|', currency, item_key, category_key, variant_id,
               sales_staff_id, menu_item_id, last_name, variant_label, sku,
               quantity, item_value, line_discount) AS r
      FROM sales_daily_items
      WHERE business_id = ${businessId} AND business_day = ${day}::date
      ORDER BY 1`),
    tx.$queryRaw<Array<{ v: number; tz: string }>>(Prisma.sql`
      SELECT dimensions_version AS v, time_zone AS tz
      FROM sales_daily_days
      WHERE business_id = ${businessId} AND business_day = ${day}::date`),
  ]);
  const m = meta[0];
  return {
    text: JSON.stringify([figures.map((x) => x.r), items.map((x) => x.r)]),
    stale: !m || Number(m.v) < ROLLUP_DIMENSIONS_VERSION || m.tz !== timeZone,
  };
}

/**
 * Rebuild one business day. Dry run (default): recompute inside a
 * transaction, compare with what was stored, roll back — nothing is
 * written. `apply`: the same, committed. Idempotent: a second apply finds
 * `changed: false, stale: false` for every day.
 */
export async function rebuildSalesDay(
  runTx: RunInTransaction,
  businessId: string,
  day: string,
  timeZone: string,
  opts: { apply: boolean },
): Promise<DayRebuild> {
  try {
    return await runTx(async (tx) => {
      const before = await snapshot(tx, businessId, day, timeZone);
      const r = await recomputeSalesDay(tx, businessId, day, timeZone);
      const after = await snapshot(tx, businessId, day, timeZone);
      const out: DayRebuild = {
        day,
        changed: before.text !== after.text,
        stale: before.stale,
        rows: r.rows,
        itemRows: r.itemRows,
      };
      if (!opts.apply) throw new DryRunRollback(out);
      return out;
    });
  } catch (err) {
    if (err instanceof DryRunRollback) return err.payload;
    throw err;
  }
}

export interface ParityMismatch {
  day: string;
  currency: string;
  salesStaffId: string;
  variantId: string;
  rollup: { quantity: string; value: string; lineDiscount: string };
  live: { quantity: string; value: string; lineDiscount: string };
}

/**
 * Parity of the item rollup against the orders over `[from, to]`: for every
 * day stored with the current dimensions, Σ units, gross value and line
 * discounts per (day, currency, salesperson, variant) in `sales_daily_items`
 * must equal the same sums over the live order lines (the shared line
 * definition, read for that day's window). Returns the mismatches (none
 * when the rollup is right) and how many days were checked.
 */
export async function rollupParity(
  db: RollupClient,
  businessId: string,
  timeZone: string,
  from: string,
  to: string,
): Promise<{ days: number; mismatches: ParityMismatch[] }> {
  const days = (
    await db.$queryRaw<Array<{ day: string }>>(Prisma.sql`
      SELECT to_char(d.business_day, 'YYYY-MM-DD') AS day
      FROM sales_daily_days d
      WHERE d.business_id = ${businessId}
        AND d.business_day BETWEEN ${from}::date AND ${to}::date
        AND d.time_zone = ${timeZone}
        AND d.dimensions_version >= ${ROLLUP_DIMENSIONS_VERSION}
        -- A day with a pending marker moved after it was computed: readers
        -- read it live until the processor recomputes it, so it isn't a
        -- rollup error (same rule as rollupPlan).
        AND NOT EXISTS (
          SELECT 1 FROM sales_daily_events e
          WHERE e.business_id = d.business_id
            AND e.business_day = d.business_day
        )
      ORDER BY 1`)
  ).map((d) => d.day);
  if (!days.length) return { days: 0, mismatches: [] };
  const windows = days.map((d) => businessDayWindow(d, timeZone));
  const live = itemLinesSql({
    businessId,
    currency: '',
    allCurrencies: true,
    liveWindows: windows,
    rolled: [],
  });
  const rows = await db.$queryRaw<
    Array<{
      day: string;
      currency: string;
      staff: string;
      variant: string;
      rq: string | null;
      rv: string | null;
      rd: string | null;
      lq: string | null;
      lv: string | null;
      ld: string | null;
    }>
  >(Prisma.sql`
    WITH l AS (
      SELECT ${localDaySql(Prisma.sql`ts`, timeZone)} AS day, currency,
             COALESCE(sales_staff_id, '') AS staff, COALESCE(variant_id, '') AS variant,
             SUM(quantity) AS q, SUM(value) AS v, SUM(line_discount) AS d
      FROM (${live}) x
      WHERE key IS NOT NULL
      GROUP BY 1, 2, 3, 4
    ), r AS (
      SELECT to_char(business_day, 'YYYY-MM-DD') AS day, currency,
             sales_staff_id AS staff, variant_id AS variant,
             SUM(quantity) AS q, SUM(item_value) AS v, SUM(line_discount) AS d
      FROM sales_daily_items
      WHERE business_id = ${businessId}
        AND business_day IN (${Prisma.join(days.map((d) => Prisma.sql`${d}::date`))})
      GROUP BY 1, 2, 3, 4
    )
    SELECT COALESCE(r.day, l.day) AS day, COALESCE(r.currency, l.currency) AS currency,
           COALESCE(r.staff, l.staff) AS staff, COALESCE(r.variant, l.variant) AS variant,
           r.q::text AS rq, r.v::text AS rv, r.d::text AS rd,
           l.q::text AS lq, l.v::text AS lv, l.d::text AS ld
    FROM r FULL OUTER JOIN l
      ON l.day = r.day AND l.currency = r.currency AND l.staff = r.staff AND l.variant = r.variant
    WHERE r.q IS DISTINCT FROM l.q OR r.v IS DISTINCT FROM l.v OR r.d IS DISTINCT FROM l.d
    ORDER BY 1, 2, 3, 4`);
  const n = (v: string | null) => new Prisma.Decimal(v ?? '0').toString();
  return {
    days: days.length,
    // `IS DISTINCT FROM` also flags 1 vs 1.000 (numeric scale); keep only
    // real differences.
    mismatches: rows
      .filter(
        (x) =>
          n(x.rq) !== n(x.lq) || n(x.rv) !== n(x.lv) || n(x.rd) !== n(x.ld),
      )
      .map((x) => ({
        day: x.day,
        currency: x.currency,
        salesStaffId: x.staff,
        variantId: x.variant,
        rollup: { quantity: n(x.rq), value: n(x.rv), lineDiscount: n(x.rd) },
        live: { quantity: n(x.lq), value: n(x.lv), lineDiscount: n(x.ld) },
      })),
  };
}
