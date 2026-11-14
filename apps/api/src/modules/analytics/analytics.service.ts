import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { USER_ROLES } from '@ocopus/domain';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { PaymentService } from 'src/modules/payment/payment.service';
import { CashDrawerService } from 'src/modules/cash-drawer/cash-drawer.service';
import { ExpenseService } from 'src/modules/expense/expense.service';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import type { FinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  categorySales,
  changeOf,
  compareRange,
  itemSales,
  money,
  netSalesByHour,
  placedOrdersByHour,
  resolveAnalyticsRange,
  salesByDay,
  salesFigures,
  salesFiguresBy,
  type AnalyticsRangeQuery,
  type Comparison,
  type InstantWindow,
  type SalesFigures,
} from 'src/lib/reporting';
import type {
  AnalyticsComparisonDto,
  AnalyticsOverviewResponseDto,
  AnalyticsRangeDto,
  OverviewHourDto,
  SalesFiguresDto,
  SalesReportResponseDto,
  SalesSummaryResponseDto,
  StaffSalesResponseDto,
  StaffSalesRowDto,
  TopItemsResponseDto,
} from './dto/home.dto';
import { recentOrdersInRange } from './home.queries';
import {
  itemsSoldWindows,
  paymentShareWindows,
  sharePct,
  type TileWindows,
} from './home-tiles.queries';

/** Who sees expenses and profit on the overview (§4: not ACCOUNTANT). */
const PROFIT_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

const SPARK_DAYS = 14;

/**
 * UI-4h: the method the dashboard's "Paid by" tile follows: UPI for an
 * Indian business, card everywhere else (UPI is India's).
 */
export function paidByMethodFor(currency: string): string {
  return currency === 'INR' ? 'upi' : 'card';
}

export interface AnalyticsContext {
  timeZone: string;
  currency: string;
  enabledFeatures: string[];
}

export const rangeDto = (r: FinanceRange): AnalyticsRangeDto => ({
  from: r.from,
  to: r.to,
  timeZone: r.timeZone,
});

export const comparisonDto = (c: Comparison): AnalyticsComparisonDto => ({
  mode: c.mode,
  from: c.previous.from,
  to: c.previous.to,
  cutoff: c.cutoff,
});

export const salesDto = (f: SalesFigures): SalesFiguresDto => ({
  netSales: f.netSales,
  grossSales: f.grossSales,
  refunds: f.refunds,
  taxableValue: f.taxableValue,
  tax: f.tax,
  discounts: f.discounts,
  serviceCharge: f.serviceCharge,
  bills: f.bills,
  creditNotes: f.creditNotes,
  averageBill: f.averageBill,
});

