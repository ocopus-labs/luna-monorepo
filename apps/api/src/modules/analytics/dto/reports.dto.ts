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
 * "Item sales − discounts + service charge + tax − refunds (+ other) = net
 * sales", all server values. `other` is what the parts don't explain (fees,
 * line-level adjustments, rounding); 0 on a clean month.
 */
export class ReportReconciliationDto {
  itemSales: number;
  discounts: number;
  serviceCharge: number;
  tax: number;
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
