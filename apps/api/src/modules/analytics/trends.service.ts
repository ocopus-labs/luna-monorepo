import { ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ORDER_SOURCE_LABELS,
  USER_ROLES,
  canSeeStockCost,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { PaymentService } from 'src/modules/payment/payment.service';
import { ExpenseService } from 'src/modules/expense/expense.service';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import type { FinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  categorySales,
  changeOf,
  compareWindows,
  customerCounts,
  excludedRows,
  defaultGrain,
  itemSales,
  minus,
  money,
  orderCounts,
  percentOf,
  placedOrdersHeatmap,
  salesFigures,
  salesFiguresBy,
  salesTrend,
  stockCosts,
  voidedLines,
  weekdayOccurrences,
  type AnalyticsRangeQuery,
  type CompareMode,
  type SalesFigures,
  type TrendBucket,
  type TrendGrain,
} from 'src/lib/reporting';
import {
  AnalyticsService,
  comparisonDto,
  rangeDto,
  salesDto,
} from './analytics.service';
import { AnalyticsCacheService } from './analytics-cache.service';
import type {
  AnalyticsBreakdownResponseDto,
  AnalyticsHeatmapResponseDto,
  AnalyticsSalesResponseDto,
  AnalyticsTrendResponseDto,
  BreakdownDimension,
  BreakdownRowDto,
  SalesCostsDto,
  TrendValuesDto,
} from './dto/trends.dto';

/**
 * The analytics page (§4): SA, FO, OWN, MGR. Enforced here as well as on the
 * controller, so a caller that skips the controller (the MCP tools) can't
 * reach it as STAFF or ACCOUNTANT.
 */
export const ANALYTICS_PAGE_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

export function canSeeAnalyticsPage(role: string | null | undefined): boolean {
  return !!role && ANALYTICS_PAGE_ROLES.includes(role);
}

function assertAnalyticsRole(role: string): void {
  if (!canSeeAnalyticsPage(role)) {
    throw new ForbiddenException({
      code: 'ROLE_REQUIRED',
      message: 'Analytics is for managers and owners.',
    });
  }
}

/** Expenses and profit (§4: OWN, FO, MGR and SA; never ACCOUNTANT or STAFF). */
const PROFIT_ROLES: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

/** The payment-method buckets of the payments summary, in display order. */
export const METHOD_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['card', 'Card'],
  ['net_banking', 'Net banking'],
  ['wallet', 'Wallet'],
  ['razorpay', 'Razorpay'],
  ['stripe', 'Stripe'],
  // AG-02: Swiggy/Zomato orders, settled by the app's payout.
  ['aggregator', 'Paid to app'],
  ['other', 'Other'],
];

/** "Heatmap: ≥ 14 days of orders" (analytics-brief §2.4). */
export const HEATMAP_MIN_HISTORY_DAYS = 14;

export interface CompareQuery extends AnalyticsRangeQuery {
  compare?: CompareMode;
}

export interface TrendQuery extends CompareQuery {
  grain?: TrendGrain;
}

export interface BreakdownQuery extends AnalyticsRangeQuery {
  by: BreakdownDimension;
  limit?: string;
  sort?: 'quantity' | 'value';
}

const values = (b: TrendBucket): TrendValuesDto => ({
  from: b.from,
  to: b.to,
  netSales: b.netSales,
  grossSales: b.grossSales,
  refunds: b.refunds,
  bills: b.bills,
});

const D = (v: number) => new Prisma.Decimal(v);

/** Run `fn` only when `cond`; typed so a skipped query is a plain `null`. */
function when<T>(cond: boolean, fn: () => Promise<T>): Promise<T | null> {
  return cond ? fn() : Promise.resolve(null);
}

/** Σ in decimal, to the paisa (server-side "Other" rows only). */
const sumMoney = (xs: readonly number[]) =>
  money(xs.reduce((acc, x) => acc.plus(x), D(0)));

const sumQty = (xs: readonly number[]) =>
  xs.reduce((acc, x) => acc.plus(x), D(0)).toNumber();

