import { Prisma } from '@prisma/client';
import { INVOICED_PAYMENT_STATUSES } from '@ocopus/domain';
import type { FinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  dayKeys,
  money,
  salesFiguresBy,
  type ReportingClient,
  type SalesFigures,
} from './sales';
import {
  LIVE_LINE_SQL,
  ORDER_LINES_SQL,
  ORDER_TOTAL_SQL,
  inScope,
  invoiceWindowSql,
  jsonNumeric,
  localDaySql,
  localHourSql,
  type InstantWindow,
} from './sql';

/**
 * Analytics phase B on the one definition of sales (analytics-brief §3,
 * §7.1-§7.2): the trend (M1/M2/M3/M8 per day or week, with the comparison
 * period bucketed the same way), the weekday × hour heatmap (M19), voided
 * lines (M12), new and returning customers (M26) and the stock cost block
 * (M23, M25). Every bucket is on the business clock (BE-ANA-03); every money
 * value is in the business currency, decimal in SQL, rounded once.
 */

const shiftKey = (key: string, delta: number) =>
  new Date(Date.parse(`${key}T00:00:00Z`) + delta * 86_400_000)
    .toISOString()
    .slice(0, 10);

const minKey = (a: string, b: string) => (a < b ? a : b);

export type TrendGrain = 'day' | 'week';

/** Daily up to 92 days, weekly beyond (analytics-brief §7.2). */
export const TREND_DAILY_MAX_DAYS = 92;

export function defaultGrain(range: { from: string; to: string }): TrendGrain {
  return dayKeys(range.from, range.to).length > TREND_DAILY_MAX_DAYS
    ? 'week'
    : 'day';
}

export interface TrendBucket {
  /** `YYYY-MM-DD` keys of the bucket, inclusive (a week may be cut short). */
  from: string;
  to: string;
  netSales: number;
  grossSales: number;
  refunds: number;
  bills: number;
}

/**
 * The buckets of a range: one per day, or seven-day runs counted from
 * `from` (the last one shorter when the range doesn't divide by 7), so a
 * range and its comparison period line up bucket for bucket.
 */
export function trendBuckets(
  range: { from: string; to: string },
  grain: TrendGrain,
): Array<{ from: string; to: string }> {
  const days = dayKeys(range.from, range.to);
  if (grain === 'day') return days.map((d) => ({ from: d, to: d }));
  const out: Array<{ from: string; to: string }> = [];
  for (let i = 0; i < days.length; i += 7) {
    const from = days[i];
    out.push({ from, to: minKey(shiftKey(from, 6), range.to) });
  }
  return out;
}

const pick = (
  f: SalesFigures | undefined,
): Omit<TrendBucket, 'from' | 'to'> => ({
  netSales: f?.netSales ?? 0,
  grossSales: f?.grossSales ?? 0,
  refunds: f?.refunds ?? 0,
  bills: f?.bills ?? 0,
});

/**
 * Sales per bucket over `window` (the range, or the part of it up to now),
 * every bucket present. Keys come from SQL on the business clock: the day,
 * or `floor((day − from) / 7)` for weeks.
 */
export async function salesTrend(
  prisma: ReportingClient,
  q: {
    scope: string;
    currency: string;
    range: Pick<FinanceRange, 'from' | 'to' | 'timeZone'>;
    window: InstantWindow;
    grain: TrendGrain;
  },
): Promise<TrendBucket[]> {
  const buckets = trendBuckets(q.range, q.grain);
  const base = { scope: q.scope, currency: q.currency, window: q.window };
  if (q.grain === 'day') {
    const byDay = await salesFiguresBy(prisma, base, {
      by: 'day',
      timeZone: q.range.timeZone,
    });
    return buckets.map((b) => ({ ...b, ...pick(byDay.get(b.from)) }));
  }
  const byBucket = await salesFiguresBy(prisma, base, {
    by: 'bucket',
    timeZone: q.range.timeZone,
    origin: q.range.from,
    days: 7,
  });
  return buckets.map((b, i) => ({ ...b, ...pick(byBucket.get(String(i))) }));
}

