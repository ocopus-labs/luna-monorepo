// CH-10: the order stats and the sales register export (OrderService.
// getOrderStats / getTopSellingItems / getPeakHours / getRevenueTrends /
// exportSales, unchanged): sales on the one definition (analytics-brief §3).
import type { BusinessId } from '@ocopus/domain';
import { PayloadTooLargeException } from '@nestjs/common';
import { FINANCE_EXPORT_MAX_ROWS } from '@ocopus/domain';
import {
  businessFinanceContext,
  parseFinanceRange,
  type FinanceRange,
} from 'src/lib/common/utils/finance-range.util';
import {
  itemSales,
  menuCategoryNames,
  placedOrdersByHour,
  salesByDay,
  salesFigures,
  salesRegister,
  salesRegisterCount,
  type SalesRegisterRow,
} from 'src/lib/reporting';
import type { PrismaService } from 'src/modules/prisma';
import { daysWindow, statsRange, type StatsWindowQuery } from './stats-window';

type CountsRow = {
  total: bigint;
  completed: bigint;
  cancelled: bigint;
  active: bigint;
};

/** `getTopSellingItems`' options, defaults applied by the caller. */
export interface TopItemsQuery {
  limit: number;
  days: number;
}

/**
 * Order counts by creation (M10/M11) and sales on the one definition
 * (analytics-brief §3, BE-ANA-01/-06): `totalRevenue` is **net sales**
 * (bills settled in the window minus refunds made in it, business
 * currency) and `averageOrderValue` is gross ÷ bills, so the tile equals
 * the home and the GST page. Business-timezone days (BE-ANA-03).
 */
export async function orderStats(
  prisma: PrismaService,
  businessId: BusinessId,
  query: StatsWindowQuery,
) {
  const { currency, range } = await statsRange(prisma, businessId, query);
  const [counts, sales] = await Promise.all([
    prisma.$queryRaw<[CountsRow]>`
        SELECT
          COUNT(*) as total,
          COUNT(*) FILTER (WHERE status = 'completed') as completed,
          COUNT(*) FILTER (WHERE status = 'cancelled') as cancelled,
          COUNT(*) FILTER (WHERE status = 'active') as active
        FROM orders
        WHERE business_id = ${businessId}
          AND deleted_at IS NULL
          AND created_at >= ${range.start} AND created_at < ${range.end}
      `,
    salesFigures(prisma, {
      scope: businessId,
      currency,
      window: range,
    }),
  ]);

  const row = counts[0];
  return {
    stats: {
      totalOrders: Number(row?.total ?? 0),
      activeOrders: Number(row?.active ?? 0),
      completedOrders: Number(row?.completed ?? 0),
      cancelledOrders: Number(row?.cancelled ?? 0),
      totalRevenue: sales.netSales,
      averageOrderValue: sales.averageBill ?? 0,
    },
  };
}

/**
 * Top items over the last `days` business days: item sales on the
 * window's invoices, cancelled lines excluded (BE-ANA-05), grouped by
 * menu item with its latest name (M16).
 */
export async function topSellingItems(
  prisma: PrismaService,
  businessId: BusinessId,
  query: TopItemsQuery,
) {
  const { currency, range } = await daysWindow(prisma, businessId, query.days);
  const [r, names] = await Promise.all([
    itemSales(prisma, {
      businessId,
      currency,
      window: range,
      limit: Math.max(1, Math.min(query.limit, 100)),
    }),
    menuCategoryNames(prisma, businessId),
  ]);
  return {
    items: r.items.map((i) => ({
      id: i.menuItemId ?? i.key,
      name: i.name,
      // The category's current name, as before (the line stamps its id).
      category: i.categoryId
        ? (names.get(i.categoryId) ?? 'Removed category')
        : 'Menu Item',
      quantitySold: i.quantity,
      revenue: i.value,
    })),
  };
}

function formatHour(hour: number): string {
  const suffix = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 || 12;
  return `${displayHour}:00 ${suffix}`;
}

/**
 * Orders by hour over the last `days` business days, on the business
 * clock (BE-ANA-03): orders placed (cancelled and deleted excluded) and
 * their gross value. All 24 hours, in hour order (BE-ANA-22: the old top
 * six left holes in the POS "busy hours" chart); `busiest` ranks them.
 */
export async function peakHours(
  prisma: PrismaService,
  businessId: BusinessId,
  days: number,
) {
  const { timeZone, currency, range } = await daysWindow(
    prisma,
    businessId,
    days,
  );
  const buckets = await placedOrdersByHour(prisma, {
    businessId,
    currency,
    timeZone,
    window: range,
  });
  return {
    hours: buckets.map((b) => ({
      hour: formatHour(b.hour),
      hourValue: b.hour,
      orderCount: b.orders,
      revenue: b.value,
    })),
    /** Hours with orders, busiest first (ties: earlier hour first). */
    busiest: buckets
      .filter((b) => b.orders > 0)
      .sort((a, b) => b.orders - a.orders || a.hour - b.hour)
      .map((b) => b.hour),
  };
}

/**
 * Net sales per business day over the last `days` days (M1 per day, every
 * day present); `orders` is that day's bills.
 */
export async function revenueTrends(
  prisma: PrismaService,
  businessId: BusinessId,
  days: number,
) {
  const { timeZone, currency, range } = await daysWindow(
    prisma,
    businessId,
    days,
  );
  const rows = await salesByDay(prisma, {
    scope: businessId,
    currency,
    window: range,
    timeZone,
    from: range.from,
    to: range.to,
  });
  return {
    trends: rows.map((d) => ({
      date: d.date,
      revenue: d.netSales,
      orders: d.bills,
    })),
  };
}

/** `exportSales`' range: `YYYY-MM-DD…` keys, either open. */
export interface SalesExportRange {
  from: string | undefined;
  to: string | undefined;
}

const dayKeyOf = (v: string | undefined) => v?.slice(0, 10);

/**
 * The sales register for `orders/export` (BE-ANA-16): counted first, 413
 * `EXPORT_TOO_LARGE` above `FINANCE_EXPORT_MAX_ROWS` (never a silent cap),
 * then every invoice and credit note of the range in time order.
 */
export async function exportSalesRegister(
  prisma: PrismaService,
  businessId: BusinessId,
  window: SalesExportRange,
): Promise<{
  rows: SalesRegisterRow[];
  timeZone: string;
  range: FinanceRange;
}> {
  const { timeZone } = await businessFinanceContext(prisma, businessId);
  const range = parseFinanceRange(
    dayKeyOf(window.from),
    dayKeyOf(window.to),
    timeZone,
  );
  const count = await salesRegisterCount(prisma, businessId, range);
  if (count > FINANCE_EXPORT_MAX_ROWS) {
    throw new PayloadTooLargeException({
      code: 'EXPORT_TOO_LARGE',
      message: `This export has ${count} rows, more than the ${FINANCE_EXPORT_MAX_ROWS} one file can hold. Narrow the range.`,
      details: { limit: FINANCE_EXPORT_MAX_ROWS, rows: count },
    });
  }
  const rows = await salesRegister(
    prisma,
    businessId,
    range,
    FINANCE_EXPORT_MAX_ROWS,
  );
  return { rows, timeZone, range };
}
