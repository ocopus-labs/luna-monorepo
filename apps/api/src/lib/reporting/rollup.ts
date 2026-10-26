import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { touchAccountingSql } from 'src/lib/accounting';
import {
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import {
  EMPTY_EXCLUDED,
  dayKeys,
  excludedRows,
  figuresOf,
  salesAggRows,
  type DaySales,
  type ExcludedRows,
  type Num,
  type ReportingClient,
  type SalesAggRow,
  type SalesFigures,
} from './sales';
import {
  INVOICE_TIME_SQL,
  LINE_DISCOUNT_SQL,
  LINE_QUANTITY_SQL,
  LINE_SELLER_SQL,
  LINE_SKU_SQL,
  LINE_VALUE_SQL,
  LINE_VARIANT_LABEL_SQL,
  LINE_VARIANT_SQL,
  LIVE_LINE_SQL,
  ORDER_LINES_SQL,
  creditNoteRowsSql,
  invoiceRowsSql,
  invoiceWindowSql,
  type InstantWindow,
} from './sql';

/**
 * The sales rollup (analytics-brief §7.3, §9, D8, BE-ANA-10).
 *
 * `sales_daily` (+ `sales_daily_items`) hold one business's sales per
 * business day, per currency and order source, on exactly the
 * `salesFigures` definition (invoices by invoice date, credit notes by
 * `refunded_at`). A day is **recomputed whole** (delete + insert in one
 * transaction), never incremented, so a missed or doubled event can never
 * drift a figure: the next recompute is simply right.
 *
 * Writes: every order/payment transaction that can move a day's figures
 * appends a `sales_daily_events` row for the affected business days
 * (`markOrderSalesDays`), under a SAVEPOINT so a failure there never blocks
 * the refund or a settlement (the POS order create and staff payments use the
 * one-statement form, perf PR 2). The
 * processor recomputes a day once it has been quiet for 30 s, and the
 * nightly repair recomputes yesterday and the day before at 04:00 business
 * time whatever happened.
 *
 * Reads: a range is served from the rollup only for days that are closed
 * (before today), computed after they closed on the business's current
 * zone (`sales_daily_days`) and have no pending event;
 * every other day (today always) is read live, and the two are added as raw
 * sums before rounding once, so a rolled-up figure equals the live one to
 * the paisa (`rollup.spec.ts` proves rollup = live = GST).
 */

const logger = new Logger('SalesRollup');

/** A client that can both read and write raw SQL (PrismaService or a tx). */
export type RollupClient = ReportingClient & {
  $executeRaw: (
    query: Prisma.Sql,
  ) => Prisma.PrismaPromise<number> | Promise<number>;
};

/** More live islands than this and the whole range is read live. */
const MAX_LIVE_RUNS = 8;

/**
 * RX-33: the `sales_daily_items` shape a recompute writes today. 1 = rows
 * keyed by variant and salesperson, with `line_discount`. A day recomputed
 * before RX-33 (`sales_daily_days.dimensions_version` 0) still holds the
 * right item totals but every line under "no variant, no salesperson", so a
 * reader of those dimensions reads it live (`rollupPlan` `dimensions`).
 */
export const ROLLUP_DIMENSIONS_VERSION = 1;

// ── Writes: the in-transaction marker ───────────────────────────────────

/**
 * Mark the business days these orders' figures live on as dirty: each
 * order's creation day (M10/M11 counts), its invoice day, the days of its
 * completed refunds (a re-price moves their pro-rata tax), and today (a
 * refund or payment being recorded now), all on the business's clock.
 * Over-marking is harmless (a recompute is idempotent).
 *
 * By default it runs inside the caller's transaction under a SAVEPOINT: if
 * the insert fails (a zone Postgres doesn't know, a missing table), only the
 * savepoint rolls back, the write commits, and the nightly repair covers the
 * day. Never throws. Webhook settlements and refunds keep this: a failure
 * there must never stop captured money from reaching its order.
 *
 * `{ savepoint: false }` (perf PR 2) is one statement instead of three
 * round-trips, for the interactive hot paths (POS order create, a staff
 * payment), always inside their transaction: a failure fails that request,
 * which the till retries; nothing has been captured yet. (A Prisma
 * interactive-transaction client can't be told from the root client, so the
 * caller says which form it wants.) A client without `$executeRaw` (a
 * unit-test double) is a no-op.
 */
export async function markOrderSalesDays(
  db: unknown,
  businessId: string,
  orderIds: readonly string[],
  now: Date = new Date(),
  opts: { savepoint?: boolean } = {},
): Promise<void> {
  const run = (db as Partial<RollupClient> | null | undefined)?.$executeRaw;
  if (typeof run !== 'function') return;
  const exec = (q: Prisma.Sql) => Promise.resolve(run.call(db, q));
  const ids = [...new Set(orderIds.filter(Boolean))];
  const sql = markWithBooksSql(businessId, ids, now);
  if (opts.savepoint === false) {
    await exec(sql);
    return;
  }
  let savepoint = false;
  try {
    await exec(Prisma.sql`SAVEPOINT sales_rollup_mark`);
    savepoint = true;
  } catch {
    // Not in a transaction block: the insert below stands alone, and a
    // failure there can't poison anything.
  }
  try {
    await exec(sql);
    if (savepoint) await exec(Prisma.sql`RELEASE SAVEPOINT sales_rollup_mark`);
  } catch (err) {
    if (savepoint) {
      await exec(Prisma.sql`ROLLBACK TO SAVEPOINT sales_rollup_mark`).catch(
        () => undefined,
      );
      // RX-28: the books' re-arm went with the failed marker; it doesn't
      // depend on the zone, so it gets its own try (the nightly repair is
      // the backstop if this fails too).
      if (ids.length) {
        try {
          await exec(Prisma.sql`SAVEPOINT ledger_touch`);
          await exec(
            touchAccountingSql({
              businessId,
              docType: 'sales_invoice',
              docIds: ids,
            }),
          );
          await exec(Prisma.sql`RELEASE SAVEPOINT ledger_touch`);
        } catch {
          await exec(Prisma.sql`ROLLBACK TO SAVEPOINT ledger_touch`).catch(
            () => undefined,
          );
        }
      }
    }
    logger.warn(
      `sales rollup mark skipped for ${businessId} (${err instanceof Error ? err.message.slice(0, 200) : 'unknown'}); the nightly repair covers it`,
    );
  }
}

/**
 * RX-28: the same statement also re-arms each order's books (`sales_invoice`
 * outbox row, `touchAccountingSql`): every path that can move an order's
 * sales figures (an invoice, a payment, a refund, a re-price, a deleted or
 * disputed payment) is a path that can move its journal entries, so the
 * ledger projector re-projects the order. A data-modifying CTE keeps it one
 * statement (perf PR 2) and inside the same savepoint.
 */
export function markWithBooksSql(
  businessId: string,
  orderIds: readonly string[],
  now: Date,
): Prisma.Sql {
  const mark = markSql(businessId, orderIds, now);
  if (orderIds.length === 0) return mark;
  return Prisma.sql`WITH books AS (${touchAccountingSql({
    businessId,
    docType: 'sales_invoice',
    docIds: orderIds,
  })}) ${mark}`;
}

/** The marker insert: one append per affected business day. */
export function markSql(
  businessId: string,
  orderIds: readonly string[],
  now: Date,
): Prisma.Sql {
  const orderDays = orderIds.length
    ? Prisma.sql`
        UNION
        SELECT ((o.created_at AT TIME ZONE 'UTC') AT TIME ZONE r.timezone)::date
        FROM orders o
        WHERE o.business_id = r.id AND o.id IN (${Prisma.join([...orderIds])})
        UNION
        SELECT ((o.invoiced_at AT TIME ZONE 'UTC') AT TIME ZONE r.timezone)::date
        FROM orders o
        WHERE o.business_id = r.id AND o.id IN (${Prisma.join([...orderIds])})
          AND o.invoiced_at IS NOT NULL
        UNION
        SELECT ((o.supplied_at AT TIME ZONE 'UTC') AT TIME ZONE r.timezone)::date
        FROM orders o
        WHERE o.business_id = r.id AND o.id IN (${Prisma.join([...orderIds])})
          AND o.supplied_at IS NOT NULL
        UNION
        SELECT ((rf.refunded_at AT TIME ZONE 'UTC') AT TIME ZONE r.timezone)::date
        FROM refunds rf
        JOIN payments p ON p.id = rf.payment_id AND p.business_id = r.id
        WHERE rf.business_id = r.id AND rf.status = 'completed'
          AND p.order_id IN (${Prisma.join([...orderIds])})`
    : Prisma.empty;
  return Prisma.sql`
    INSERT INTO sales_daily_events (business_id, business_day, created_at)
    SELECT r.id, d.day, now() AT TIME ZONE 'UTC'
    FROM businesses r
    CROSS JOIN LATERAL (
      SELECT (now() AT TIME ZONE r.timezone)::date AS day
      UNION
      SELECT (${now.toISOString()}::timestamptz AT TIME ZONE r.timezone)::date
      ${orderDays}
    ) d
    WHERE r.id = ${businessId} AND d.day IS NOT NULL`;
}

// ── Writes: recompute a day ─────────────────────────────────────────────

/** The business day `[start, end)` on the business clock (D5). */
export function businessDayWindow(day: string, timeZone: string): FinanceRange {
  return parseFinanceRange(day, day, timeZone);
}

export interface RecomputeResult {
  day: string;
  rows: number;
  itemRows: number;
}

/**
 * Recompute one business day from the live tables: delete the day's rows
 * and insert them again, mark the day computed. Run inside a transaction
 * (the caller's): an advisory lock on (business, day) serialises two
 * instances recomputing the same day. Tenant-scoped on every statement.
 */
export async function recomputeSalesDay(
  tx: RollupClient,
  businessId: string,
  day: string,
  timeZone: string,
): Promise<RecomputeResult> {
  const w = businessDayWindow(day, timeZone);
  await tx.$queryRaw(
    Prisma.sql`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${`sales_daily:${businessId}:${day}`}))) l`,
  );
  await tx.$executeRaw(
    Prisma.sql`DELETE FROM sales_daily WHERE business_id = ${businessId} AND business_day = ${day}::date`,
  );
  await tx.$executeRaw(
    Prisma.sql`DELETE FROM sales_daily_items WHERE business_id = ${businessId} AND business_day = ${day}::date`,
  );
  const rows = await tx.$executeRaw(dayInsertSql(businessId, day, w));
  const itemRows = await tx.$executeRaw(itemsInsertSql(businessId, day, w));
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO sales_daily_days (business_id, business_day, time_zone, computed_at, dimensions_version)
    VALUES (${businessId}, ${day}::date, ${timeZone}, now() AT TIME ZONE 'UTC', ${ROLLUP_DIMENSIONS_VERSION})
    ON CONFLICT (business_id, business_day)
    DO UPDATE SET time_zone = EXCLUDED.time_zone, computed_at = EXCLUDED.computed_at,
                  dimensions_version = EXCLUDED.dimensions_version`);
  return { day, rows: Number(rows), itemRows: Number(itemRows) };
}

function dayInsertSql(
  businessId: string,
  day: string,
  w: InstantWindow,
): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO sales_daily (business_id, business_day, currency, order_source,
      invoice_count, invoice_value, taxable_value, tax, discount, service_charge,
      credit_note_count, credit_note_value, credit_note_taxable, credit_note_tax,
      orders_placed, orders_cancelled, computed_at)
    WITH inv AS (
      SELECT x.currency, COALESCE(x.order_source, 'pos') AS src,
             COUNT(*)::int AS n, SUM(x.total) AS v, SUM(x.taxable) AS tv,
             SUM(x.tax) AS t, SUM(x.discount) AS d, SUM(x.service_charge) AS sc
      FROM (${invoiceRowsSql(businessId, w)}) x
      GROUP BY 1, 2
    ), cn AS (
      SELECT x.currency, COALESCE(x.order_source, 'pos') AS src,
             COUNT(*)::int AS n, SUM(x.cv) AS v, SUM(x.cn_taxable) AS tv,
             SUM(x.cn_tax) AS t
      FROM (${creditNoteRowsSql(businessId, w)}) x
      GROUP BY 1, 2
    ), placed AS (
      SELECT o.currency, COALESCE(o.order_source, 'pos') AS src,
             COUNT(*) FILTER (WHERE o.status <> 'cancelled')::int AS p,
             COUNT(*) FILTER (WHERE o.status = 'cancelled')::int AS c
      FROM orders o
      WHERE o.business_id = ${businessId}
        AND o.deleted_at IS NULL
        AND o.created_at >= ${w.start} AND o.created_at < ${w.end}
      GROUP BY 1, 2
    ), keys AS (
      SELECT currency, src FROM inv
      UNION SELECT currency, src FROM cn
      UNION SELECT currency, src FROM placed
    )
    SELECT ${businessId}, ${day}::date, k.currency, k.src,
           COALESCE(inv.n, 0), COALESCE(inv.v, 0), COALESCE(inv.tv, 0),
           COALESCE(inv.t, 0), COALESCE(inv.d, 0), COALESCE(inv.sc, 0),
           COALESCE(cn.n, 0), COALESCE(cn.v, 0), COALESCE(cn.tv, 0),
           COALESCE(cn.t, 0),
           COALESCE(placed.p, 0), COALESCE(placed.c, 0), now() AT TIME ZONE 'UTC'
    FROM keys k
    LEFT JOIN inv ON inv.currency = k.currency AND inv.src = k.src
    LEFT JOIN cn ON cn.currency = k.currency AND cn.src = k.src
    LEFT JOIN placed ON placed.currency = k.currency AND placed.src = k.src`;
}

/**
 * The day's item rows: non-cancelled lines of the day's invoices, per
 * currency, item, stamped category and (RX-33) variant and salesperson,
 * with Σ units, Σ gross line value and Σ line-level discounts. The line
 * columns are the shared `LINE_*_SQL` definitions the live readers use.
 */
export function itemsInsertSql(
  businessId: string,
  day: string,
  w: InstantWindow,
): Prisma.Sql {
  return Prisma.sql`
    INSERT INTO sales_daily_items (business_id, business_day, currency, item_key,
      category_key, variant_id, sales_staff_id, menu_item_id, last_name,
      variant_label, sku, last_at, quantity, item_value, line_discount)
    WITH lines AS (
      SELECT o.currency,
             COALESCE(NULLIF(li->>'menuItemId', ''), 'name:' || COALESCE(li->>'name', '')) AS key,
             COALESCE(NULLIF(li->>'categoryId', ''), '') AS category_key,
             ${LINE_VARIANT_SQL} AS variant_id,
             ${LINE_SELLER_SQL} AS sales_staff_id,
             NULLIF(li->>'menuItemId', '') AS menu_item_id,
             li->>'name' AS name,
             ${LINE_VARIANT_LABEL_SQL} AS variant_label,
             ${LINE_SKU_SQL} AS sku,
             ${LINE_QUANTITY_SQL} AS quantity,
             ${LINE_VALUE_SQL} AS value,
             ${LINE_DISCOUNT_SQL} AS line_discount,
             ${INVOICE_TIME_SQL} AS ts
      FROM orders o
      CROSS JOIN LATERAL ${ORDER_LINES_SQL}
      WHERE ${invoiceWindowSql(businessId, w)}
        AND ${LIVE_LINE_SQL}
    )
    SELECT ${businessId}, ${day}::date, currency, key, category_key,
           variant_id, sales_staff_id,
           (array_agg(menu_item_id ORDER BY ts DESC))[1],
           (array_agg(name ORDER BY ts DESC))[1],
           (array_agg(variant_label ORDER BY ts DESC))[1],
           (array_agg(sku ORDER BY ts DESC))[1],
           MAX(ts), SUM(quantity), SUM(value), SUM(line_discount)
    FROM lines
    GROUP BY currency, key, category_key, variant_id, sales_staff_id`;
}

// ── Reads: which days come from the rollup ──────────────────────────────

/** A live island: inclusive day keys and their instant window. */
export interface LiveRun extends InstantWindow {
  from: string;
  to: string;
}

export interface RollupPlan {
  /** Days read from `sales_daily` (closed, computed, no pending event). */
  rolled: string[];
  /** Everything else, as contiguous windows. */
  live: LiveRun[];
}

export interface RollupRange {
  businessId: string;
  timeZone: string;
  /** Inclusive `YYYY-MM-DD` keys. */
  from: string;
  to: string;
  /** Today's key on the business clock: never from the rollup. */
  today: string;
  /**
   * RX-33: the reader groups by variant or salesperson, so only days
   * recomputed with those dimensions (`ROLLUP_DIMENSIONS_VERSION`) are
   * served from the rollup; older days are read live.
   */
  dimensions?: boolean;
}

/**
 * Split a range into rolled-up days and live windows. Any failure (the
 * tables not migrated yet) means "all live": the rollup is an optimisation,
 * never a dependency.
 */
export async function rollupPlan(
  prisma: ReportingClient,
  r: RollupRange,
): Promise<RollupPlan> {
  const all = dayKeys(r.from, r.to);
  const whole = (): RollupPlan => ({
    rolled: [],
    live: [run(r.from, r.to, r.timeZone)],
  });
  let safe: Set<string>;
  try {
    const rows = await prisma.$queryRaw<Array<{ day: string }>>(Prisma.sql`
      SELECT to_char(d.business_day, 'YYYY-MM-DD') AS day
      FROM sales_daily_days d
      WHERE d.business_id = ${r.businessId}
        AND d.business_day >= ${r.from}::date
        AND d.business_day <= ${r.to}::date
        AND d.business_day < ${r.today}::date
        -- Computed on the business's current clock (a zone change reads
        -- live until recomputed) and after the day had closed, so a write
        -- path without a marker can never leave a closed day stale.
        AND d.time_zone = ${r.timeZone}
        ${r.dimensions ? Prisma.sql`AND d.dimensions_version >= ${ROLLUP_DIMENSIONS_VERSION}` : Prisma.empty}
        AND d.computed_at >= (((d.business_day + 1)::timestamp AT TIME ZONE ${r.timeZone}) AT TIME ZONE 'UTC')
        AND NOT EXISTS (
          SELECT 1 FROM sales_daily_events e
          WHERE e.business_id = d.business_id
            AND e.business_day = d.business_day
        )`);
    safe = new Set(rows.map((x) => x.day));
  } catch {
    return whole();
  }
  if (safe.size === 0) return whole();
  const rolled: string[] = [];
  const live: LiveRun[] = [];
  let start: string | null = null;
  let prev: string | null = null;
  for (const day of all) {
    if (safe.has(day)) {
      rolled.push(day);
      if (start && prev) live.push(run(start, prev, r.timeZone));
      start = null;
    } else if (!start) {
      start = day;
    }
    prev = day;
  }
  if (start && prev) live.push(run(start, prev, r.timeZone));
  if (live.length > MAX_LIVE_RUNS) return whole();
  return { rolled, live };
}

function run(from: string, to: string, timeZone: string): LiveRun {
  const w = parseFinanceRange(from, to, timeZone);
  return { from, to, start: w.start, end: w.end };
}

interface RolledRow {
  k: string | null;
  bills: number | bigint | null;
  gross: Num;
  tax: Num;
  taxable: Num;
  discount: Num;
  service_charge: Num;
  notes: number | bigint | null;
  cn_value: Num;
  cn_tax: Num;
  cn_taxable: Num;
}

type RolledKey = 'none' | 'day' | 'source';

function rolledKeySql(key: RolledKey): Prisma.Sql {
  switch (key) {
    case 'none':
      return Prisma.sql`''`;
    case 'day':
      return Prisma.sql`to_char(s.business_day, 'YYYY-MM-DD')`;
    case 'source':
      return Prisma.sql`s.order_source`;
  }
}

/** Raw sums from `sales_daily` for the rolled days, per key, one currency. */
async function rolledSums(
  prisma: ReportingClient,
  businessId: string,
  currency: string,
  days: string[],
  key: RolledKey,
): Promise<SalesAggRow[]> {
  if (!days.length) return [];
  const k = rolledKeySql(key);
  // Days with nothing in the business currency still produce no row, exactly
  // like the live statement (a key with no invoices and no credit notes).
  return prisma.$queryRaw<RolledRow[]>(Prisma.sql`
    SELECT ${k} AS k,
           SUM(s.invoice_count)::int AS bills,
           SUM(s.invoice_value)::text AS gross,
           SUM(s.tax)::text AS tax,
           SUM(s.taxable_value)::text AS taxable,
           SUM(s.discount)::text AS discount,
           SUM(s.service_charge)::text AS service_charge,
           SUM(s.credit_note_count)::int AS notes,
           SUM(s.credit_note_value)::text AS cn_value,
           SUM(s.credit_note_tax)::text AS cn_tax,
           SUM(s.credit_note_taxable)::text AS cn_taxable
    FROM sales_daily s
    WHERE s.business_id = ${businessId}
      AND s.currency = ${currency}
      AND s.business_day IN (${Prisma.join(days.map((d) => Prisma.sql`${d}::date`))})
      AND (s.invoice_count > 0 OR s.credit_note_count > 0)
    GROUP BY 1`);
}

/** Other-currency invoices and credit notes on the rolled days (BE-ANA-04). */
async function rolledExcluded(
  prisma: ReportingClient,
  businessId: string,
  currency: string,
  days: string[],
): Promise<ExcludedRows> {
  if (!days.length) return EMPTY_EXCLUDED;
  const rows = await prisma.$queryRaw<
    Array<{ count: number | null; currencies: string[] | null }>
  >(Prisma.sql`
    SELECT COALESCE(SUM(s.invoice_count + s.credit_note_count), 0)::int AS count,
           COALESCE(array_agg(DISTINCT s.currency)
             FILTER (WHERE s.invoice_count + s.credit_note_count > 0), '{}') AS currencies
    FROM sales_daily s
    WHERE s.business_id = ${businessId}
      AND s.currency <> ${currency}
      AND s.business_day IN (${Prisma.join(days.map((d) => Prisma.sql`${d}::date`))})`);
  return {
    count: Number(rows[0]?.count ?? 0),
    currencies: [...(rows[0]?.currencies ?? [])].sort(),
  };
}

const D = (v: Num) =>
  v instanceof Prisma.Decimal
    ? v
    : new Prisma.Decimal(
        v === null || v === undefined || v === '' ? 0 : String(v),
      );

/** Add raw sums key by key (no rounding: that happens once, in `figuresOf`). */
function addRows(into: Map<string, SalesAggRow>, rows: SalesAggRow[]): void {
  for (const r of rows) {
    const k = r.k ?? '';
    const a = into.get(k);
    if (!a) {
      into.set(k, { ...r, k });
      continue;
    }
    into.set(k, {
      k,
      bills: Number(a.bills ?? 0) + Number(r.bills ?? 0),
      gross: D(a.gross).plus(D(r.gross)).toString(),
      tax: D(a.tax).plus(D(r.tax)).toString(),
      taxable: D(a.taxable).plus(D(r.taxable)).toString(),
      discount: D(a.discount).plus(D(r.discount)).toString(),
      service_charge: D(a.service_charge).plus(D(r.service_charge)).toString(),
      notes: Number(a.notes ?? 0) + Number(r.notes ?? 0),
      cn_value: D(a.cn_value).plus(D(r.cn_value)).toString(),
      cn_tax: D(a.cn_tax).plus(D(r.cn_tax)).toString(),
      cn_taxable: D(a.cn_taxable).plus(D(r.cn_taxable)).toString(),
    });
  }
}

function mergeExcluded(parts: ExcludedRows[]): ExcludedRows {
  return {
    count: parts.reduce((n, p) => n + p.count, 0),
    currencies: [...new Set(parts.flatMap((p) => p.currencies))].sort(),
  };
}

export interface RolledQuery extends RollupRange {
  currency: string;
}

/** Live other-currency rows over the live runs. */
async function liveExcluded(
  prisma: ReportingClient,
  q: RolledQuery,
  live: LiveRun[],
): Promise<ExcludedRows[]> {
  return Promise.all(
    live.map((w) =>
      excludedRows(prisma, {
        scope: q.businessId,
        currency: q.currency,
        window: w,
      }),
    ),
  );
}

async function hybridRows(
  prisma: ReportingClient,
  q: RolledQuery,
  plan: RollupPlan,
  key: RolledKey,
): Promise<Map<string, SalesAggRow>> {
  const liveKey =
    key === 'none'
      ? ({ by: 'none' } as const)
      : key === 'day'
        ? ({ by: 'day', timeZone: q.timeZone } as const)
        : ({ by: 'source' } as const);
  const [rolled, ...live] = await Promise.all([
    rolledSums(prisma, q.businessId, q.currency, plan.rolled, key),
    ...plan.live.map((w) =>
      salesAggRows(
        prisma,
        { scope: q.businessId, currency: q.currency, window: w },
        liveKey,
      ),
    ),
  ]);
  const out = new Map<string, SalesAggRow>();
  addRows(out, rolled);
  for (const rows of live) addRows(out, rows);
  return out;
}

/** M1–M9 over a range: rolled-up closed days + live for the rest. */
export async function rolledSalesFigures(
  prisma: ReportingClient,
  q: RolledQuery,
  plan?: RollupPlan,
): Promise<SalesFigures & { rolledDays: number }> {
  const p = plan ?? (await rollupPlan(prisma, q));
  const [rows, rolledEx, liveEx] = await Promise.all([
    hybridRows(prisma, q, p, 'none'),
    rolledExcluded(prisma, q.businessId, q.currency, p.rolled),
    liveExcluded(prisma, q, p.live),
  ]);
  return {
    ...figuresOf(rows.get(''), mergeExcluded([rolledEx, ...liveEx])),
    rolledDays: p.rolled.length,
  };
}

/** Per business day over a range, every day present (zeros where nothing happened). */
export async function rolledSalesByDay(
  prisma: ReportingClient,
  q: RolledQuery,
  plan?: RollupPlan,
): Promise<DaySales[]> {
  const p = plan ?? (await rollupPlan(prisma, q));
  const rows = await hybridRows(prisma, q, p, 'day');
  return dayKeys(q.from, q.to).map((date) => {
    const f = figuresOf(rows.get(date), EMPTY_EXCLUDED);
    return {
      date,
      netSales: f.netSales,
      grossSales: f.grossSales,
      refunds: f.refunds,
      bills: f.bills,
    };
  });
}

/** Sales by order source (M18) over a range, rolled + live. */
export async function rolledSalesBySource(
  prisma: ReportingClient,
  q: RolledQuery,
  plan?: RollupPlan,
): Promise<Map<string, SalesFigures>> {
  const p = plan ?? (await rollupPlan(prisma, q));
  const rows = await hybridRows(prisma, q, p, 'source');
  return new Map(
    [...rows.entries()].map(([k, r]) => [k, figuresOf(r, EMPTY_EXCLUDED)]),
  );
}
