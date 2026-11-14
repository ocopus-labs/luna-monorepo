import { IsOptional, IsString, Matches } from 'class-validator';

/**
 * Request and response shapes for the business home (`GET …/home`) and the
 * money overview (`GET …/analytics/overview`) (analytics-brief §6.1, §7.2,
 * BE-ANA-07, -14, -18). Every money value is a server aggregate in the
 * business currency, rounded to the paisa once; the web never sums them.
 * `home` carries no money at all (BE-ANA-02): STAFF read it.
 */

/**
 * An analytics range: two inclusive `YYYY-MM-DD` keys in the business
 * timezone (`parseFinanceRange`: ≤ 366 days, `from ≤ to`, both or neither).
 * Neither means today. `startDate`/`endDate` and `period` are the old
 * spellings, accepted for one release (BE-ANA-09).
 */
export class AnalyticsRangeQueryDto {
  @IsOptional()
  @IsString()
  // Inline, so the swagger plugin carries the pattern into the contract.
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to?: string;

  /** Deprecated: use `from`. */
  @IsOptional()
  @IsString()
  startDate?: string;

  /** Deprecated: use `to`. */
  @IsOptional()
  @IsString()
  endDate?: string;

  /** Deprecated: `today | yesterday | week | month | quarter | year`. */
  @IsOptional()
  @IsString()
  period?: string;
}

export class AnalyticsTopItemsQueryDto extends AnalyticsRangeQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,3}$/, { message: 'limit must be a whole number' })
  limit?: string;
}

export class AnalyticsRangeDto {
  /** `YYYY-MM-DD`, inclusive. */
  from: string;
  /** `YYYY-MM-DD`, inclusive. */
  to: string;
  timeZone: string;
}

export class AnalyticsComparisonDto {
  /**
   * `same_weekday`: a day vs the same weekday a week earlier (today: up to
   * `cutoff`, D4); `previous_week`: 2–7 days vs the same days a week earlier;
   * `previous_period`: the range of the same length just before.
   */
  mode: 'same_weekday' | 'previous_week' | 'previous_period';
  from: string;
  to: string;
  /** `HH:mm` the comparison stops at, business clock; null for ranges. */
  cutoff: string | null;
}

export class AnalyticsExcludedDto {
  /** Invoices and credit notes in the range in another currency. */
  count: number;
  currencies: string[];
}

export class AnalyticsChangeDto {
  previous: number;
  change: number;
  /** One decimal; null when the base is 0 ("new"). */
  changePct: number | null;
}

export class AnalyticsMoneyFigureDto {
  value: number;
  compare: AnalyticsChangeDto;
}

export class AnalyticsCountFigureDto {
  value: number;
  compare: AnalyticsChangeDto;
}

export class AnalyticsAverageFigureDto {
  /** Null with no bills. */
  value: number | null;
  compare: AnalyticsChangeDto | null;
}

// ── home (every member, no money) ─────────────────────────────────────────

export class HomeOrderCountsDto {
  /** M10: created in the range, not cancelled, not deleted. */
  orders: number;
  open: number;
  completed: number;
  cancelled: number;
}

export class HomeHourDto {
  hour: number;
  orders: number;
  /** The comparison window's orders in the same hour. */
  previousOrders: number;
}

export class HomeHoursDto {
  comparison: AnalyticsComparisonDto;
  /** All 24 hours, business clock, by time ordered (D6). */
  buckets: HomeHourDto[];
  /** The current hour on the business clock when the range is today, else null. */
  currentHour: number | null;
  /** Trading hours seen in the last 28 days (first, last), for the axis; null with no orders. */
  tradingHours: HomeTradingHoursDto | null;
}

export class HomeTradingHoursDto {
  first: number;
  last: number;
}

export class HomeTopItemDto {
  key: string;
  name: string;
  /** The item's current menu photo, or null. */
  image: string | null;
  quantity: number;
}

export class HomeRecentOrderDto {
  id: string;
  orderNumber: string;
  /** The day's call number, when stamped. */
  dailyNumber: number | null;
  orderType: string;
  orderSource: string;
  status: string;
  paymentStatus: string;
  tableNumber: string | null;
  createdAt: string;
}

export class HomeKitchenDto {
  /** Kitchen tickets: open orders with a line still pending or preparing. */
  tickets: number;
  oldestAt: string | null;
  oldestMinutes: number | null;
  /** Minutes after which a ticket is late (KDS setting, default 20). */
  slaMinutes: number;
}