// ── Heatmap (M19, weekday × hour) ─────────────────────────────────────────

export interface HeatCell {
  /** ISO weekday on the business clock: 1 = Monday … 7 = Sunday. */
  weekday: number;
  /** 0–23 on the business clock. */
  hour: number;
  orders: number;
  /** Gross value of those orders in the business currency. */
  value: number;
}

export interface Heatmap {
  /** All 168 cells, Monday 00:00 first. */
  cells: HeatCell[];
  /** Business days in the range on which at least one order was placed. */
  daysWithOrders: number;
  /** Σ cells: equals M10 (orders placed, not cancelled, not deleted). */
  totalOrders: number;
  totalValue: number;
}

/**
 * M19 by weekday and hour (D6, "by time ordered"): orders placed in the
 * window, cancelled and deleted excluded, bucketed on the business clock;
 * the value is the orders' gross total in `currency` (an order in another
 * currency is counted, never valued). One GROUP BY, live (§9).
 */
export async function placedOrdersHeatmap(
  prisma: ReportingClient,
  q: {
    restaurantId: string;
    currency: string;
    timeZone: string;
    window: InstantWindow;
  },
): Promise<Heatmap> {
  const local = Prisma.sql`(o.created_at AT TIME ZONE 'UTC' AT TIME ZONE ${q.timeZone})`;
  const where = Prisma.sql`o.restaurant_id = ${q.restaurantId}
      AND o.deleted_at IS NULL
      AND o.status <> 'cancelled'
      AND o.created_at >= ${q.window.start} AND o.created_at < ${q.window.end}`;
  const [rows, days] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        weekday: number;
        hour: number;
        orders: number;
        value: string | null;
      }>
    >(Prisma.sql`
      SELECT EXTRACT(ISODOW FROM ${local})::int AS weekday,
             ${localHourSql(Prisma.sql`o.created_at`, q.timeZone)} AS hour,
             COUNT(*)::int AS orders,
             COALESCE(SUM(${ORDER_TOTAL_SQL}) FILTER (WHERE o.currency = ${q.currency}), 0)::text AS value
      FROM orders o
      WHERE ${where}
      GROUP BY 1, 2`),
    prisma.$queryRaw<Array<{ days: number }>>(Prisma.sql`
      SELECT COUNT(DISTINCT ${localDaySql(Prisma.sql`o.created_at`, q.timeZone)})::int AS days
      FROM orders o
      WHERE ${where}`),
  ]);
  const at = new Map(rows.map((r) => [`${r.weekday}:${r.hour}`, r]));
  const cells: HeatCell[] = [];
  let totalOrders = 0;
  let totalValue = new Prisma.Decimal(0);
  for (let weekday = 1; weekday <= 7; weekday++) {
    for (let hour = 0; hour < 24; hour++) {
      const r = at.get(`${weekday}:${hour}`);
      const orders = Number(r?.orders ?? 0);
      totalOrders += orders;
      totalValue = totalValue.plus(r?.value ?? 0);
      cells.push({ weekday, hour, orders, value: money(r?.value) });
    }
  }
  return {
    cells,
    daysWithOrders: Number(days[0]?.days ?? 0),
    totalOrders,
    totalValue: money(totalValue),
  };
}

/** How many of each ISO weekday (1–7) a range holds (calendar arithmetic). */
export function weekdayOccurrences(from: string, to: string): number[] {
  const out = [0, 0, 0, 0, 0, 0, 0];
  for (const key of dayKeys(from, to)) {
    const dow = new Date(`${key}T00:00:00Z`).getUTCDay(); // 0 = Sunday
    out[(dow + 6) % 7] += 1;
  }
  return out;
}

// ── Voided lines (M12) ───────────────────────────────────────────────────

