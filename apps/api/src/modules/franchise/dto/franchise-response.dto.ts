/**
 * Response shapes of the franchise analytics, compare and activity reads
 * (franchise-plan B4/B5). Money is per outlet in that outlet's currency, and
 * totals are per currency: nothing is ever summed across currencies. Money
 * fields are null (and `money` false) for a role without revenue visibility.
 */

/**
 * RX-36 HQ coverage (pricing v4: Enterprise, or Growth+ for a founder's outlet) of the brand's outlets in the caller's scope
 * (franchise-plan §3.2): HQ reports covered outlets and those in their
 * read-only grace; HQ writes need at least one covered outlet.
 */
export class FranchiseCoverageSummaryDto {
  covered: number;
  grace: number;
  uncovered: number;
  /** HQ changes are allowed (at least one covered outlet). */
  writable: boolean;
}

/** An outlet HQ doesn't report on: "Not on Enterprise". No figures. */
export class FranchiseUncoveredOutletDto {
  businessId: string;
  name: string;
}

/**
 * CQ-25: an outlet the report counts only from when it joined the brand
 * (HQ never reads an outlet's rows from before its join). A note, never a
 * change to the figures.
 */
export class HqCountingFromDto {
  businessId: string;
  name: string;
  relation: 'company' | 'franchisee';
  /** The join instant (ISO). */
  joinedAt: string;
  /** The outlet's clock (IANA). */
  timeZone: string;
  /** The first local day counted (`YYYY-MM-DD`, the outlet's clock). */
  from: string;
  /** `instant`: from the join itself (sales); `books`: from the first whole books day. */
  clip: 'instant' | 'books';
}

/** Sales on the one definition (`lib/reporting`), rounded to the paisa. */
export class FranchiseSalesFiguresDto {
  /** Gross − refunds. */
  netSales: number;
  /** Σ invoice value. */
  grossSales: number;
  /** Σ credit-note value (refunds in the window). */
  refunds: number;
  /** Tax, net of credit notes. */
  tax: number;
  /** Invoices in the window. */
  bills: number;
  /** Credit notes in the window. */
  creditNotes: number;
  /** Gross ÷ bills; null with no bills. */
  averageBill: number | null;
}

export class FranchiseExcludedDto {
  /** Invoices and credit notes in another currency than the outlet's. */
  count: number;
  currencies: string[];
}

export class FranchiseOutletAnalyticsDto {
  businessId: string;
  name: string;
  currency: string;
  timeZone: string;
  /** The range on this outlet's own clock, `YYYY-MM-DD` inclusive. */
  from: string;
  to: string;
  /** Orders placed (not cancelled) in the range: a count, always shown. */
  orders: number;
  /** Null without revenue visibility. */
  sales: FranchiseSalesFiguresDto | null;
  excluded: FranchiseExcludedDto | null;
  /** RX-36: `grace` = coverage ended recently; shown read-only until `graceUntil`. */
  coverage: 'covered' | 'grace';
  graceUntil: string | null;
}

export class FranchiseCurrencyTotalDto {
  currency: string;
  /** Outlets that bill in this currency. */
  outlets: number;
  sales: FranchiseSalesFiguresDto;
}

export class FranchiseAnalyticsDto {
  asOf: string;
  /** Whether the caller's franchise role sees revenue. */
  money: boolean;
  totalLocations: number;
  totalStaff: number;
  /** Σ orders placed across outlets (a count: safe to add). */
  totalOrders: number;
  /** One row per currency; empty without revenue visibility. */
  byCurrency: FranchiseCurrencyTotalDto[];
  /** Covered outlets and those in grace only (RX-36). */
  outlets: FranchiseOutletAnalyticsDto[];
  coverage: FranchiseCoverageSummaryDto;
  /** Outlets left out because they aren't on Enterprise (no figures). */
  notCovered: FranchiseUncoveredOutletDto[];
}

export class FranchiseAnalyticsResponseDto {
  analytics: FranchiseAnalyticsDto;
}

export class FranchiseChangeDto {
  previous: number;
  change: number;
  /** One decimal; null when the base is 0 ("new"). */
  changePct: number | null;
}

export class FranchiseSalesChangeDto {
  netSales: FranchiseChangeDto;
  grossSales: FranchiseChangeDto;
  refunds: FranchiseChangeDto;
  bills: FranchiseChangeDto;
  /** Null when either side has no bills. */
  averageBill: FranchiseChangeDto | null;
}

export class FranchiseCompareOutletDto {
  businessId: string;
  name: string;
  timeZone: string;
  from: string;
  to: string;
  /** The comparison window on this outlet's clock. */
  previousFrom: string;
  previousTo: string;
  orders: number;
  ordersChange: FranchiseChangeDto;
  sales: FranchiseSalesFiguresDto | null;
  change: FranchiseSalesChangeDto | null;
  /** Share of this currency's net sales, one decimal; null without money or with no sales. */
  sharePct: number | null;
  /** 1 = highest net sales in its currency (orders without money). */
  rank: number;
  /**
   * The range is still open on this outlet's clock (both sides stop at now's
   * time of day), or the outlet joined after the comparison window began, so
   * HQ sees only part of it (RX-34): the change is not like for like.
   */
  partial: boolean;
  /** RX-36: `grace` = coverage ended recently; read-only until `graceUntil`. */
  coverage: 'covered' | 'grace';
  graceUntil: string | null;
}

export class FranchiseCompareCurrencyDto {
  currency: string;
  /** Null without revenue visibility. */
  sales: FranchiseSalesFiguresDto | null;
  change: FranchiseSalesChangeDto | null;
  outlets: FranchiseCompareOutletDto[];
}

export class FranchiseCompareDto {
  asOf: string;
  money: boolean;
  /** `same_weekday`, `previous_week` or `previous_period` (lib/reporting). */
  mode: 'same_weekday' | 'previous_week' | 'previous_period';
  /** True when any outlet's row is `partial` (open range, or joined inside the comparison window). */
  partial: boolean;
  currencies: FranchiseCompareCurrencyDto[];
  /** CQ-25: outlets counted only from their join in this comparison (either side). */
  countingFrom: HqCountingFromDto[];
  coverage: FranchiseCoverageSummaryDto;
  /** Outlets left out because they aren't on Enterprise (no figures). */
  notCovered: FranchiseUncoveredOutletDto[];
}

export class FranchiseCompareResponseDto {
  comparison: FranchiseCompareDto;
}

export class FranchiseAuditActorDto {
  id: string;
  name: string | null;
}

/** One activity row: an allowlist of fields, never `details`, IPs or emails. */
export class FranchiseAuditEntryDto {
  id: string;
  createdAt: string;
  businessId: string;
  businessName: string;
  action: string;
  resource: string;
  resourceId: string | null;
  actor: FranchiseAuditActorDto | null;
}

export class FranchiseAuditTrailResponseDto {
  logs: FranchiseAuditEntryDto[];
  total: number;
  limit: number;
  offset: number;
}