export class HomeTablesDto {
  occupied: number;
  total: number;
  occupiedSeats: number;
  totalSeats: number;
}

export class HomeDrawerDto {
  status: 'open' | 'closed';
  openedAt: string | null;
  openedBy: string | null;
  closedAt: string | null;
}

export class HomeApprovalsDto {
  pending: number;
}

export class HomeLowStockItemDto {
  id: string;
  name: string;
  /** In the item's display unit, as the inventory list shows it. */
  quantity: number;
  unit: string;
}

export class HomeLowStockDto {
  /** `low` + `out`: what to reorder. */
  count: number;
  /** QA-F3: the Stock page's Low tab (tracked, 0 < stock ≤ par). */
  low: number;
  /** QA-F3: the Stock page's Out tab (stock exactly 0). */
  out: number;
  /** The first five, lowest first. Names and quantities only; no cost. */
  items: HomeLowStockItemDto[];
}

export class HomeBookingDto {
  /** `HH:mm`, business clock. */
  time: string;
  partySize: number;
  tableNumber: string | null;
}

export class HomeReservationsDto {
  next: HomeBookingDto | null;
  /** Holding bookings still to come today. */
  remainingToday: number;
}

export class HomeOnDutyDto {
  count: number;
}

/**
 * QA-F3 DSH-6: stock transfers waiting on this outlet as the source (a
 * warehouse / DC answering store requests): `requested` to approve,
 * `approved` to dispatch. Counts only.
 */
export class HomeTransfersDto {
  requested: number;
  approved: number;
}

/**
 * The live "Now" lines (M27–M30). A line is null when its feature is off or
 * the caller's role doesn't see it (approvals, on duty), never zero-filled.
 */
export class HomeLiveDto {
  openOrders: number;
  kitchen: HomeKitchenDto | null;
  tables: HomeTablesDto | null;
  /** Null for a business that has never opened a drawer. */
  drawer: HomeDrawerDto | null;
  approvals: HomeApprovalsDto | null;
  lowStock: HomeLowStockDto | null;
  reservations: HomeReservationsDto | null;
  onDuty: HomeOnDutyDto | null;
  /** QA-F3: MANAGER+ with `stock-transfers` on; null otherwise. */
  transfers: HomeTransfersDto | null;
}

export class HomeLineErrorDto {
  line: string;
  code: string;
}

export class HomeFeaturesDto {
  kds: boolean;
  tables: boolean;
  reservations: boolean;
  inventory: boolean;
  expenses: boolean;
  team: boolean;
  qrOrdering: boolean;
}

export class HomeResponseDto {
  asOf: string;
  range: AnalyticsRangeDto;
  isToday: boolean;
  /** The business's first order ever; null until it has one (an04). */
  firstOrderAt: string | null;
  orders: HomeOrderCountsDto;
  hours: HomeHoursDto;
  topItems: HomeTopItemDto[];
  /** Quantity over every item sold in the range (the top items' basis). */
  topItemsTotalQuantity: number;
  recentOrders: HomeRecentOrderDto[];
  live: HomeLiveDto;
  features: HomeFeaturesDto;
  /** Lines that failed to load (each line is null then). */
  errors: HomeLineErrorDto[];
}

// ── overview (revenue roles) ──────────────────────────────────────────────

export class OverviewPendingDto {
  selfReportAmount: number;
  selfReportCount: number;
  refundAmount: number;
}

export class OverviewMoneyTakenDto {
  /** M13: the payments summary `netAmount` for the range (cash basis). */
  value: number;
  pending: OverviewPendingDto;
}

/**
 * UI-4h: money kept by one method against all money kept (payments taken in
 * the window, each net of its money refunds; CQ-5), as whole percent with
 * one decimal. `share` is the range's; `cutShare` and
 * `previousShare` compare like for like ("by this time last Tue"). Null
 * with no money received (no basis).
 */
export class OverviewPaidByDto {
  /** `upi` for an INR business, else `card`. */
  method: string;
  amount: number;
  total: number;
  share: number | null;
  cutShare: number | null;
  previousShare: number | null;
}

/** UI-4h: money kept in the range per method (payments net of their refunds, CQ-5), largest first, zeros left out. */
export class OverviewMethodDto {
  method: string;
  amount: number;
}