export interface VoidedLines {
  /** Cancelled lines on orders created in the window (not cancelled orders). */
  lines: number;
  /** Σ their quantity (numeric). */
  quantity: number;
  /** Σ their `totalPrice` in the business currency. */
  value: number;
}

/**
 * M12: lines with `status = cancelled` on live orders created in the window
 * (a cancelled order is M11, not a void; a deleted one never counts). Value
 * only in the business currency.
 */
export async function voidedLines(
  prisma: ReportingClient,
  q: { restaurantId: string; currency: string; window: InstantWindow },
): Promise<VoidedLines> {
  const qty = jsonNumeric(Prisma.sql`li->'quantity'`);
  const rows = await prisma.$queryRaw<
    Array<{ lines: number; quantity: string | null; value: string | null }>
  >(Prisma.sql`
    SELECT COUNT(*)::int AS lines,
           COALESCE(SUM(CASE WHEN ${qty} > 0 THEN ${qty} ELSE 1 END), 0)::text AS quantity,
           COALESCE(SUM(${jsonNumeric(Prisma.sql`li->'totalPrice'`)}) FILTER (WHERE o.currency = ${q.currency}), 0)::text AS value
    FROM orders o
    CROSS JOIN LATERAL ${ORDER_LINES_SQL}
    WHERE o.restaurant_id = ${q.restaurantId}
      AND o.deleted_at IS NULL
      AND o.status <> 'cancelled'
      AND o.created_at >= ${q.window.start} AND o.created_at < ${q.window.end}
      AND NOT (${LIVE_LINE_SQL})`);
  const r = rows[0];
  return {
    lines: Number(r?.lines ?? 0),
    quantity: Number(r?.quantity ?? 0),
    value: money(r?.value),
  };
}

// ── Customers (M26) ───────────────────────────────────────────────────────

export interface CustomerCounts {
  /** Distinct customers (merged duplicates as their survivor) with a bill. */
  customers: number;
  /** Of those, whose first bill ever is in the window. */
  newCustomers: number;
  returningCustomers: number;
  /** Bills with no customer attached. */
  walkInBills: number;
}

/**
 * M26, counts only (never names): distinct customers on the window's
 * invoices in the business currency, a merged duplicate counted as the
 * customer it was merged into, an erased customer still counted. "New" means
 * the customer's first invoice ever (any currency) falls in the window.
 */
export async function customerCounts(
  prisma: ReportingClient,
  q: { restaurantId: string; currency: string; window: InstantWindow },
): Promise<CustomerCounts> {
  const survivor = Prisma.sql`COALESCE(c.merged_into_id, o.customer_id)`;
  const rows = await prisma.$queryRaw<
    Array<{
      customers: number;
      new_customers: number;
      walk_in: number;
    }>
  >(Prisma.sql`
    WITH inv AS (
      SELECT ${survivor} AS cid
      FROM orders o
      LEFT JOIN customers c ON c.id = o.customer_id AND c.restaurant_id = o.restaurant_id
      WHERE ${invoiceWindowSql(q.restaurantId, q.window)}
        AND o.currency = ${q.currency}
    ), seen AS (
      SELECT DISTINCT cid FROM inv WHERE cid IS NOT NULL
    ), earlier AS (
      SELECT DISTINCT ${survivor} AS cid
      FROM orders o
      LEFT JOIN customers c ON c.id = o.customer_id AND c.restaurant_id = o.restaurant_id
      WHERE ${inScope(Prisma.sql`o.restaurant_id`, q.restaurantId)}
        AND o.deleted_at IS NULL
        AND ${survivor} IN (SELECT cid FROM seen)
        AND (COALESCE(o.supplied_at, o.invoiced_at) < ${q.window.start}
             OR (o.invoiced_at IS NULL
                 AND o.payment_status IN (${Prisma.join([...INVOICED_PAYMENT_STATUSES])})
                 AND o.created_at < ${q.window.start}))
    )
    SELECT (SELECT COUNT(*) FROM seen)::int AS customers,
           (SELECT COUNT(*) FROM seen WHERE cid NOT IN (SELECT cid FROM earlier))::int AS new_customers,
           (SELECT COUNT(*) FROM inv WHERE cid IS NULL)::int AS walk_in`);
  const r = rows[0];
  const customers = Number(r?.customers ?? 0);
  const newCustomers = Number(r?.new_customers ?? 0);
  return {
    customers,
    newCustomers,
    returningCustomers: customers - newCustomers,
    walkInBills: Number(r?.walk_in ?? 0),
  };
}

