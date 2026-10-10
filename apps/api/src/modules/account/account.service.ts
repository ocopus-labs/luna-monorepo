import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  listSupportAccess,
  loadImpersonationState,
  startOfDayOffsetInTz,
} from 'src/lib/common';
import {
  formatDateOnlyInTz,
  isValidTimeZone,
} from 'src/lib/common/utils/date.util';
import { soleCurrency } from 'src/lib/common/utils/money.util';
import type { OutletsTodayResponseDto } from './dto/account-response.dto';
import { canSeeRevenue } from '@ocopus/domain';
import { salesFiguresBy } from 'src/lib/reporting';
import {
  AccountDashboard,
  ActivityEvent,
  BusinessAlert,
  BusinessPerformance,
  BusinessSummary,
  DashboardPeriod,
  MetricValue,
  PeakHourPoint,
  RevenuePoint,
  TopItem,
} from './interfaces';
import {
  BusinessHours,
  DayBucket,
  PEAK_HOURS,
  TODAY_HOURS,
  bucketsForPeriod,
  clampToRenderedHour,
  dayKeysInRange,
  hourLabel,
  isOpenNow,
  percentChange,
  windowForPeriod,
} from './account.util';

/** Sparklines on the business leaderboard are always this many days. */
const SPARKLINE_DAYS = 10;
const TOP_ITEM_LIMIT = 6;
const ACTIVITY_LIMIT = 8;
const SUMMARY_CACHE_TTL_MS = 60_000;

/**
 * Orders excluded from every revenue figure below.
 *
 * `status <> 'cancelled'` matches the per-business analytics endpoints so the
 * two tie out. `deleted_at IS NULL` does **not** -- `analytics.service.ts`
 * omits it and therefore counts soft-deleted orders as revenue. That looks like
 * a bug rather than an intent, and `franchise.service.ts` already excludes
 * them, so the stricter filter is used here. Consequence: an account total can
 * read slightly lower than the sum of its per-business dashboards when orders
 * have been soft-deleted.
 */
const LIVE_ORDER_SQL = Prisma.sql`o.status <> 'cancelled' AND o.deleted_at IS NULL`;

interface OutletRow {
  id: string;
  /** The caller's role in this outlet: money only where `canSeeRevenue`. */
  role: string;
  name: string;
  type: string;
  currency: string;
  timezone: string;
  settings: Prisma.JsonValue;
  franchiseId: string | null;
  configSource: string;
}

interface DayAggregateRow {
  restaurantId: string;
  day: string;
  /** Bills (invoices). */
  orders: number;
  /** Net sales. */
  revenue: number;
  /** Gross sales: the average bill's numerator (D3). */
  gross?: number;
}

interface TotalAggregateRow {
  restaurantId: string;
  orders: number;
  revenue: number;
  gross?: number;
}

interface HourAggregateRow {
  hour: number;
  orders: number;
  /** Gross sales in the hour (sales rows only). */
  gross?: number;
  revenue: number;
}

interface CountByDayRow {
  day: string;
  count: number;
}

@Injectable()
export class AccountService {
  /**
   * Per-user memo for the businesses grid, which the doc asks to keep cheap.
   * Deliberately *not* `@HttpCacheTTL` -- that interceptor keys on URL alone,
   * so an account-level route with no `:businessId` in the path would serve one
   * caller's portfolio to every other caller.
   */
  private readonly summaryCache = new Map<
    string,
    { expiresAt: number; value: BusinessSummary[] }
  >();

  constructor(private readonly prisma: PrismaService) {}

  /** Impersonation state of the caller's session (BE-08). */
  getImpersonationState(sessionId: string | undefined) {
    return loadImpersonationState(this.prisma, sessionId);
  }

  /** Support sessions on the caller's own account (Security page, §9). */
  getSupportAccess(userId: string) {
    return listSupportAccess(this.prisma, userId);
  }

  // =========================================================================
  // Shared
  // =========================================================================

  /**
   * Every outlet the caller is an active member of.
   *
   * This is the one place the account endpoints cross `restaurantId`
   * boundaries, and it is the only tenant filter they get: the tenant
   * middleware seeds a scope for `business/:businessId` routes only, so
   * everything downstream must be constrained to these ids explicitly.
   */
  private async getAccessibleOutlets(userId: string): Promise<OutletRow[]> {
    const memberships = await this.prisma.businessUser.findMany({
      where: { userId, status: 'active' },
      select: { restaurantId: true, role: true },
    });
    if (!memberships.length) return [];
    const roleOf = new Map(memberships.map((m) => [m.restaurantId, m.role]));

    const rows = await this.prisma.restaurant.findMany({
      where: {
        id: { in: memberships.map((m) => m.restaurantId) },
        status: { not: 'deleted' },
      },
      select: {
        id: true,
        name: true,
        type: true,
        currency: true,
        timezone: true,
        settings: true,
        franchiseId: true,
        configSource: true,
      },
    });
    return rows.map((r) => ({ ...r, role: roleOf.get(r.id) ?? '' }));
  }

