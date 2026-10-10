/**
 * OpenAPI classes for the account dashboard contract. They mirror the
 * interfaces in `../interfaces/account.interface.ts` (which document the money
 * rules) and `implements` them, so a field change there fails to compile here.
 */
import { ApiProperty } from '@nestjs/swagger';
import {
  DASHBOARD_PERIODS,
  type AccountDashboard,
  type AccountTotals,
  type ActivityEvent,
  type BusinessAlert,
  type BusinessPerformance,
  type BusinessSummary,
  type DashboardPeriod,
  type MetricValue,
  type PeakHourPoint,
  type RevenuePoint,
  type TopItem,
} from '../interfaces';

export class MetricValueDto implements MetricValue {
  value: number;
  /** Signed percentage vs the comparison window; 0 with no prior data. */
  change: number;
  /** Oldest to newest. */
  sparkline: number[];
}

export class AccountTotalsDto implements AccountTotals {
  revenue: MetricValueDto;
  orders: MetricValueDto;
  avgOrderValue: MetricValueDto;
  newCustomers: MetricValueDto;
  /** Down is good. */
  refunds: MetricValueDto;
}

export class RevenuePointDto implements RevenuePoint {
  /** Pre-formatted axis label (`Mon`, `Jan`, `9a`, `13`), not a date. */
  date: string;
  revenue: number;
  orders: number;
}

export class BusinessPerformanceDto implements BusinessPerformance {
  businessId: string;
  revenue: number;
  revenueChange: number;
  /** Fraction of portfolio revenue, 0-1. */
  share: number;
  orders: number;
  avgOrderValue: number;
  sparkline: number[];
  @ApiProperty({ enum: ['open', 'closed', 'attention'] })
  status: 'open' | 'closed' | 'attention';
  statusNote?: string;
}

export class PeakHourPointDto implements PeakHourPoint {
  hour: string;
  orders: number;
}

export class TopItemDto implements TopItem {
  name: string;
  businessName: string;
  quantity: number;
  revenue: number;
}

export class ActivityEventDto implements ActivityEvent {
  id: string;
  @ApiProperty({ enum: ['order', 'refund', 'staff', 'stock', 'payout'] })
  kind: 'order' | 'refund' | 'staff' | 'stock' | 'payout';
  title: string;
  description: string;
  businessName: string;
  minutesAgo: number;
  amount?: number;
}

export class AccountDashboardDto implements AccountDashboard {
  @ApiProperty({ enum: DASHBOARD_PERIODS })
  period: DashboardPeriod;
  /** ISO 4217 code every money figure here is in. */
  currency: string;
  /** True when some outlets bill in another currency; they are omitted. */
  mixedCurrency: boolean;
  totals: AccountTotalsDto;
  revenueSeries: RevenuePointDto[];
  byBusiness: BusinessPerformanceDto[];
  peakHours: PeakHourPointDto[];
  topItems: TopItemDto[];
  activity: ActivityEventDto[];
}

/** `GET /account/dashboard`. */
export class AccountDashboardResponseDto {
  dashboard: AccountDashboardDto;
}

export class BusinessAlertDto implements BusinessAlert {
  @ApiProperty({ enum: ['stock', 'payment', 'sync', 'subscription'] })
  kind: 'stock' | 'payment' | 'sync' | 'subscription';
  message: string;
  @ApiProperty({ enum: ['warning', 'destructive'] })
  severity: 'warning' | 'destructive';
}

export class BusinessSummaryDto implements BusinessSummary {
  businessId: string;
  isOpenNow: boolean;
  /** Today's net sales; null where the caller's role there can't see money (BE-ANA-02). */
  todayRevenue: number | null;
  /** Bills today. */
  todayOrders: number;
  revenueChange: number | null;
  /** Last 7 days of net sales, oldest to newest; empty without money. */
  sparkline: number[];
  staffCount: number;
  activeStaffNow: number;
  pendingOrders: number;
  alerts: BusinessAlertDto[];
  lastActivityMinutesAgo: number | null;
  /** This outlet's own currency. */
  currency: string;
}

/** `GET /account/businesses/summary`. */
export class BusinessSummariesResponseDto {
  summaries: BusinessSummaryDto[];
}

/**
 * One outlet on the home's "Your other outlets today" strip (an08). Each
 * outlet's own business day, timezone and currency; money only where the
 * caller holds a revenue role in that outlet (BE-ANA-02 b): a STAFF member
 * there sees its name, status and order count, never its sales.
 */
export class OutletTodayDto {
  businessId: string;
  name: string;
  slug: string;
  /** The business type (the URL's first segment). */
  type: string;
  /** The caller's role in this outlet. */
  role: string;
  currency: string;
  timeZone: string;
  /** This outlet's business day, `YYYY-MM-DD`. */
  date: string;
  /** From its business hours; true when it has none set. */
  isOpenNow: boolean;
  /** Orders placed today, not cancelled (M10; every member). */
  orders: number;
  /** Whether money below is present for the caller's role. */
  money: boolean;
  /** Net sales today (M1), in `currency`; null without a revenue role. */
  netSales: number | null;
  /** Bills today (M8); null without a revenue role. */
  bills: number | null;
}

export class OutletsTotalDto {
  currency: string;
  netSales: number;
}

/** `GET /account/outlets/today`. */
export class OutletsTodayResponseDto {
  asOf: string;
  outlets: OutletTodayDto[];
  /**
   * Σ net sales over the money outlets, only when they share one currency
   * (`soleCurrency`); null otherwise, never a cross-currency sum.
   */
  total: OutletsTotalDto | null;
}