export class OverviewFiguresDto {
  netSales: AnalyticsMoneyFigureDto;
  grossSales: AnalyticsMoneyFigureDto;
  refunds: AnalyticsMoneyFigureDto;
  taxableValue: number;
  tax: number;
  discounts: number;
  serviceCharge: number;
  bills: AnalyticsCountFigureDto;
  averageBill: AnalyticsAverageFigureDto;
  moneyTaken: OverviewMoneyTakenDto;
  /**
   * UI-4h: pieces (items) sold: Σ quantity of the non-cancelled lines of the
   * range's invoices (the top items' `totalQuantity`), compared like for like.
   */
  itemsSold: AnalyticsCountFigureDto;
  paidBy: OverviewPaidByDto;
  methods: OverviewMethodDto[];
}

export class OverviewSparkPointDto {
  date: string;
  netSales: number;
  /** UI-4h: invoices that day. */
  bills: number;
  /** UI-4h: gross ÷ bills that day; null with no bills. */
  averageBill: number | null;
  /** UI-4h: pieces sold that day. */
  itemsSold: number;
  /** UI-4h: `paidBy.method`'s share of money received that day; null with none. */
  paidByShare: number | null;
}

export class OverviewHourDto {
  hour: number;
  orders: number;
  /**
   * CQ-5: net sales in the hour by the headline's rule (invoices at their
   * tax point less refunds made in the hour); `orders` are orders placed.
   */
  value: number;
  previousOrders: number;
  previousValue: number;
}

export class OverviewItemDto {
  key: string;
  name: string;
  /** The item's current menu photo, or null. */
  image: string | null;
  quantity: number;
  /** Before order discounts and refunds, excl. tax. */
  value: number;
}

export class OverviewItemsDto {
  items: OverviewItemDto[];
  totalQuantity: number;
  totalValue: number;
}

export class OverviewCategoryDto {
  categoryId: string | null;
  name: string;
  quantity: number;
  value: number;
}

export class OverviewRecentOrderAmountDto {
  id: string;
  /** The bill total in `currency` (the order's own; may differ from the business's). */
  total: number;
  currency: string;
}

export class OverviewDrawerDto {
  expectedAmount: number;
}

export class OverviewProfitDto {
  /** M21: approved + paid expenses dated in the range. */
  expenses: number;
  /** M22 without stock cost (D7): taxable net sales − expenses. */
  profitBeforeStockCost: number;
}

export class AnalyticsOverviewResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  comparison: AnalyticsComparisonDto;
  figures: OverviewFiguresDto;
  excluded: AnalyticsExcludedDto;
  /** Net sales per day, the 14 days ending `range.to`. */
  spark: OverviewSparkPointDto[];
  hours: OverviewHourDto[];
  topItems: OverviewItemsDto;
  categories: OverviewCategoryDto[];
  /** Amounts of the home's recent orders (same window, same order). */
  recentOrders: OverviewRecentOrderAmountDto[];
  drawer: OverviewDrawerDto | null;
  /** OWN/FO/MGR/SA with `expenses` on; null otherwise. */
  profit: OverviewProfitDto | null;
}

// ── analytics/sales, top-items, staff, report ─────────────────────────────

export class SalesFiguresDto {
  netSales: number;
  grossSales: number;
  refunds: number;
  taxableValue: number;
  tax: number;
  discounts: number;
  serviceCharge: number;
  bills: number;
  creditNotes: number;
  averageBill: number | null;
}

export class SalesSummaryResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  summary: SalesFiguresDto;
  excluded: AnalyticsExcludedDto;
}

export class TopItemsResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  items: OverviewItemDto[];
  totalQuantity: number;
  totalValue: number;
}

export class StaffSalesRowDto {
  /** Null: orders taken without a staff member ("No staff"). */
  staffId: string | null;
  /** From the current user record; "Removed staff" for a deleted member. */
  name: string;
  bills: number;
  grossSales: number;
  netSales: number;
  averageBill: number | null;
}

export class StaffSalesResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  staff: StaffSalesRowDto[];
}

export class DailySalesRowDto {
  date: string;
  netSales: number;
  grossSales: number;
  refunds: number;
  bills: number;
}

export class SalesReportResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  summary: SalesFiguresDto;
  excluded: AnalyticsExcludedDto;
  daily: DailySalesRowDto[];
  topItems: OverviewItemDto[];
  staff: StaffSalesRowDto[];
}
