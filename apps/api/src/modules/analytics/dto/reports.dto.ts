import { IsOptional, IsString, Matches } from 'class-validator';
import {
  AnalyticsExcludedDto,
  AnalyticsRangeDto,
  DailySalesRowDto,
  SalesFiguresDto,
  StaffSalesRowDto,
} from './home.dto';

/**
 * The reports hub (`GET …/analytics/report`, analytics-brief §6.3 an13,
 * an16, D9). Every value is a server aggregate on the one definition of
 * sales, in the business currency, rounded to the paisa once. Closed days
 * come from the `sales_daily` rollup and today from the live tables (D8);
 * `source` says how many of each, never changing a figure.
 *
 * ACCOUNTANT receives the summary and the reconciliation only: every other
 * section is null (D9).
 */

export class ReportSummaryDto extends SalesFiguresDto {
  /** Tax on the period's invoices, before credit notes (the GST order). */
  invoiceTax: number;
  /** Tax reversed by the period's credit notes. */
  creditNoteTax: number;
}

/**
 * QA-F3 DSH-5: "Item sales − line discounts and offers − bill discounts −
 * points + service charge + tax added on top + delivery fees − refunds
 * (± rounding) = net sales", all server values, so the parts add up.
 * `tax` is all the tax on the invoices (the "of which tax" note); only
 * `taxAdded` (= `tax − taxIncluded`) is a step of the sum, because tax
 * inside tax-inclusive (MRP) prices is already in item sales. `other` is
 * what the parts still don't explain (paisa rounding, legacy rows); 0 on a
 * clean month.
 * The line discounts, points, included tax and delivery fees are read live
 * from the invoices' pricing over the whole range, while the rest may come
 * from the `sales_daily` rollup: a rolled day left stale until the nightly
 * repair shows up in `other` until then.
 */
export class ReportReconciliationDto {
  /** Σ gross line values (`totalPrice`): before any discount. */
  itemSales: number;
  /** RX-20 line discounts + RX-21 scheme shares. */
  lineDiscounts: number;
  /** Order (bill) discounts. */
  discounts: number;
  /** Loyalty points redeemed. */
  pointsDiscount: number;
  serviceCharge: number;
  /** All tax on the period's invoices. */
  tax: number;
  /** The part of `tax` already inside tax-inclusive line prices. */
  taxIncluded: number;
  /** `tax − taxIncluded`: tax added on top of the prices. */
  taxAdded: number;
  deliveryFees: number;
  refunds: number;
  other: number;
  netSales: number;
}

export class ReportSourceDto {
  /** Closed days read from the rollup. */
  rolledDays: number;
  /** Days read live (today, and any day not yet computed). */
  liveDays: number;
}

export class ReportItemRowDto {
  key: string;
  name: string;
  /** The item's current menu photo, or null. */
  image: string | null;
  categoryId: string | null;
  quantity: number;
  /** Σ line totals: before order discounts and refunds, excl. tax. */
  value: number;
}

export class ReportCategoryRowDto {
  categoryId: string | null;
  name: string;
  quantity: number;
  value: number;
}

export class ReportTotalsDto {
  quantity: number;
  value: number;
  /** Rows with sales in the range (the listed ones may be fewer). */
  count: number;
}

export class ReportSourceRowDto {
  key: string;
  label: string;
  bills: number;
  grossSales: number;
  refunds: number;
  netSales: number;
}

export class ReportPaymentMethodRowDto {
  key: string;
  label: string;
  count: number;
  gross: number;
  refunds: number;
  net: number;
}

export class ReportPaymentsDto {
  /** All 8 buckets, `other` always listed (Finance's cash-basis summary). */
  methods: ReportPaymentMethodRowDto[];
  /** "Money taken": settled payments − refunds made in the range. */
  netAmount: number;
  grossAmount: number;
  refundedAmount: number;
}

export class ReportHubResponseDto {
  asOf: string;
  currency: string;
  range: AnalyticsRangeDto;
  /** `full` for MANAGER and above; `summary` for ACCOUNTANT (D9). */
  view: 'full' | 'summary';
  summary: ReportSummaryDto;
  excluded: AnalyticsExcludedDto;
  reconciliation: ReportReconciliationDto;
  source: ReportSourceDto;
  daily: DailySalesRowDto[] | null;
  items: ReportItemRowDto[] | null;
  itemsTotal: ReportTotalsDto | null;
  categories: ReportCategoryRowDto[] | null;
  categoriesTotal: ReportTotalsDto | null;
  sources: ReportSourceRowDto[] | null;
  payments: ReportPaymentsDto | null;
  staff: StaffSalesRowDto[] | null;
}

/**
 * CQ-21 (R-19): the day close ("Z report", `GET …/analytics/day-close`),
 * MANAGER and above only. Every figure is an existing aggregate for one
 * business day on the business clock: the sales summary (`salesFigures`),
 * money taken by tender (the payments summary), drawers closed that day
 * (their own expected, counted and difference) and, for a GST business,
 * tax by rate on the day's bills (the GST return's slabs). Nothing is
 * computed here that another report doesn't already show.
 */
export class DayCloseQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'date must be a YYYY-MM-DD date' })
  date?: string;
}

export class DayCloseDrawerDto {
  id: string;
  openedAt: string;
  closedAt: string;
  closedBy: string | null;
  openingAmount: number;
  expectedAmount: number | null;
  countedAmount: number | null;
  /** counted − expected, as the drawer stored it at close. */
  difference: number | null;
}

export class DayCloseDrawersDto {
  sessions: DayCloseDrawerDto[];
  /** Σ difference over the day's closed drawers, summed in the database. */
  difference: number;
  /** Drawers still open when the report was read. */
  stillOpen: number;
}

export class DayCloseTaxRateDto {
  rate: number;
  invoiceCount: number;
  taxableValue: number;
  cgst: number;
  sgst: number;
  igst: number;
  otherTax: number;
  totalTax: number;
}

export class DayCloseResponseDto {
  asOf: string;
  businessName: string;
  currency: string;
  /** The business day, `YYYY-MM-DD`, and its zone. */
  range: AnalyticsRangeDto;
  summary: ReportSummaryDto;
  excluded: AnalyticsExcludedDto;
  payments: ReportPaymentsDto;
  /** null when the business has never used a drawer. */
  drawers: DayCloseDrawersDto | null;
  /** null when GST isn't on (another regime, or not registered). */
  taxByRate: DayCloseTaxRateDto[] | null;
}