// ── Stock cost (M23, M25) ─────────────────────────────────────────────────

export interface StockCosts {
  /** M23: −Σ value of `sale` and `sale_reversal` movements; null when nothing sold was costed. */
  costOfSales: number | null;
  /** M25: −Σ value of `waste` movements (0 when none). */
  wastage: number;
  /** Sale movements in the window valued at a cost (> 0). */
  costedSaleMovements: number;
  /** Sale movements of items with no cost (valued at 0 by the ledger). */
  uncostedSaleMovements: number;
}

/** A movement valued at a real cost: a positive unit cost or a non-zero value. */
const COSTED_SQL = Prisma.sql`(COALESCE(t.unit_cost_base, 0) > 0 OR COALESCE(t.value, 0) <> 0)`;

/**
 * Cost of sales and wastage from the stock ledger (weighted average cost,
 * inventory-brief D10): movement values are signed (out < 0) and already
 * rounded to the paisa per row, so the figures are −Σ value by
 * `performedAt`.
 *
 * The ledger values a movement of an item with no cost at **0.00** (never
 * NULL: `movementValue(qty, null)` is 0), so "costed" is a positive unit
 * cost or a non-zero value. With no costed sale movement the cost of sales
 * is `null` (no costs entered, or stock isn't deducted from sales): never
 * "₹0 COGS". Sales of items without a cost alongside costed ones are counted
 * in `uncostedSaleMovements`, so callers can say the figure is partial.
 */
export async function stockCosts(
  prisma: ReportingClient,
  q: { restaurantId: string; window: InstantWindow },
): Promise<StockCosts> {
  const rows = await prisma.$queryRaw<
    Array<{
      cogs: string | null;
      waste: string | null;
      costed: number;
      uncosted: number;
    }>
  >(Prisma.sql`
    SELECT (-COALESCE(SUM(t.value) FILTER (WHERE t.kind IN ('sale', 'sale_reversal')), 0))::text AS cogs,
           (-COALESCE(SUM(t.value) FILTER (WHERE t.kind = 'waste'), 0))::text AS waste,
           COUNT(*) FILTER (WHERE t.kind = 'sale' AND ${COSTED_SQL})::int AS costed,
           COUNT(*) FILTER (WHERE t.kind = 'sale' AND NOT ${COSTED_SQL} AND COALESCE(t.qty_base, 0) <> 0)::int AS uncosted
    FROM stock_transactions t
    WHERE t.restaurant_id = ${q.restaurantId}
      AND t.kind IN ('sale', 'sale_reversal', 'waste')
      AND t.performed_at >= ${q.window.start} AND t.performed_at < ${q.window.end}`);
  const r = rows[0];
  const costed = Number(r?.costed ?? 0);
  return {
    costOfSales: costed > 0 ? money(r?.cogs) : null,
    wastage: money(r?.waste),
    costedSaleMovements: costed,
    uncostedSaleMovements: Number(r?.uncosted ?? 0),
  };
}

/** `part ÷ whole × 100`, one decimal; null on a zero or negative whole. */
export function percentOf(part: number, whole: number): number | null {
  if (!(whole > 0)) return null;
  return new Prisma.Decimal(part)
    .dividedBy(whole)
    .times(100)
    .toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP)
    .toNumber();
}

/** `a − b` in decimal, to the paisa (server-side "Other" rows, profit). */
export function minus(a: number, ...b: number[]): number {
  return money(b.reduce((acc, x) => acc.minus(x), new Prisma.Decimal(a)));
}
