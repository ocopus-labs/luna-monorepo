import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import {
  AnalyticsAverageFigureDto,
  AnalyticsChangeDto,
  AnalyticsComparisonDto,
  AnalyticsCountFigureDto,
  AnalyticsExcludedDto,
  AnalyticsMoneyFigureDto,
  AnalyticsRangeDto,
  AnalyticsRangeQueryDto,
  SalesFiguresDto,
} from './home.dto';

/**
 * The analytics page (analytics-brief §6.2 an09–an12, §7.2, BE-ANA-14,
 * -18): `analytics/sales`, `trend`, `breakdown` and `heatmap`, all MANAGER
 * and above. Every money value is a server aggregate in the business
 * currency on the one definition of sales (`src/lib/reporting`); the web
 * never sums, subtracts or averages them. Range responses are cached for
 * 60 s behind a per-business version that every order and money event
 * bumps; `asOf` is when the figures were computed (BE-ANA-11).
 */

export const COMPARE_QUERY_MODES = ['prev', 'week'] as const;
export const TREND_GRAINS = ['day', 'week'] as const;
export const BREAKDOWN_DIMENSIONS = [
  'item',
  'category',
  'source',
  'staff',
  'method',
] as const;
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

export class AnalyticsCompareQueryDto extends AnalyticsRangeQueryDto {
  /**
   * `prev`: the range of the same length just before; `week`: the same days
   * a week earlier (ranges of up to 7 days). Default: today vs the same
   * weekday last week, any other range vs the previous period.
   */
  @IsOptional()
  @IsIn(COMPARE_QUERY_MODES, { message: 'compare must be prev or week' })
  compare?: (typeof COMPARE_QUERY_MODES)[number];
}

export class AnalyticsTrendQueryDto extends AnalyticsCompareQueryDto {
  /** Default: `day` up to 92 days, `week` beyond. */
  @IsOptional()
  @IsIn(TREND_GRAINS, { message: 'grain must be day or week' })
  grain?: (typeof TREND_GRAINS)[number];
}

export class AnalyticsBreakdownQueryDto extends AnalyticsRangeQueryDto {
  @IsIn(BREAKDOWN_DIMENSIONS, {
    message: 'by must be item, category, source, staff or method',
  })
  by: BreakdownDimension;

  /** Rows to list before "Other" (1–50, default 10). Ignored for `method`. */
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,2}$/, { message: 'limit must be a whole number up to 50' })
  limit?: string;

  /** Items and categories: rank by `quantity` (items' default) or `value`. */
  @IsOptional()
  @IsIn(['quantity', 'value'], { message: 'sort must be quantity or value' })
  sort?: 'quantity' | 'value';
}

// ── analytics/sales (an09, an11 voids, an12 costs) ───────────────────────

export class SalesCancellationDto {
  /** Cancelled ÷ every order created in the range, %, one decimal; null with none. */
  value: number | null;
  cancelled: number;
  /** Every order created in the range, cancelled included. */
  created: number;
  /** In percentage points; null when either side has no orders. */
  compare: AnalyticsChangeDto | null;
}

export class SalesStripDto {
  netSales: AnalyticsMoneyFigureDto;
  grossSales: AnalyticsMoneyFigureDto;
  refunds: AnalyticsMoneyFigureDto;
  bills: AnalyticsCountFigureDto;
  averageBill: AnalyticsAverageFigureDto;
  cancellationRate: SalesCancellationDto;
}

export class SalesOrderCountsDto {
  /** M10: created in the range, not cancelled, not deleted. */
  orders: number;
  open: number;
  completed: number;
  /** M11. */
  cancelled: number;
}

export class SalesVoidsDto {
  /** M12: cancelled lines on live orders created in the range. */
  lines: number;
  quantity: number;
  /** Their gross line value, business currency. */
  value: number;
}

export class SalesCustomersDto {
  /** M26, counts only: distinct customers with a bill (merged as their survivor). */
  customers: number;
  newCustomers: number;
  returningCustomers: number;
  walkInBills: number;
}

export class SalesCostsDto {
  /** M21: approved + paid expenses dated in the range; null when `expenses` is off. */
  expenses: number | null;
  /**
   * M22: taxable net sales − expenses − cost of sales (when costed); null
   * when `expenses` is off (never "profit = sales").
   */
  profit: number | null;
  /** True when the profit has the cost of sales taken off (D7). */
  profitIncludesStockCost: boolean;
  /** M23; null when `inventory` is off or nothing sold was costed. */
  costOfSales: number | null;
  /**
   * Some items sold in the range have no cost, so the cost of sales is
   * understated: profit is then "before stock cost" and food cost is null.
   */
  costOfSalesPartial: boolean;
  /** M24: cost of sales ÷ taxable net sales, %, one decimal. */
  foodCostPct: number | null;
  /** M25; null when `inventory` is off. */
  wastage: number | null;
}

