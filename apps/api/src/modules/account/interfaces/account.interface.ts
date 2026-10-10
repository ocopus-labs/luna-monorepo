/**
 * Account-level (cross-business) dashboard contract.
 *
 * These types are the wire contract the frontend already codes against --
 * see `docs/FRONTEND-API-PENDING.md` and the mocks they replace. Changing a
 * field name here breaks the dashboard silently, so treat them as published.
 *
 * ## Money
 *
 * Every figure below is a plain number in `AccountDashboard.currency`, *not* a
 * `MoneyByCurrency` map. That is a deliberate narrowing of the rule in
 * `src/lib/common/utils/money.util.ts`: an account whose outlets bill in
 * different currencies has no meaningful single revenue figure, so rather than
 * summing across them we pick the **dominant** currency (the one carrying the
 * most orders in the window), report only that currency's outlets, and set
 * `mixedCurrency` so the UI can say so. Outlets in other currencies are
 * excluded from the totals rather than silently converted -- there is no rate
 * provider, and `Order.fxRate` is always NULL by design.
 */

export const DASHBOARD_PERIODS = [
  'today',
  '7d',
  '30d',
  'month',
  'year',
] as const;

export type DashboardPeriod = (typeof DASHBOARD_PERIODS)[number];

/** A headline metric plus its movement against the preceding window. */
export interface MetricValue {
  value: number;
  /** Signed percentage vs the comparison window. `0` when there is no prior data. */
  change: number;
  /** Short series for the card sparkline, oldest -> newest. */
  sparkline: number[];
}

export interface AccountTotals {
  revenue: MetricValue;
  orders: MetricValue;
  avgOrderValue: MetricValue;
  newCustomers: MetricValue;
  /** Down is good -- the card renders this with `invertTrend`. */
  refunds: MetricValue;
}

export interface BusinessPerformance {
  businessId: string;
  revenue: number;
  revenueChange: number;
  /** Fraction of portfolio revenue, 0-1. */
  share: number;
  orders: number;
  avgOrderValue: number;
  sparkline: number[];
  status: 'open' | 'closed' | 'attention';
  /** Reason behind an `attention` status, e.g. "Low stock on 3 items". */
  statusNote?: string;
}

export interface RevenuePoint {
  /**
   * Pre-formatted x-axis label, not an ISO date. The bar chart truncates
   * anything over 3 characters, so bucketing and labelling stay together on
   * the server: `Mon`, `Jan`, `9a`, `13`.
   */
  date: string;
  revenue: number;
  orders: number;
}

export interface PeakHourPoint {
  hour: string;
  orders: number;
}

export interface TopItem {
  name: string;
  businessName: string;
  quantity: number;
  revenue: number;
}

export interface ActivityEvent {
  id: string;
  kind: 'order' | 'refund' | 'staff' | 'stock' | 'payout';
  title: string;
  description: string;
  businessName: string;
  /** The page renders the relative label itself. */
  minutesAgo: number;
  amount?: number;
}

export interface AccountDashboard {
  period: DashboardPeriod;
  /** ISO 4217 code every money figure in this payload is denominated in. */
  currency: string;
  /**
   * True when the caller's outlets do not all bill in `currency`. The totals
   * then cover only the outlets that do; the rest are omitted, not converted.
   */
  mixedCurrency: boolean;
  totals: AccountTotals;
  revenueSeries: RevenuePoint[];
  byBusiness: BusinessPerformance[];
  peakHours: PeakHourPoint[];
  topItems: TopItem[];
  activity: ActivityEvent[];
}

// ==================== BUSINESS SUMMARY ====================

export interface BusinessAlert {
  kind: 'stock' | 'payment' | 'sync' | 'subscription';
  message: string;
  severity: 'warning' | 'destructive';
}

export interface BusinessSummary {
  businessId: string;
  /** Derived from `settings.businessHours` in the outlet's own timezone. */
  isOpenNow: boolean;
  /** Today's net sales; null where the caller's role there can't see money. */
  todayRevenue: number | null;
  /** Bills today (invoices). */
  todayOrders: number;
  /** Signed % vs the same elapsed slice of yesterday; null without money. */
  revenueChange: number | null;
  /** Last 7 days of net sales, oldest -> newest; empty without money. */
  sparkline: number[];
  staffCount: number;
  activeStaffNow: number;
  pendingOrders: number;
  alerts: BusinessAlert[];
  lastActivityMinutesAgo: number | null;
  /** This outlet's own currency -- summaries are per-outlet, so never mixed. */
  currency: string;
}