  private businessHoursOf(settings: Prisma.JsonValue): BusinessHours | null {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      return null;
    }
    const hours = (settings as Record<string, unknown>).businessHours;
    if (!hours || typeof hours !== 'object' || Array.isArray(hours))
      return null;
    return hours as BusinessHours;
  }

  // =========================================================================
  // GET /account/outlets/today (analytics-brief an08)
  // =========================================================================

  /**
   * Every outlet the caller belongs to, today on its own clock: open state,
   * orders placed, and (revenue roles there only) net sales and bills on
   * the one definition of sales, in its own currency. One query per
   * window/currency group plus one for the counts, never a call per outlet.
   * No plan or subscription logic: that belongs to each business.
   */
  async getOutletsToday(
    userId: string,
    now: Date = new Date(),
  ): Promise<OutletsTodayResponseDto> {
    const outlets = await this.getAccessibleOutlets(userId);
    if (!outlets.length) {
      return { asOf: now.toISOString(), outlets: [], total: null };
    }
    const slugs = new Map(
      (
        await this.prisma.restaurant.findMany({
          where: { id: { in: outlets.map((o) => o.id) } },
          select: { id: true, slug: true },
        })
      ).map((r) => [r.id, r.slug]),
    );
    const windows = outlets.map((o) => {
      const tz = isValidTimeZone(o.timezone) ? o.timezone : 'UTC';
      return {
        id: o.id,
        currency: o.currency,
        timeZone: tz,
        start: startOfDayOffsetInTz(now, 0, tz),
        end: startOfDayOffsetInTz(now, 1, tz),
      };
    });
    const moneyIds = new Set(
      outlets.filter((o) => canSeeRevenue(o.role)).map((o) => o.id),
    );
    const [sales, counts] = await Promise.all([
      this.windowedTotals(windows.filter((w) => moneyIds.has(w.id))),
      this.ordersPlacedIn(windows),
    ]);
    const rows = outlets
      .map((o, i) => {
        const w = windows[i];
        const money = moneyIds.has(o.id);
        const s = sales.get(o.id) ?? { revenue: 0, orders: 0 };
        return {
          businessId: o.id,
          name: o.name,
          slug: slugs.get(o.id) ?? '',
          type: o.type,
          role: o.role,
          currency: o.currency,
          timeZone: w.timeZone,
          date: formatDateOnlyInTz(now, w.timeZone),
          isOpenNow: isOpenNow(
            this.businessHoursOf(o.settings),
            w.timeZone,
            now,
          ),
          orders: counts.get(o.id) ?? 0,
          money,
          netSales: money ? s.revenue : null,
          bills: money ? s.orders : null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    const byCurrency: Record<string, number> = {};
    for (const r of rows) {
      if (r.netSales === null) continue;
      byCurrency[r.currency] = new Prisma.Decimal(byCurrency[r.currency] ?? 0)
        .plus(r.netSales)
        .toNumber();
    }
    const sole = soleCurrency(byCurrency);
    return {
      asOf: now.toISOString(),
      outlets: rows,
      total:
        sole && Object.keys(byCurrency).length
          ? {
              currency: sole,
              netSales: new Prisma.Decimal(byCurrency[sole])
                .toDecimalPlaces(2)
                .toNumber(),
            }
          : null,
    };
  }

  /** M10 per outlet over each outlet's own window, in one statement. */
  private async ordersPlacedIn(
    windows: { id: string; start: Date; end: Date }[],
  ): Promise<Map<string, number>> {
    if (!windows.length) return new Map();
    const values = Prisma.join(
      windows.map(
        (w) =>
          Prisma.sql`(${w.id}::text, ${w.start}::timestamp, ${w.end}::timestamp)`,
      ),
    );
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; orders: number }>
    >(Prisma.sql`
      SELECT w.id, COUNT(o.id)::int AS orders
      FROM (VALUES ${values}) AS w(id, s, e)
      LEFT JOIN orders o
        ON o.restaurant_id = w.id
       AND o.deleted_at IS NULL
       AND o.status <> 'cancelled'
       AND o.created_at >= w.s AND o.created_at < w.e
      GROUP BY w.id`);
    return new Map(rows.map((r) => [r.id, Number(r.orders)]));
  }

  // =========================================================================
  // 1. GET /account/dashboard
  // =========================================================================

  /**
   * Portfolio rollup across every outlet the caller belongs to.
   *
   * Returns `null` when the caller has no outlets -- the page renders its own
   * empty state rather than an all-zero dashboard.
   *
   * **Timezone caveat:** the window and the series buckets are resolved in a
   * single *account* timezone (the one shared by most of the caller's outlets),
   * because the chart renders one shared x-axis and outlets in different zones
   * cannot share day boundaries. An outlet in another zone therefore has its
   * day boundaries shifted by that offset. The per-outlet endpoints, and
   * `getBusinessSummaries` below, use each outlet's own zone.
   */
  async getAccountDashboard(
    userId: string,
    period: DashboardPeriod,
    now: Date = new Date(),
  ): Promise<AccountDashboard | null> {
    // BE-ANA-02 (b): the rollup is money, so it covers only the outlets where
    // the caller holds a revenue role (MANAGER+ or ACCOUNTANT there). A STAFF
    // member of outlet A who owns outlet B sees B's figures, never A's.
    const outlets = (await this.getAccessibleOutlets(userId)).filter((o) =>
      canSeeRevenue(o.role),
    );
    if (!outlets.length) return null;

    const timeZone = this.dominantTimeZone(outlets);
    const { range, previous } = windowForPeriod(period, timeZone, now);
    const allIds = outlets.map((o) => o.id);

    const currency = await this.dominantCurrency(allIds, range, outlets);
    const mixedCurrency = new Set(outlets.map((o) => o.currency)).size > 1;

    // Only outlets billing in the reported currency contribute. Mixing them
    // would produce a number that is not money in any currency.
    const scoped = outlets.filter((o) => o.currency === currency);
    const ids = scoped.map((o) => o.id);
    if (!ids.length) return null;

    const [
      dayRows,
      previousRows,
      hourRows,
      salesHourRows,
      sparklineRows,
      newCustomerRows,
      previousNewCustomers,
      refundRows,
      previousRefunds,
      lowStockCounts,
      auditEvents,
    ] = await Promise.all([
      this.aggregateByDay(ids, currency, range, timeZone),
      this.aggregateTotals(ids, currency, previous),
      this.aggregateByHour(ids, currency, range, timeZone),
      this.salesByHour(ids, currency, range, timeZone),
      this.aggregateSparklines(ids, currency, timeZone, now),
      this.countNewCustomersByDay(ids, range, timeZone),
      this.countNewCustomers(ids, previous),
      this.countRefundsByDay(ids, range, timeZone),
      this.countRefunds(ids, previous),
      this.countLowStock(ids),
      this.recentAuditEvents(ids),
    ]);

    const days = dayKeysInRange(range, timeZone);
    const buckets = bucketsForPeriod(period, days);

    // Today's series is net sales by the hour invoiced, so its bars tie to
    // the headline (the busiest-hours chart stays by time ordered, D6).
    const series =
      period === 'today'
        ? this.hourlySeries(salesHourRows)
        : this.bucketedSeries(buckets, dayRows);
    const revenueSeries: RevenuePoint[] = series.map(
      ({ gross: _gross, ...point }) => point,
    );

    const byBusiness = this.buildLeaderboard(
      scoped,
      dayRows,
      previousRows,
      sparklineRows,
      lowStockCounts,
      timeZone,
      now,
    );

    const totalRevenue = byBusiness.reduce((sum, b) => sum + b.revenue, 0);
    const totalOrders = byBusiness.reduce((sum, b) => sum + b.orders, 0);
    const previousRevenue = previousRows.reduce((sum, r) => sum + r.revenue, 0);
    const previousOrders = previousRows.reduce((sum, r) => sum + r.orders, 0);

    const newCustomers = newCustomerRows.reduce((sum, r) => sum + r.count, 0);
    const refunds = refundRows.reduce((sum, r) => sum + r.count, 0);

    // Average bill = gross ÷ bills (analytics-brief D3): a refund of last
    // week's bill doesn't shrink today's average.
    const totalGross = dayRows.reduce(
      (sum, r) => sum + (r.gross ?? r.revenue),
      0,
    );
    const previousGross = previousRows.reduce(
      (sum, r) => sum + (r.gross ?? r.revenue),
      0,
    );
    const previousAov = previousOrders ? previousGross / previousOrders : 0;
    const currentAov = totalOrders ? totalGross / totalOrders : 0;

    const totals = {
      revenue: {
        value: Math.round(totalRevenue),
        change: percentChange(totalRevenue, previousRevenue),
        sparkline: revenueSeries.map((p) => p.revenue),
      },
      orders: {
        value: totalOrders,
        change: percentChange(totalOrders, previousOrders),
        sparkline: revenueSeries.map((p) => p.orders),
      },
      avgOrderValue: {
        value: Math.round(currentAov),
        change: percentChange(currentAov, previousAov),
        // Gross ÷ bills per bucket, like the headline (D3).
        sparkline: series.map((p) =>
          p.orders ? Math.round(p.gross / p.orders) : 0,
        ),
      },
      newCustomers: this.countMetric(
        newCustomers,
        previousNewCustomers,
        buckets,
        newCustomerRows,
        period,
      ),
      refunds: this.countMetric(
        refunds,
        previousRefunds,
        buckets,
        refundRows,
        period,
      ),
    };

    return {
      period,
      currency,
      mixedCurrency,
      totals,
      revenueSeries,
      byBusiness,
      peakHours: this.buildPeakHours(hourRows),
      topItems: await this.topItems(ids, currency, range),
      activity: this.buildActivity(auditEvents, outlets),
    };
  }

  /** Timezone shared by the most outlets -- the account's reporting zone. */
  private dominantTimeZone(outlets: OutletRow[]): string {
    const counts = new Map<string, number>();
    for (const outlet of outlets) {
      counts.set(outlet.timezone, (counts.get(outlet.timezone) ?? 0) + 1);
    }
    return [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )[0][0];
  }

  /**
   * The currency the account's activity is mostly denominated in, by order
   * count in the window. Falls back to the currency held by the most outlets
   * when the window is empty, so a quiet period still reports a stable code.
   */
  private async dominantCurrency(
    ids: string[],
    range: { start: Date; end: Date },
    outlets: OutletRow[],
  ): Promise<string> {
    const rows = await this.prisma.$queryRaw<
      { currency: string; orders: number }[]
    >(Prisma.sql`
      SELECT o.currency AS "currency", COUNT(*)::int AS "orders"
      FROM orders o
      WHERE o.restaurant_id IN (${Prisma.join(ids)})
        AND ${LIVE_ORDER_SQL}
        AND o.created_at >= ${range.start}
        AND o.created_at < ${range.end}
      GROUP BY o.currency
      ORDER BY "orders" DESC, o.currency ASC
      LIMIT 1
    `);

    if (rows.length) return rows[0].currency;

    const counts = new Map<string, number>();
    for (const outlet of outlets) {
      counts.set(outlet.currency, (counts.get(outlet.currency) ?? 0) + 1);
    }
    return [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )[0][0];
  }

  // ---- aggregate queries --------------------------------------------------

  /**
   * Net sales and bills per outlet per business day, on the one definition
   * of sales (analytics-brief §3: invoices by `invoicedAt`, credit notes in
   * the day they were made, `currency` only).
   */
  private async aggregateByDay(
    ids: string[],
    currency: string,
    range: { start: Date; end: Date },
    timeZone: string,
  ): Promise<DayAggregateRow[]> {
    const byKey = await salesFiguresBy(
      this.prisma,
      { scope: ids, currency, window: range },
      { by: 'restaurant_day', timeZone },
    );
    return [...byKey.entries()].map(([k, f]) => {
      const [restaurantId, day] = k.split('|');
      return {
        restaurantId,
        day,
        orders: f.bills,
        revenue: f.netSales,
        gross: f.grossSales,
      };
    });
  }

  /** Net sales and bills per outlet over a window (same definition). */
  private async aggregateTotals(
    ids: string[],
    currency: string,
    range: { start: Date; end: Date },
  ): Promise<TotalAggregateRow[]> {
    const byKey = await salesFiguresBy(
      this.prisma,
      { scope: ids, currency, window: range },
      { by: 'restaurant' },
    );
    return [...byKey.entries()].map(([restaurantId, f]) => ({
      restaurantId,
      orders: f.bills,
      revenue: f.netSales,
      gross: f.grossSales,
    }));
  }

  /** Net sales and bills per business-clock hour invoiced (same definition). */
  private async salesByHour(
    ids: string[],
    currency: string,
    range: { start: Date; end: Date },
    timeZone: string,
  ): Promise<HourAggregateRow[]> {
    const byKey = await salesFiguresBy(
      this.prisma,
      { scope: ids, currency, window: range },
      { by: 'hour', timeZone },
    );
    return [...byKey.entries()].map(([hour, f]) => ({
      hour: Number(hour),
      orders: f.bills,
      revenue: f.netSales,
      gross: f.grossSales,
    }));
  }

  private aggregateByHour(
    ids: string[],
    currency: string,
    range: { start: Date; end: Date },
    timeZone: string,
  ): Promise<HourAggregateRow[]> {
    return this.prisma.$queryRaw<HourAggregateRow[]>(Prisma.sql`
      SELECT
        EXTRACT(HOUR FROM o.created_at AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone})::int AS "hour",
        COUNT(*)::int AS "orders",
        COALESCE(SUM((o.pricing->>'total')::numeric), 0)::float8 AS "revenue"
      FROM orders o
      WHERE o.restaurant_id IN (${Prisma.join(ids)})
        AND o.currency = ${currency}
        AND ${LIVE_ORDER_SQL}
        AND o.created_at >= ${range.start}
        AND o.created_at < ${range.end}
      GROUP BY 1
    `);
  }

  /**
   * Fixed 10-day-per-outlet series for the leaderboard sparklines. Kept
   * independent of the selected period so the trend line means the same thing
   * whichever period is on screen.
   */
  private aggregateSparklines(
    ids: string[],
    currency: string,
    timeZone: string,
    now: Date,
  ): Promise<DayAggregateRow[]> {
    const start = startOfDayOffsetInTz(now, -(SPARKLINE_DAYS - 1), timeZone);
    const end = startOfDayOffsetInTz(now, 1, timeZone);
    return this.aggregateByDay(ids, currency, { start, end }, timeZone);
  }

  private countNewCustomersByDay(
    ids: string[],
    range: { start: Date; end: Date },
    timeZone: string,
  ): Promise<CountByDayRow[]> {
    return this.prisma.$queryRaw<CountByDayRow[]>(Prisma.sql`
      SELECT
        to_char(c.created_at AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS "day",
        COUNT(*)::int AS "count"
      FROM customers c
      WHERE c.restaurant_id IN (${Prisma.join(ids)})
        AND c.created_at >= ${range.start}
        AND c.created_at < ${range.end}
      GROUP BY 1
    `);
  }

  private async countNewCustomers(
    ids: string[],
    range: { start: Date; end: Date },
  ): Promise<number> {
    return this.prisma.customer.count({
      where: {
        restaurantId: { in: ids },
        createdAt: { gte: range.start, lt: range.end },
      },
    });
  }

  private countRefundsByDay(
    ids: string[],
    range: { start: Date; end: Date },
    timeZone: string,
  ): Promise<CountByDayRow[]> {
    return this.prisma.$queryRaw<CountByDayRow[]>(Prisma.sql`
      SELECT
        to_char(r.refunded_at AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS "day",
        COUNT(*)::int AS "count"
      FROM refunds r
      WHERE r.restaurant_id IN (${Prisma.join(ids)})
        AND r.status = 'completed'
        AND r.refunded_at >= ${range.start}
        AND r.refunded_at < ${range.end}
      GROUP BY 1
    `);
  }

  private async countRefunds(
    ids: string[],
    range: { start: Date; end: Date },
  ): Promise<number> {
    return this.prisma.refund.count({
      where: {
        restaurantId: { in: ids },
        status: 'completed',
        refundedAt: { gte: range.start, lt: range.end },
      },
    });
  }

  private async countLowStock(ids: string[]): Promise<Map<string, number>> {
    const rows = await this.prisma.inventoryItem.groupBy({
      by: ['restaurantId'],
      where: {
        restaurantId: { in: ids },
        isActive: true,
        status: { in: ['low_stock', 'out_of_stock'] },
      },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.restaurantId, r._count._all]));
  }

  private async topItems(
    ids: string[],
    currency: string,
    range: { start: Date; end: Date },
  ): Promise<TopItem[]> {
    const rows = await this.prisma.$queryRaw<
      {
        name: string;
        businessName: string;
        quantity: number;
        revenue: number;
      }[]
    >(Prisma.sql`
      SELECT
        item->>'name' AS "name",
        r.name AS "businessName",
        COALESCE(SUM((item->>'quantity')::numeric), 0)::float8 AS "quantity",
        COALESCE(SUM(
          COALESCE(
            NULLIF(item->>'totalPrice', '')::numeric,
            NULLIF(item->>'unitPrice', '')::numeric * COALESCE(NULLIF(item->>'quantity', '')::numeric, 1),
            0
          )
        ), 0)::float8 AS "revenue"
      FROM orders o
      JOIN restaurants r ON r.id = o.restaurant_id
      CROSS JOIN LATERAL jsonb_array_elements(o.items) AS item
      WHERE o.restaurant_id IN (${Prisma.join(ids)})
        AND o.currency = ${currency}
        AND ${LIVE_ORDER_SQL}
        AND o.created_at >= ${range.start}
        AND o.created_at < ${range.end}
        AND jsonb_typeof(o.items) = 'array'
        AND item->>'name' IS NOT NULL
        AND ${Prisma.sql`COALESCE(item->>'status', '') <> 'cancelled'`}
      GROUP BY 1, 2
      ORDER BY "revenue" DESC
      LIMIT ${TOP_ITEM_LIMIT}
    `);

    return rows.map((row) => ({
      name: row.name,
      businessName: row.businessName,
      quantity: Math.round(row.quantity),
      revenue: Math.round(row.revenue),
    }));
  }

  private recentAuditEvents(ids: string[]) {
    return this.prisma.auditLog.findMany({
      where: { restaurantId: { in: ids } },
      orderBy: { createdAt: 'desc' },
      take: ACTIVITY_LIMIT,
      select: {
        id: true,
        restaurantId: true,
        action: true,
        resource: true,
        details: true,
        createdAt: true,
      },
    });
  }

  // ---- shaping ------------------------------------------------------------

  private bucketedSeries(
    buckets: DayBucket[],
    rows: DayAggregateRow[],
  ): Array<RevenuePoint & { gross: number }> {
    const byDay = new Map<
      string,
      { revenue: number; orders: number; gross: number }
    >();
    for (const row of rows) {
      const entry = byDay.get(row.day) ?? { revenue: 0, orders: 0, gross: 0 };
      entry.revenue += row.revenue;
      entry.orders += row.orders;
      entry.gross += row.gross ?? row.revenue;
      byDay.set(row.day, entry);
    }

    return buckets.map((bucket) => {
      let revenue = 0;
      let orders = 0;
      let gross = 0;
      for (const day of bucket.days) {
        const entry = byDay.get(day);
        if (entry) {
          revenue += entry.revenue;
          orders += entry.orders;
          gross += entry.gross;
        }
      }
      return {
        date: bucket.label,
        revenue: Math.round(revenue),
        orders,
        gross,
      };
    });
  }

  private hourlySeries(
    rows: HourAggregateRow[],
  ): Array<RevenuePoint & { gross: number }> {
    const byHour = new Map<
      number,
      { revenue: number; orders: number; gross: number }
    >();
    for (const row of rows) {
      const hour = clampToRenderedHour(row.hour);
      const entry = byHour.get(hour) ?? { revenue: 0, orders: 0, gross: 0 };
      entry.revenue += row.revenue;
      entry.orders += row.orders;
      entry.gross += row.gross ?? row.revenue;
      byHour.set(hour, entry);
    }

    return TODAY_HOURS.map((hour) => {
      const entry = byHour.get(hour);
      return {
        date: hourLabel(hour),
        revenue: Math.round(entry?.revenue ?? 0),
        orders: entry?.orders ?? 0,
        gross: entry?.gross ?? 0,
      };
    });
  }

  private buildPeakHours(rows: HourAggregateRow[]): PeakHourPoint[] {
    const byHour = new Map(rows.map((r) => [r.hour, r.orders]));
    return PEAK_HOURS.map((hour) => ({
      hour: `${String(hour).padStart(2, '0')}:00`,
      orders: byHour.get(hour) ?? 0,
    }));
  }

  /**
   * A count metric (new customers, refunds) shaped like the revenue metrics.
   * The sparkline follows the same buckets as the revenue series so all five
   * KPI cards move on the same x-axis; for `today` there is only one day, so it
   * falls back to a flat single-point series rather than inventing hourly data
   * the count queries did not fetch.
   */
  private countMetric(
    value: number,
    previous: number,
    buckets: DayBucket[],
    rows: CountByDayRow[],
    period: DashboardPeriod,
  ): MetricValue {
    const byDay = new Map(rows.map((r) => [r.day, r.count]));
    const sparkline =
      period === 'today'
        ? TODAY_HOURS.map(() => value)
        : buckets.map((bucket) =>
            bucket.days.reduce((sum, day) => sum + (byDay.get(day) ?? 0), 0),
          );

    return { value, change: percentChange(value, previous), sparkline };
  }

  private buildLeaderboard(
    outlets: OutletRow[],
    dayRows: DayAggregateRow[],
    previousRows: TotalAggregateRow[],
    sparklineRows: DayAggregateRow[],
    lowStock: Map<string, number>,
    timeZone: string,
    now: Date,
  ): BusinessPerformance[] {
    const totals = new Map<
      string,
      { revenue: number; orders: number; gross: number }
    >();
    for (const row of dayRows) {
      const entry = totals.get(row.restaurantId) ?? {
        revenue: 0,
        orders: 0,
        gross: 0,
      };
      entry.revenue += row.revenue;
      entry.orders += row.orders;
      entry.gross += row.gross ?? row.revenue;
      totals.set(row.restaurantId, entry);
    }

    const previous = new Map(previousRows.map((r) => [r.restaurantId, r]));

    const sparkDays = dayKeysInRange(
      {
        start: startOfDayOffsetInTz(now, -(SPARKLINE_DAYS - 1), timeZone),
        end: startOfDayOffsetInTz(now, 1, timeZone),
      },
      timeZone,
    );
    const sparkIndex = new Map<string, Map<string, number>>();
    for (const row of sparklineRows) {
      let byDay = sparkIndex.get(row.restaurantId);
      if (!byDay) {
        byDay = new Map();
        sparkIndex.set(row.restaurantId, byDay);
      }
      byDay.set(row.day, (byDay.get(row.day) ?? 0) + row.revenue);
    }

    const portfolioRevenue = [...totals.values()].reduce(
      (sum, t) => sum + t.revenue,
      0,
    );

    return outlets
      .map((outlet) => {
        const total = totals.get(outlet.id) ?? {
          revenue: 0,
          orders: 0,
          gross: 0,
        };
        const prior = previous.get(outlet.id);
        const byDay = sparkIndex.get(outlet.id);
        const lowStockCount = lowStock.get(outlet.id) ?? 0;
        const open = isOpenNow(
          this.businessHoursOf(outlet.settings),
          outlet.timezone,
          now,
        );

        const status: BusinessPerformance['status'] = lowStockCount
          ? 'attention'
          : open
            ? 'open'
            : 'closed';

        return {
          businessId: outlet.id,
          revenue: Math.round(total.revenue),
          revenueChange: percentChange(total.revenue, prior?.revenue ?? 0),
          share: portfolioRevenue ? total.revenue / portfolioRevenue : 0,
          orders: total.orders,
          avgOrderValue: total.orders
            ? Math.round(total.gross / total.orders)
            : 0,
          sparkline: sparkDays.map((day) => Math.round(byDay?.get(day) ?? 0)),
          status,
          ...(lowStockCount
            ? {
                statusNote: `Low stock on ${lowStockCount} item${
                  lowStockCount === 1 ? '' : 's'
                }`,
              }
            : {}),
        };
      })
      .sort((a, b) => b.revenue - a.revenue);
  }

  /**
   * Map audit-log rows onto the activity feed.
   *
   * The audit log is the only cross-cutting event stream that exists today, so
   * the feed is as rich as that log is. Resources that do not map to one of the
   * feed's five kinds fall back to `order`, which is what the icon set treats
   * as the neutral case.
   */
  private buildActivity(
    events: {
      id: string;
      restaurantId: string;
      action: string;
      resource: string;
      details: Prisma.JsonValue;
      createdAt: Date;
    }[],
    outlets: OutletRow[],
    now: Date = new Date(),
  ): ActivityEvent[] {
    const nameById = new Map(outlets.map((o) => [o.id, o.name]));

    return events.map((event) => {
      const resource = event.resource?.toLowerCase() ?? '';
      const action = event.action?.toLowerCase() ?? '';

      // Unrecognised resources fall back to `staff`, not `order`: every audit
      // row is a person-performed action, so the person icon is merely generic
      // whereas an order receipt against a settings change is actively wrong.
      let kind: ActivityEvent['kind'] = 'staff';
      if (action.includes('refund')) kind = 'refund';
      else if (resource.includes('order')) kind = 'order';
      else if (resource.includes('payment') || resource.includes('payout')) {
        kind = 'payout';
      } else if (resource.includes('inventory') || resource.includes('stock')) {
        kind = 'stock';
      }

      const details =
        event.details &&
        typeof event.details === 'object' &&
        !Array.isArray(event.details)
          ? (event.details as Record<string, unknown>)
          : {};
      const rawAmount = details.total ?? details.amount;
      const amount =
        typeof rawAmount === 'number' && Number.isFinite(rawAmount)
          ? rawAmount
          : undefined;

      return {
        id: event.id,
        kind,
        title: this.humanizeAction(event.action, event.resource),
        description:
          typeof details.description === 'string'
            ? details.description
            : this.humanizeResource(event.resource),
        businessName: nameById.get(event.restaurantId) ?? 'Unknown business',
        minutesAgo: Math.max(
          0,
          Math.round((now.getTime() - event.createdAt.getTime()) / 60_000),
        ),
        ...(amount !== undefined ? { amount } : {}),
      };
    });
  }

  private humanizeAction(action: string, resource: string): string {
    const words = (action ?? '').replace(/[_.]/g, ' ').trim().toLowerCase();
    if (!words) return this.humanizeResource(resource);
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  private humanizeResource(resource: string): string {
    const words = (resource ?? '').replace(/[_.]/g, ' ').trim();
    if (!words) return 'Activity';
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  // =========================================================================
  // 2. GET /account/businesses/summary
  // =========================================================================

  /**
   * Per-outlet operational summary for the businesses grid.
   *
   * Returns only what `getUserBusinesses()` does not already carry -- the page
   * merges this onto the real business records by id. Every accessible outlet
   * gets an entry, including quiet ones, because the grid renders a card
   * regardless.
   *
   * Unlike the dashboard, each outlet's "today" is resolved in **its own**
   * timezone, which is the whole point of the `isOpenNow` and `todayRevenue`
   * fields.
   */
  async getBusinessSummaries(
    userId: string,
    now: Date = new Date(),
  ): Promise<BusinessSummary[]> {
    const cached = this.summaryCache.get(userId);
    if (cached && cached.expiresAt > now.getTime()) return cached.value;

    const outlets = await this.getAccessibleOutlets(userId);
    if (!outlets.length) {
      this.summaryCache.set(userId, {
        expiresAt: now.getTime() + SUMMARY_CACHE_TTL_MS,
        value: [],
      });
      return [];
    }

    const ids = outlets.map((o) => o.id);

    // Each outlet's day boundaries differ, so the windows are built per outlet
    // and joined in SQL rather than applying one range to all of them.
    const windows = outlets.map((outlet) => ({
      id: outlet.id,
      currency: outlet.currency,
      todayStart: startOfDayOffsetInTz(now, 0, outlet.timezone),
      yesterdayStart: startOfDayOffsetInTz(now, -1, outlet.timezone),
      sparklineStart: startOfDayOffsetInTz(now, -6, outlet.timezone),
      tomorrowStart: startOfDayOffsetInTz(now, 1, outlet.timezone),
    }));

    const [
      today,
      yesterday,
      sparklines,
      staff,
      activeStaff,
      pending,
      lastOrder,
      lowStock,
      alerts,
    ] = await Promise.all([
      this.windowedTotals(
        windows.map((w) => ({
          id: w.id,
          currency: w.currency,
          start: w.todayStart,
          end: w.tomorrowStart,
        })),
      ),
      // Same *elapsed* slice of yesterday, so a mid-morning comparison is not
      // measured against a full day.
      this.windowedTotals(
        windows.map((w) => ({
          id: w.id,
          currency: w.currency,
          start: w.yesterdayStart,
          end: new Date(
            w.yesterdayStart.getTime() +
              (now.getTime() - w.todayStart.getTime()),
          ),
        })),
      ),
      this.summarySparklines(windows, outlets),
      this.countStaff(ids),
      this.countActiveStaff(ids),
      this.countPendingOrders(ids),
      this.lastOrderAt(ids),
      this.countLowStock(ids),
      this.alertSignals(userId, outlets, now),
    ]);

    const value = outlets.map((outlet) => {
      const todayTotal = today.get(outlet.id) ?? { revenue: 0, orders: 0 };
      const yesterdayTotal = yesterday.get(outlet.id) ?? {
        revenue: 0,
        orders: 0,
      };
      const open = isOpenNow(
        this.businessHoursOf(outlet.settings),
        outlet.timezone,
        now,
      );
      const lastAt = lastOrder.get(outlet.id);
      const lowStockCount = lowStock.get(outlet.id) ?? 0;
      // BE-ANA-02 (b): money only where the caller holds a revenue role.
      const money = canSeeRevenue(outlet.role);

      const outletAlerts: BusinessAlert[] = [];
      if (lowStockCount) {
        outletAlerts.push({
          kind: 'stock',
          message: `${lowStockCount} item${lowStockCount === 1 ? '' : 's'} below reorder point`,
          severity: 'warning',
        });
      }
      outletAlerts.push(...(alerts.get(outlet.id) ?? []));

      return {
        businessId: outlet.id,
        isOpenNow: open,
        todayRevenue: money ? Math.round(todayTotal.revenue) : null,
        todayOrders: todayTotal.orders,
        revenueChange: money
          ? percentChange(todayTotal.revenue, yesterdayTotal.revenue)
          : null,
        sparkline: money ? (sparklines.get(outlet.id) ?? []) : [],
        staffCount: staff.get(outlet.id) ?? 0,
        activeStaffNow: activeStaff.get(outlet.id) ?? 0,
        pendingOrders: pending.get(outlet.id) ?? 0,
        alerts: outletAlerts,
        lastActivityMinutesAgo: lastAt
          ? Math.max(0, Math.round((now.getTime() - lastAt.getTime()) / 60_000))
          : null,
        currency: outlet.currency,
      };
    });

    this.summaryCache.set(userId, {
      expiresAt: now.getTime() + SUMMARY_CACHE_TTL_MS,
      value,
    });
    return value;
  }

  /**
   * Net sales and bills for a *different* window per outlet, on the one
   * definition of sales, each in its own currency. Outlets sharing a window
   * and currency (most accounts: one timezone, one currency) share a query.
   */
  private async windowedTotals(
    windows: { id: string; currency: string; start: Date; end: Date }[],
  ): Promise<Map<string, { revenue: number; orders: number }>> {
    const groups = new Map<string, typeof windows>();
    for (const w of windows) {
      const key = `${w.currency}|${w.start.getTime()}|${w.end.getTime()}`;
      const group = groups.get(key);
      if (group) group.push(w);
      else groups.set(key, [w]);
    }
    const out = new Map<string, { revenue: number; orders: number }>();
    await Promise.all(
      [...groups.values()].map(async (group) => {
        const byOutlet = await salesFiguresBy(
          this.prisma,
          {
            scope: group.map((g) => g.id),
            currency: group[0].currency,
            window: { start: group[0].start, end: group[0].end },
          },
          { by: 'restaurant' },
        );
        for (const [id, f] of byOutlet) {
          out.set(id, { revenue: f.netSales, orders: f.bills });
        }
      }),
    );
    return out;
  }

  /**
   * Last 7 days of net sales per outlet, each bucketed in its own timezone
   * and currency (same definition). Only outlets the caller sees money for.
   */
  private async summarySparklines(
    windows: {
      id: string;
      currency: string;
      sparklineStart: Date;
      tomorrowStart: Date;
    }[],
    outlets: OutletRow[],
  ): Promise<Map<string, number[]>> {
    const zoneById = new Map(outlets.map((o) => [o.id, o.timezone]));
    const revenueIds = new Set(
      outlets.filter((o) => canSeeRevenue(o.role)).map((o) => o.id),
    );
    const result = new Map<string, number[]>();

    const groups = new Map<string, typeof windows>();
    for (const window of windows) {
      if (!revenueIds.has(window.id)) continue;
      const key = `${zoneById.get(window.id) ?? 'UTC'}|${window.currency}`;
      const group = groups.get(key);
      if (group) group.push(window);
      else groups.set(key, [window]);
    }

    await Promise.all(
      [...groups.entries()].map(async ([key, group]) => {
        const zone = key.slice(0, key.lastIndexOf('|'));
        const start = group[0].sparklineStart;
        const end = group[0].tomorrowStart;
        const byKey = await salesFiguresBy(
          this.prisma,
          {
            scope: group.map((g) => g.id),
            currency: group[0].currency,
            window: { start, end },
          },
          { by: 'restaurant_day', timeZone: zone },
        );
        const days = dayKeysInRange({ start, end }, zone);
        for (const window of group) {
          result.set(
            window.id,
            days.map((day) =>
              Math.round(byKey.get(`${window.id}|${day}`)?.netSales ?? 0),
            ),
          );
        }
      }),
    );

    return result;
  }

  private async countStaff(ids: string[]): Promise<Map<string, number>> {
    const rows = await this.prisma.businessUser.groupBy({
      by: ['restaurantId'],
      where: { restaurantId: { in: ids }, status: 'active' },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.restaurantId, r._count._all]));
  }

  /**
   * Staff currently clocked in, from `StaffShift` (the attendance record) --
   * not `Shift`, which is the scheduled roster and stores its times as strings.
   */
  private async countActiveStaff(ids: string[]): Promise<Map<string, number>> {
    const rows = await this.prisma.staffShift.groupBy({
      by: ['restaurantId'],
      where: { restaurantId: { in: ids }, status: 'active' },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.restaurantId, r._count._all]));
  }

  private async countPendingOrders(
    ids: string[],
  ): Promise<Map<string, number>> {
    const rows = await this.prisma.order.groupBy({
      by: ['restaurantId'],
      where: {
        restaurantId: { in: ids },
        status: 'active',
        paymentStatus: { in: ['pending', 'partial'] },
        deletedAt: null,
      },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.restaurantId, r._count._all]));
  }

  private async lastOrderAt(ids: string[]): Promise<Map<string, Date>> {
    const rows = await this.prisma.order.groupBy({
      by: ['restaurantId'],
      where: { restaurantId: { in: ids }, deletedAt: null },
      _max: { createdAt: true },
    });
    return new Map(
      rows
        .filter((r) => r._max.createdAt)
        .map((r) => [r.restaurantId, r._max.createdAt]),
    );
  }

  /**
   * Non-stock alerts.
   *
   * Two shapes of signal are folded together here:
   *
   * - **payment** is per-outlet, read from `settings.paymentCredentials` (that
   *   is where `PaymentCredentialsService` keeps them -- there is no dedicated
   *   table). Outlets that inherit config from a franchise are skipped rather
   *   than resolved, because resolving would mean a franchise lookup per outlet
   *   on a list page and a false "not configured" is worse than a missing hint.
   * - **subscription** is per-*business*: each outlet's own live row (trial
   *   ending, payment failed, on hold).
   *
   * The contract's `sync` kind is never emitted: there is no offline-order or
   * sync-state concept in the schema today, so it is omitted rather than
   * fabricated. The kind stays in the union so the UI needs no change when it
   * lands.
   */
  private async alertSignals(
    _userId: string,
    outlets: OutletRow[],
    now: Date,
  ): Promise<Map<string, BusinessAlert[]>> {
    const result = new Map<string, BusinessAlert[]>();

    const push = (id: string, alert: BusinessAlert): void => {
      const list = result.get(id);
      if (list) list.push(alert);
      else result.set(id, [alert]);
    };

    for (const outlet of outlets) {
      const inheritsConfig =
        !!outlet.franchiseId && outlet.configSource !== 'local';
      if (inheritsConfig) continue;

      const settings =
        outlet.settings &&
        typeof outlet.settings === 'object' &&
        !Array.isArray(outlet.settings)
          ? (outlet.settings as Record<string, unknown>)
          : {};
      const credentials = settings.paymentCredentials;
      const configured =
        !!credentials &&
        typeof credentials === 'object' &&
        Object.keys(credentials).length > 0;

      if (!configured) {
        push(outlet.id, {
          kind: 'payment',
          message: 'Payment gateway not configured',
          severity: 'destructive',
        });
      }
    }

    // Per business (platform-admin brief §3): each outlet's own row.
    const live = outlets.length
      ? await this.prisma.subscription.findMany({
          where: {
            restaurantId: { in: outlets.map((o) => o.id) },
            status: { in: ['trialing', 'past_due', 'on_hold'] },
          },
          select: { restaurantId: true, status: true, trialEnd: true },
        })
      : [];
    for (const sub of live) {
      if (!sub.restaurantId) continue;
      if (sub.status === 'trialing' && sub.trialEnd) {
        const days = Math.ceil(
          (sub.trialEnd.getTime() - now.getTime()) / 86_400_000,
        );
        if (days >= 0 && days <= 7) {
          push(sub.restaurantId, {
            kind: 'subscription',
            message: `Trial ends in ${days} day${days === 1 ? '' : 's'}`,
            severity: days <= 2 ? 'destructive' : 'warning',
          });
        }
      } else if (sub.status === 'past_due') {
        push(sub.restaurantId, {
          kind: 'subscription',
          message: 'Payment failed',
          severity: 'destructive',
        });
      } else if (sub.status === 'on_hold') {
        push(sub.restaurantId, {
          kind: 'subscription',
          message: 'Plan on hold',
          severity: 'destructive',
        });
      }
    }

    return result;
  }
}