export class SalesFeaturesDto {
  expenses: boolean;
  inventory: boolean;
}

export class AnalyticsSalesResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  comparison: AnalyticsComparisonDto;
  /** M1–M9 for the whole range (equals the overview and GST). */
  summary: SalesFiguresDto;
  /** The an09 strip, each with its server delta. */
  figures: SalesStripDto;
  orders: SalesOrderCountsDto;
  voids: SalesVoidsDto;
  customers: SalesCustomersDto;
  /** Null when neither `expenses` nor `inventory` is on. */
  costs: SalesCostsDto | null;
  features: SalesFeaturesDto;
  excluded: AnalyticsExcludedDto;
}

// ── analytics/trend (an10) ──────────────────────────────────────────────

export class TrendValuesDto {
  /** `YYYY-MM-DD`, inclusive. */
  from: string;
  to: string;
  netSales: number;
  grossSales: number;
  refunds: number;
  bills: number;
}

export class TrendPointDto extends TrendValuesDto {
  /** The comparison period's bucket at the same position (the ghost). */
  previous: TrendValuesDto;
}

export class AnalyticsTrendResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  comparison: AnalyticsComparisonDto;
  grain: 'day' | 'week';
  points: TrendPointDto[];
  /** M1–M9 over the range (equals Σ points and the overview). */
  total: SalesFiguresDto;
  /**
   * The comparison window's figures, cut at the same time when open (what
   * `netSalesChange` compares). The ghost points cover the whole previous
   * period, so on an open range they can add up to more than this.
   */
  previousTotal: SalesFiguresDto;
  netSalesChange: AnalyticsChangeDto;
  /** The range ends today: the last point is still accumulating. */
  open: boolean;
  excluded: AnalyticsExcludedDto;
}

// ── analytics/breakdown (an10 sources + payment mix, an11, an12 staff) ──

export class BreakdownRowDto {
  /** Stable id: menu item, category, source, staff member or method. */
  key: string;
  label: string;
  /** Items: the item's current menu photo, or null. Absent on other rows. */
  image?: string | null;
  /**
   * The ranked figure: net sales (source, staff), item sales (item,
   * category: before discounts and refunds, excl. tax), money taken (method).
   */
  value: number;
  /** Share of `total.value`, %, one decimal; null when the total isn't positive. */
  share: number | null;
  /** Items and categories. */
  quantity: number | null;
  /** Bills (source, staff), payments (method). */
  count: number | null;
  /** Source, staff, method. */
  grossSales: number | null;
  refunds: number | null;
  /** Staff: gross ÷ bills. */
  averageBill: number | null;
}

export class BreakdownTotalDto {
  value: number;
  quantity: number | null;
  count: number | null;
  /** Source, staff: gross sales; method: payments taken before refunds. */
  grossSales: number | null;
}

export class BreakdownOtherDto {
  /** How many rows are folded into "Other". */
  rows: number;
  /** `total − Σ listed`, computed on the server. */
  value: number;
  quantity: number | null;
}

export class AnalyticsBreakdownResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  by: BreakdownDimension;
  metric: 'net_sales' | 'item_sales' | 'money_taken';
  rows: BreakdownRowDto[];
  total: BreakdownTotalDto;
  other: BreakdownOtherDto | null;
  excluded: AnalyticsExcludedDto | null;
}

// ── analytics/heatmap (an11) ────────────────────────────────────────────

export class HeatCellDto {
  /** ISO weekday on the business clock: 1 = Monday … 7 = Sunday. */
  weekday: number;
  /** 0–23 on the business clock. */
  hour: number;
  orders: number;
  /** Gross value of those orders, business currency. */
  value: number;
}

export class AnalyticsHeatmapResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  /** 168 cells, Monday 00:00 first, by time ordered (D6). */
  cells: HeatCellDto[];
  /** How many Mondays … Sundays the range holds (index 0 = Monday). */
  weekdayDays: number[];
  daysWithOrders: number;
  /** Σ cells (M10). */
  totalOrders: number;
  totalValue: number;
  /** The business's first order, `YYYY-MM-DD`; null with none. */
  firstOrderOn: string | null;
  /** At least 14 days between the first order and the range end. */
  enoughHistory: boolean;
}