/**
 * Analytics phase B (analytics-brief §6.2 an09–an12, §7.2; BE-ANA-03, -11,
 * -14, -15, -19): the sales strip with deltas and the cost blocks, the trend
 * with its comparison period, ranked breakdowns and the weekday × hour
 * heatmap. Figures come only from `src/lib/reporting` (the one definition
 * of sales, equal to the overview and the GST return); payment mix is
 * Finance's summary. Ranges are business-timezone keys through
 * `parseFinanceRange`; buckets are on the business clock. Every response is
 * cached for 60 s behind the business's analytics version (bumped by every
 * order and money event) and carries the `asOf` it was computed at.
 * MANAGER and above only (controller).
 */
@Injectable()
export class AnalyticsTrendsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly payments: PaymentService,
    private readonly expenses: ExpenseService,
    private readonly cache: AnalyticsCacheService,
  ) {}

  // ── analytics/sales ────────────────────────────────────────────────────

  getSales(
    restaurantId: string,
    query: CompareQuery,
    role: string,
  ): Promise<AnalyticsSalesResponseDto> {
    assertAnalyticsRole(role);
    return this.cache.remember(
      restaurantId,
      'sales',
      role,
      { ...query },
      (now) => this.computeSales(restaurantId, query, role, now),
    );
  }

  async computeSales(
    restaurantId: string,
    query: CompareQuery,
    role: string,
    now: Date = new Date(),
  ): Promise<AnalyticsSalesResponseDto> {
    const { ctx, range } = await this.analytics.range(restaurantId, query, now);
    const cmp = compareWindows(range, query.compare, now);
    const open = cmp.cutoff !== null;
    const base = { scope: restaurantId, currency: ctx.currency };
    const scoped = { restaurantId, currency: ctx.currency };
    const expensesOn =
      ctx.enabledFeatures.includes('expenses') && PROFIT_ROLES.includes(role);
    const inventoryOn =
      ctx.enabledFeatures.includes('inventory') && canSeeStockCost(role);

    const [
      current,
      currentCut,
      previous,
      counts,
      countsCut,
      prevCounts,
      voids,
      customers,
      expenseTotal,
      stock,
    ] = await Promise.all([
      salesFigures(this.prisma, { ...base, window: range }),
      when(open, () =>
        salesFigures(this.prisma, { ...base, window: cmp.current }),
      ),
      salesFigures(this.prisma, { ...base, window: cmp.previous }),
      orderCounts(this.prisma, restaurantId, range),
      when(open, () => orderCounts(this.prisma, restaurantId, cmp.current)),
      orderCounts(this.prisma, restaurantId, cmp.previous),
      voidedLines(this.prisma, { ...scoped, window: range }),
      customerCounts(this.prisma, { ...scoped, window: range }),
      when(expensesOn, () => this.expenseTotal(restaurantId, range)),
      when(inventoryOn, () =>
        stockCosts(this.prisma, { restaurantId, window: range }),
      ),
    ]);
    const cut = currentCut ?? current;
    const cc = countsCut ?? counts;

    const created = counts.orders + counts.cancelled;
    const rateNow = percentOf(counts.cancelled, created);
    const cutCreated = cc.orders + cc.cancelled;
    const prevCreated = prevCounts.orders + prevCounts.cancelled;
    const rateCut = percentOf(cc.cancelled, cutCreated);
    const ratePrev = percentOf(prevCounts.cancelled, prevCreated);

    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      comparison: comparisonDto(cmp),
      summary: salesDto(current),
      figures: {
        netSales: {
          value: current.netSales,
          compare: changeOf(cut.netSales, previous.netSales),
        },
        grossSales: {
          value: current.grossSales,
          compare: changeOf(cut.grossSales, previous.grossSales),
        },
        refunds: {
          value: current.refunds,
          compare: changeOf(cut.refunds, previous.refunds),
        },
        bills: {
          value: current.bills,
          compare: changeOf(cut.bills, previous.bills),
        },
        averageBill: {
          value: current.averageBill,
          compare:
            cut.averageBill !== null && previous.averageBill !== null
              ? changeOf(cut.averageBill, previous.averageBill)
              : null,
        },
        cancellationRate: {
          value: rateNow,
          cancelled: counts.cancelled,
          created,
          compare:
            rateCut !== null && ratePrev !== null
              ? {
                  previous: ratePrev,
                  change: D(rateCut)
                    .minus(ratePrev)
                    .toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP)
                    .toNumber(),
                  changePct: null,
                }
              : null,
        },
      },
      orders: counts,
      voids,
      customers,
      costs: this.costs(current, expenseTotal, stock, expensesOn, inventoryOn),
      features: { expenses: expensesOn, inventory: inventoryOn },
      excluded: current.excluded,
    };
  }

  /**
   * M21–M25 (D7): profit is server-computed from taxable net sales, minus
   * approved + paid expenses, minus the cost of sales when it is costed;
   * food cost is cost of sales ÷ taxable net sales. A feature that is off
   * leaves its figures null, never zero.
   */
  private costs(
    f: SalesFigures,
    expenses: number | null,
    stock: Awaited<ReturnType<typeof stockCosts>> | null,
    expensesOn: boolean,
    inventoryOn: boolean,
  ): SalesCostsDto | null {
    if (!expensesOn && !inventoryOn) return null;
    const cogs = stock?.costOfSales ?? null;
    // Partly costed: the cost of sales is shown (said partial) but never
    // taken off profit or turned into a food-cost percentage.
    const partial = cogs !== null && (stock?.uncostedSaleMovements ?? 0) > 0;
    const usable = partial ? null : cogs;
    const profit =
      expenses === null
        ? null
        : usable === null
          ? minus(f.taxableValue, expenses)
          : minus(f.taxableValue, expenses, usable);
    return {
      expenses,
      profit,
      profitIncludesStockCost: profit !== null && usable !== null,
      costOfSales: cogs,
      costOfSalesPartial: partial,
      foodCostPct: usable === null ? null : percentOf(usable, f.taxableValue),
      wastage: inventoryOn ? (stock?.wastage ?? 0) : null,
    };
  }

  /** M21: Finance's expense summary, approved + paid (Q31). */
  private async expenseTotal(
    restaurantId: string,
    range: FinanceRange,
  ): Promise<number> {
    const s = await this.expenses.getSummary(
      restaurantId,
      range.from,
      range.to,
    );
    return money(D(s.approvedAmount).plus(s.paidAmount));
  }

  // ── analytics/trend ────────────────────────────────────────────────────

  getTrend(
    restaurantId: string,
    query: TrendQuery,
    role: string,
  ): Promise<AnalyticsTrendResponseDto> {
    assertAnalyticsRole(role);
    return this.cache.remember(
      restaurantId,
      'trend',
      role,
      { ...query },
      (now) => this.computeTrend(restaurantId, query, now),
    );
  }

  async computeTrend(
    restaurantId: string,
    query: TrendQuery,
    now: Date = new Date(),
  ): Promise<AnalyticsTrendResponseDto> {
    const { ctx, range } = await this.analytics.range(restaurantId, query, now);
    const cmp = compareWindows(range, query.compare, now);
    const grain = query.grain ?? defaultGrain(range);
    const base = { scope: restaurantId, currency: ctx.currency };
    const prevRange = {
      from: cmp.previous.from,
      to: cmp.previous.to,
      timeZone: range.timeZone,
    };
    const open = cmp.cutoff !== null;
    const [points, ghost, total, cut, previousTotal] = await Promise.all([
      salesTrend(this.prisma, { ...base, range, window: range, grain }),
      // The whole comparison period: the ghost shows its full shape.
      salesTrend(this.prisma, {
        ...base,
        range: prevRange,
        window: cmp.ghost,
        grain,
      }),
      salesFigures(this.prisma, { ...base, window: range }),
      when(open, () =>
        salesFigures(this.prisma, { ...base, window: cmp.current }),
      ),
      salesFigures(this.prisma, { ...base, window: cmp.previous }),
    ]);
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      comparison: comparisonDto(cmp),
      grain,
      points: points.map((p, i) => ({
        ...values(p),
        previous: values(
          ghost[i] ?? {
            from: p.from,
            to: p.to,
            netSales: 0,
            grossSales: 0,
            refunds: 0,
            bills: 0,
          },
        ),
      })),
      total: salesDto(total),
      previousTotal: salesDto(previousTotal),
      netSalesChange: changeOf((cut ?? total).netSales, previousTotal.netSales),
      open,
      excluded: total.excluded,
    };
  }

  // ── analytics/breakdown ────────────────────────────────────────────────

  getBreakdown(
    restaurantId: string,
    query: BreakdownQuery,
    role: string,
  ): Promise<AnalyticsBreakdownResponseDto> {
    assertAnalyticsRole(role);
    return this.cache.remember(
      restaurantId,
      'breakdown',
      role,
      { ...query },
      (now) => this.computeBreakdown(restaurantId, query, now),
    );
  }

  async computeBreakdown(
    restaurantId: string,
    query: BreakdownQuery,
    now: Date = new Date(),
  ): Promise<AnalyticsBreakdownResponseDto> {
    const { ctx, range } = await this.analytics.range(restaurantId, query, now);
    const limit = Math.max(1, Math.min(Number(query.limit ?? 10) || 10, 50));
    const head = {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      by: query.by,
    };
    const scoped = { restaurantId, currency: ctx.currency, window: range };
    switch (query.by) {
      case 'item': {
        const sort = query.sort ?? 'quantity';
        const [r, excluded] = await Promise.all([
          itemSales(this.prisma, { ...scoped, limit, orderBy: sort }),
          excludedRows(this.prisma, {
            scope: restaurantId,
            currency: ctx.currency,
            window: range,
          }),
        ]);
        const rows = r.items.map((i) => ({
          key: i.key,
          label: i.name,
          image: i.image,
          value: i.value,
          quantity: i.quantity,
        }));
        return {
          ...head,
          metric: 'item_sales',
          ...this.ranked(rows, r.totalValue, r.totalQuantity, r.count, sort),
          excluded,
        };
      }
      case 'category': {
        const sort = query.sort ?? 'value';
        const [r, excluded] = await Promise.all([
          categorySales(this.prisma, { ...scoped, limit, orderBy: sort }),
          excludedRows(this.prisma, {
            scope: restaurantId,
            currency: ctx.currency,
            window: range,
          }),
        ]);
        const rows = r.categories.map((c, i) => ({
          key: c.categoryId ?? `none-${i}`,
          label: c.name,
          value: c.value,
          quantity: c.quantity,
        }));
        return {
          ...head,
          metric: 'item_sales',
          ...this.ranked(rows, r.totalValue, r.totalQuantity, r.count, sort),
          excluded,
        };
      }
      case 'source':
      case 'staff': {
        const q = {
          scope: restaurantId,
          currency: ctx.currency,
          window: range,
        };
        const [total, by] = await Promise.all([
          salesFigures(this.prisma, q),
          salesFiguresBy(this.prisma, q, { by: query.by }),
        ]);
        const names =
          query.by === 'staff'
            ? await this.staffNames(restaurantId, [...by.keys()])
            : null;
        const all = [...by.entries()]
          .map(([key, f]) => ({
            key: key || 'none',
            label:
              query.by === 'source'
                ? (ORDER_SOURCE_LABELS[key] ?? key)
                : key
                  ? names?.get(key) || 'Removed staff'
                  : 'No staff',
            value: f.netSales,
            share: percentOf(f.netSales, total.netSales),
            quantity: null,
            count: f.bills,
            grossSales: f.grossSales,
            refunds: f.refunds,
            averageBill: query.by === 'staff' ? f.averageBill : null,
          }))
          .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
        const rows = all.slice(0, limit);
        const rest = all.slice(limit);
        return {
          ...head,
          metric: 'net_sales',
          rows,
          total: {
            value: total.netSales,
            quantity: null,
            count: total.bills,
            grossSales: total.grossSales,
          },
          other: rest.length
            ? {
                rows: rest.length,
                value: minus(
                  total.netSales,
                  sumMoney(rows.map((r) => r.value)),
                ),
                quantity: null,
              }
            : null,
          excluded: total.excluded,
        };
      }
      case 'method': {
        const { summary } = await this.payments.getPaymentSummary(
          restaurantId,
          {
            from: range.from,
            to: range.to,
          },
        );
        const by = summary.byMethod as unknown as Record<
          string,
          | { count: number; gross: number; refunds: number; net: number }
          | undefined
        >;
        const rows: BreakdownRowDto[] = METHOD_LABELS.map(([key, label]) => {
          const m = by[key];
          return {
            key,
            label,
            value: m?.net ?? 0,
            share: percentOf(m?.net ?? 0, summary.netAmount),
            quantity: null,
            count: m?.count ?? 0,
            grossSales: m?.gross ?? 0,
            refunds: m?.refunds ?? 0,
            averageBill: null,
          };
        }).sort(
          (a, b) =>
            b.value - a.value ||
            (a.key === 'other' ? 1 : b.key === 'other' ? -1 : 0),
        );
        return {
          ...head,
          metric: 'money_taken',
          rows,
          total: {
            value: summary.netAmount,
            quantity: null,
            count: summary.settledCount,
            grossSales: summary.grossAmount,
          },
          other: null,
          excluded: null,
        };
      }
    }
  }

  /** Item/category rows with shares, and "Other" as total − listed (server). */
  private ranked(
    rows: Array<{
      key: string;
      label: string;
      /** A menu item's photo; only item rows carry one. */
      image?: string | null;
      value: number;
      quantity: number;
    }>,
    totalValue: number,
    totalQuantity: number,
    count: number,
    sort: 'quantity' | 'value',
  ): Pick<AnalyticsBreakdownResponseDto, 'rows' | 'total' | 'other'> {
    const listedValue = sumMoney(rows.map((r) => r.value));
    const listedQty = sumQty(rows.map((r) => r.quantity));
    return {
      rows: rows.map((r) => ({
        ...r,
        share:
          sort === 'quantity'
            ? percentOf(r.quantity, totalQuantity)
            : percentOf(r.value, totalValue),
        count: null,
        grossSales: null,
        refunds: null,
        averageBill: null,
      })),
      total: {
        value: totalValue,
        quantity: totalQuantity,
        count: null,
        grossSales: null,
      },
      other:
        count > rows.length
          ? {
              rows: count - rows.length,
              value: minus(totalValue, listedValue),
              quantity: D(totalQuantity).minus(listedQty).toNumber(),
            }
          : null,
    };
  }

  /** Current names of order takers who are (or were) members here. */
  private async staffNames(
    restaurantId: string,
    ids: string[],
  ): Promise<Map<string, string>> {
    const real = ids.filter((k) => k !== '');
    if (real.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: real }, businessUsers: { some: { restaurantId } } },
      select: { id: true, name: true },
    });
    return new Map(
      users.filter((u) => u.name?.trim()).map((u) => [u.id, u.name.trim()]),
    );
  }

  // ── analytics/heatmap ──────────────────────────────────────────────────

  getHeatmap(
    restaurantId: string,
    query: AnalyticsRangeQuery,
    role: string,
  ): Promise<AnalyticsHeatmapResponseDto> {
    assertAnalyticsRole(role);
    return this.cache.remember(
      restaurantId,
      'heatmap',
      role,
      { ...query },
      (now) => this.computeHeatmap(restaurantId, query, now),
    );
  }

  async computeHeatmap(
    restaurantId: string,
    query: AnalyticsRangeQuery,
    now: Date = new Date(),
  ): Promise<AnalyticsHeatmapResponseDto> {
    const { ctx, range } = await this.analytics.range(restaurantId, query, now);
    const [map, first] = await Promise.all([
      placedOrdersHeatmap(this.prisma, {
        restaurantId,
        currency: ctx.currency,
        timeZone: ctx.timeZone,
        window: range,
      }),
      this.prisma.order.findFirst({
        where: { restaurantId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
    ]);
    const firstOrderOn = first
      ? formatDateOnlyInTz(first.createdAt, ctx.timeZone)
      : null;
    const history =
      firstOrderOn && firstOrderOn <= range.to
        ? Math.round(
            (Date.parse(`${range.to}T00:00:00Z`) -
              Date.parse(`${firstOrderOn}T00:00:00Z`)) /
              86_400_000,
          ) + 1
        : 0;
    return {
      asOf: now.toISOString(),
      currency: ctx.currency,
      range: rangeDto(range),
      cells: map.cells,
      weekdayDays: weekdayOccurrences(range.from, range.to),
      daysWithOrders: map.daysWithOrders,
      totalOrders: map.totalOrders,
      totalValue: map.totalValue,
      firstOrderOn,
      enoughHistory: history >= HEATMAP_MIN_HISTORY_DAYS,
    };
  }
}