/**
 * Analytics on the one definition of sales (analytics-brief §3, §7,
 * BE-ANA-01..06, -09, -13, -14). Every figure comes from
 * `src/lib/reporting`; every range is business-timezone keys through
 * `parseFinanceRange`; every money figure is in the business currency with
 * other-currency rows excluded and counted. Revenue-role gating is on the
 * controller (BE-ANA-02).
 */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentService,
    private readonly drawers: CashDrawerService,
    private readonly expenses: ExpenseService,
  ) {}

  /**
   * The business's zone, currency and features: one read (perf PR 2; it was
   * two). Zone and currency normalised as `businessFinanceContext` does.
   */
  async context(businessId: string): Promise<AnalyticsContext> {
    const row = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true, currency: true, enabledFeatures: true },
    });
    return {
      timeZone:
        row?.timezone && isValidTimeZone(row.timezone) ? row.timezone : 'UTC',
      currency: row?.currency || 'INR',
      enabledFeatures: row?.enabledFeatures ?? [],
    };
  }

  async range(
    businessId: string,
    query: AnalyticsRangeQuery,
    now: Date = new Date(),
  ): Promise<{ ctx: AnalyticsContext; range: FinanceRange }> {
    const ctx = await this.context(businessId);
    return { ctx, range: resolveAnalyticsRange(query, ctx.timeZone, now) };
  }

  /**
   * The home's money (an01, M1–M9, M13, M15, M16, M17, M19, M21–M22): the
   * strip with server deltas (D4), the 14-day net-sales spark, hour values
   * with the comparison ghost, item and category values, the recent orders'
   * amounts, the drawer's expected cash, and profit before stock cost.
   * Uncached (BE-ANA-11): a refund moves it on the next request.
   */
  async getOverview(
    businessId: string,
    query: AnalyticsRangeQuery,
    role: string,
    now: Date = new Date(),
  ): Promise<AnalyticsOverviewResponseDto> {
    const { ctx, range } = await this.range(businessId, query, now);
    const cmp = compareRange(range, now);
    const base = { scope: businessId, currency: ctx.currency };
    const sparkFrom = shiftKey(range.to, -(SPARK_DAYS - 1));
    const sparkRange = resolveAnalyticsRange(
      { from: sparkFrom, to: range.to },
      ctx.timeZone,
      now,
    );
    const showProfit =
      PROFIT_ROLES.includes(role) && ctx.enabledFeatures.includes('expenses');
    // UI-4h tiles: like for like (the same cut as the deltas) + the spark days.
    const tileWindows: TileWindows = {
      range,
      cut: cmp.current,
      previous: cmp.previous,
      spark: sparkRange,
    };
    const paidByMethod = paidByMethodFor(ctx.currency);

    // At most DB_FANOUT_LIMIT reads at once (throughput-tuning §5).
    const run = limitConcurrency(dbFanoutLimit());
    const [
      current,
      previous,
      spark,
      hours,
      items,
      cats,
      paymentSummary,
      recent,
      drawer,
      expenseSummary,
      pieces,
      paidBy,
    ] = await Promise.all([
      run(() => salesFigures(this.prisma, { ...base, window: range })),
      run(() => salesFigures(this.prisma, { ...base, window: cmp.previous })),
      run(() =>
        salesByDay(this.prisma, {
          ...base,
          window: sparkRange,
          timeZone: ctx.timeZone,
          from: sparkRange.from,
          to: sparkRange.to,
        }),
      ),
      this.hourSeries(run, businessId, ctx, range, cmp.ghost),
      run(() =>
        itemSales(this.prisma, {
          businessId,
          currency: ctx.currency,
          window: range,
          limit: 5,
        }),
      ),
      run(() =>
        categorySales(this.prisma, {
          businessId,
          currency: ctx.currency,
          window: range,
          limit: 5,
        }),
      ),
      run(() =>
        this.payments.getPaymentSummary(businessId, {
          from: range.from,
          to: range.to,
        }),
      ),
      run(() => recentOrdersInRange(this.prisma, businessId, range)),
      run(() => this.drawers.getCurrentSession(businessId)),
      showProfit
        ? run(() => this.expenseTotals(businessId, range))
        : Promise.resolve(null),
      run(() =>
        itemsSoldWindows(this.prisma, {
          businessId,
          currency: ctx.currency,
          timeZone: ctx.timeZone,
          windows: tileWindows,
        }),
      ),
      run(() =>
        paymentShareWindows(this.prisma, {
          businessId,
          currency: ctx.currency,
          timeZone: ctx.timeZone,
          method: paidByMethod,
          windows: tileWindows,
        }),
      ),
    ]);

    // In same-weekday mode the current day is compared only up to now.
    const currentCut =
      cmp.mode === 'same_weekday'
        ? await salesFigures(this.prisma, { ...base, window: cmp.current })
        : current;
    const summary = paymentSummary.summary;
    const expenseTotal = expenseSummary
      ? money(
          new Prisma.Decimal(expenseSummary.approvedAmount).plus(
            expenseSummary.paidAmount,
          ),
        )
      : 0;

    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      comparison: comparisonDto(cmp),
      figures: {
        netSales: {
          value: current.netSales,
          compare: changeOf(currentCut.netSales, previous.netSales),
        },
        grossSales: {
          value: current.grossSales,
          compare: changeOf(currentCut.grossSales, previous.grossSales),
        },
        refunds: {
          value: current.refunds,
          compare: changeOf(currentCut.refunds, previous.refunds),
        },
        taxableValue: current.taxableValue,
        tax: current.tax,
        discounts: current.discounts,
        serviceCharge: current.serviceCharge,
        bills: {
          value: current.bills,
          compare: changeOf(currentCut.bills, previous.bills),
        },
        averageBill: {
          value: current.averageBill,
          compare:
            currentCut.averageBill !== null && previous.averageBill !== null
              ? changeOf(currentCut.averageBill, previous.averageBill)
              : null,
        },
        moneyTaken: {
          value: summary.netAmount,
          pending: {
            selfReportAmount: summary.pendingSelfReportAmount,
            selfReportCount: summary.pendingSelfReportCount,
            refundAmount: summary.pendingRefundAmount,
          },
        },
        itemsSold: {
          value: pieces.range,
          compare: changeOf(pieces.cut, pieces.previous),
        },
        paidBy: {
          method: paidByMethod,
          amount: paidBy.method.range,
          total: paidBy.total.range,
          share: sharePct(paidBy.method.range, paidBy.total.range),
          cutShare: sharePct(paidBy.method.cut, paidBy.total.cut),
          previousShare: sharePct(
            paidBy.method.previous,
            paidBy.total.previous,
          ),
        },
        // CQ-5 (A-16): what each method still holds, net of its refunds.
        methods: [...paidBy.byMethod]
          .map(([method, amount]) => ({ method, amount }))
          .filter((x) => x.amount > 0)
          .sort(
            (a, b) => b.amount - a.amount || a.method.localeCompare(b.method),
          ),
      },
      excluded: current.excluded,
      spark: spark.map((d) => ({
        date: d.date,
        netSales: d.netSales,
        bills: d.bills,
        averageBill:
          d.bills > 0
            ? money(new Prisma.Decimal(d.grossSales).dividedBy(d.bills))
            : null,
        itemsSold: pieces.byDay.get(d.date) ?? 0,
        paidByShare: sharePct(
          paidBy.method.byDay.get(d.date) ?? 0,
          paidBy.total.byDay.get(d.date) ?? 0,
        ),
      })),
      hours,
      topItems: {
        items: items.items.map((i) => ({
          key: i.key,
          name: i.name,
          image: i.image,
          quantity: i.quantity,
          value: i.value,
        })),
        totalQuantity: items.totalQuantity,
        totalValue: items.totalValue,
      },
      categories: cats.categories,
      recentOrders: recent.map((o) => ({
        id: o.id,
        total: o.total,
        currency: o.currency,
      })),
      drawer: drawer.session?.totals
        ? { expectedAmount: drawer.session.totals.expectedAmount }
        : null,
      profit: showProfit
        ? {
            expenses: expenseTotal,
            profitBeforeStockCost: money(
              new Prisma.Decimal(current.taxableValue).minus(expenseTotal),
            ),
          }
        : null,
    };
  }

  /**
   * The overview's hour series. `orders` are orders placed in the hour (M19,
   * "when are we busy"); `value` is NET SALES in the hour by the headline's
   * own rule (`netSalesByHour`, CQ-5 / RE-8): the chart sits under "Net
   * sales", so its hours add up to it and never include an unpaid or
   * waiting order. Each read goes through the caller's fan-out cap.
   */
  private async hourSeries(
    run: <T>(task: () => Promise<T>) => Promise<T>,
    businessId: string,
    ctx: AnalyticsContext,
    range: InstantWindow,
    ghost: InstantWindow,
  ): Promise<OverviewHourDto[]> {
    const placed = (window: InstantWindow) =>
      run(() =>
        placedOrdersByHour(this.prisma, {
          businessId,
          currency: ctx.currency,
          timeZone: ctx.timeZone,
          window,
        }),
      );
    const net = (window: InstantWindow) =>
      run(() =>
        netSalesByHour(this.prisma, {
          scope: businessId,
          currency: ctx.currency,
          timeZone: ctx.timeZone,
          window,
        }),
      );
    const [orders, previousOrders, value, previousValue] = await Promise.all([
      placed(range),
      placed(ghost),
      net(range),
      net(ghost),
    ]);
    return orders.map((h, i) => ({
      hour: h.hour,
      orders: h.orders,
      value: value[i] ?? 0,
      previousOrders: previousOrders[i]?.orders ?? 0,
      previousValue: previousValue[i] ?? 0,
    }));
  }

  /** M21: the expenses summary's approved and paid totals (Finance's figure). */
  private async expenseTotals(
    businessId: string,
    range: FinanceRange,
  ): Promise<{ approvedAmount: number; paidAmount: number }> {
    const s = await this.expenses.getSummary(businessId, range.from, range.to);
    return { approvedAmount: s.approvedAmount, paidAmount: s.paidAmount };
  }

  /** M1–M9 for a range (analytics/sales, the MCP sales summary). */
  async getSalesSummary(
    businessId: string,
    query: AnalyticsRangeQuery,
    now: Date = new Date(),
  ): Promise<SalesSummaryResponseDto> {
    const { ctx, range } = await this.range(businessId, query, now);
    const f = await salesFigures(this.prisma, {
      scope: businessId,
      currency: ctx.currency,
      window: range,
    });
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      summary: salesDto(f),
      excluded: f.excluded,
    };
  }

  /** M16 for a range. */
  async getTopSellingItems(
    businessId: string,
    query: AnalyticsRangeQuery,
    limit = 10,
    now: Date = new Date(),
  ): Promise<TopItemsResponseDto> {
    const { ctx, range } = await this.range(businessId, query, now);
    const r = await itemSales(this.prisma, {
      businessId,
      currency: ctx.currency,
      window: range,
      limit: Math.max(1, Math.min(limit, 100)),
    });
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      items: r.items.map((i) => ({
        key: i.key,
        name: i.name,
        image: i.image,
        quantity: i.quantity,
        value: i.value,
      })),
      totalQuantity: r.totalQuantity,
      totalValue: r.totalValue,
    };
  }

  /**
   * M20: bills, gross and net per order taker (`Order.staffId`); credit
   * notes follow the order's staff. Grouped by id, named from the current
   * user record (BE-ANA-15); orders without one are the "No staff" row, so
   * the rows sum to net sales.
   */
  async getStaffPerformance(
    businessId: string,
    query: AnalyticsRangeQuery,
    now: Date = new Date(),
  ): Promise<StaffSalesResponseDto> {
    const { ctx, range } = await this.range(businessId, query, now);
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      staff: await this.staffRows(businessId, ctx.currency, range),
    };
  }

  async staffRows(
    businessId: string,
    currency: string,
    range: FinanceRange,
  ): Promise<StaffSalesRowDto[]> {
    const byStaff = await salesFiguresBy(
      this.prisma,
      { scope: businessId, currency, window: range },
      { by: 'staff' },
    );
    const ids = [...byStaff.keys()].filter((k) => k !== '');
    const users = ids.length
      ? await this.prisma.user.findMany({
          where: {
            id: { in: ids },
            businessUsers: { some: { businessId } },
          },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(users.map((u) => [u.id, u.name]));
    return [...byStaff.entries()]
      .map(([id, f]) => ({
        staffId: id || null,
        name: id ? names.get(id)?.trim() || 'Removed staff' : 'No staff',
        bills: f.bills,
        grossSales: f.grossSales,
        netSales: f.netSales,
        averageBill: f.averageBill,
      }))
      .sort((a, b) => b.netSales - a.netSales || a.name.localeCompare(b.name));
  }

  /** The range report: summary, daily, top items and staff in one call. */
  async getDateRangeReport(
    businessId: string,
    query: AnalyticsRangeQuery,
    now: Date = new Date(),
  ): Promise<SalesReportResponseDto> {
    const { ctx, range } = await this.range(businessId, query, now);
    const base = { scope: businessId, currency: ctx.currency, window: range };
    const [f, daily, items, staff] = await Promise.all([
      salesFigures(this.prisma, base),
      salesByDay(this.prisma, {
        ...base,
        timeZone: ctx.timeZone,
        from: range.from,
        to: range.to,
      }),
      itemSales(this.prisma, {
        businessId,
        currency: ctx.currency,
        window: range,
        limit: 10,
      }),
      this.staffRows(businessId, ctx.currency, range),
    ]);
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      summary: salesDto(f),
      excluded: f.excluded,
      daily,
      topItems: items.items.map((i) => ({
        key: i.key,
        name: i.name,
        image: i.image,
        quantity: i.quantity,
        value: i.value,
      })),
      staff,
    };
  }
}

function shiftKey(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}
