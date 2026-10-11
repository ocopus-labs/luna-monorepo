import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/**
 * Platform metrics (platform-admin brief §7, §12.2), phase C. Platform
 * billing money is integer paise, ex-GST, in one currency bucket (INR at
 * launch); tenant sales are decimal strings per currency, never added
 * across currencies and never called revenue. Rates are 0..1 fractions or
 * null ("—") when the denominator is zero. Months and days are IST.
 */

import { AdminOffsetListQueryDto } from 'src/lib/admin-list';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// ── Queries ──────────────────────────────────────────────────────────────

export class MetricsOverviewQueryDto {
  /** ISO instant; default now. Never in the future. */
  @IsOptional()
  @IsString()
  at?: string;
}

export class MetricsMrrQueryDto {
  /** First month, `YYYY-MM` (IST). Default: 11 months before `to`. */
  @IsOptional()
  @Matches(MONTH, { message: 'from must be YYYY-MM' })
  from?: string;

  /** Last month, `YYYY-MM` (IST). Default: this month. */
  @IsOptional()
  @Matches(MONTH, { message: 'to must be YYYY-MM' })
  to?: string;

  /** Only `month` at launch. */
  @IsOptional()
  @IsIn(['month'])
  grain?: 'month';
}

export class MetricsChurnQueryDto {
  /** `YYYY-MM` (IST). Default: this month. */
  @IsOptional()
  @Matches(MONTH, { message: 'month must be YYYY-MM' })
  month?: string;
}

export class MetricsRangeQueryDto {
  /** `YYYY-MM-DD`, inclusive. */
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  /** `YYYY-MM-DD`, inclusive; at most 366 days after `from`. */
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

export class AcknowledgeDriftDto {
  /** What the admin did about it (3 to 500 characters). No emails or phone numbers: it goes on the audit trail. */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

/** Reconcile finding fields (`billing_drifts.field`). */
export const BILLING_DRIFT_FIELDS = [
  'status',
  'plan',
  'amount',
  'cancel_at_period_end',
  'period_end',
  'scheduled_change',
  'ledger_mrr',
  'missing_at_dodo',
] as const;
export const BILLING_DRIFT_SORT_KEYS = [
  'lastSeenAt',
  'firstSeenAt',
  'resolvedAt',
] as const;

/**
 * Findings, newest sighting first. `from`/`to` are IST days on the last
 * sighting; search is the business name or an exact Dodo subscription id.
 */
export class BillingDriftQueryDto extends AdminOffsetListQueryDto {
  @IsOptional()
  @IsIn(['open', 'resolved'])
  status?: 'open' | 'resolved';

  @IsOptional()
  @IsIn(BILLING_DRIFT_FIELDS)
  field?: (typeof BILLING_DRIFT_FIELDS)[number];

  /** Default `lastSeenAt` (open) or `resolvedAt` (resolved). */
  @IsOptional()
  @IsIn(BILLING_DRIFT_SORT_KEYS)
  sortBy?: (typeof BILLING_DRIFT_SORT_KEYS)[number];
}

// ── Shared ───────────────────────────────────────────────────────────────

export class MrrMovementDto {
  newPaise: number;
  expansionPaise: number;
  contractionPaise: number;
  churnPaise: number;
  reactivationPaise: number;
  /** Plan moves between one owner's businesses (signed; normally 0). */
  transfersPaise: number;
  /** New + Expansion + Reactivation − Contraction − Churn (+ transfers). */
  netNewPaise: number;
}

export class InstantWindowDto {
  /** `YYYY-MM-DD` (IST), inclusive. */
  from: string;
  to: string;
  start: Date;
  /** Exclusive. */
  end: Date;
}

// ── Overview (P1, P3, P7, P8, P10, P12) ──────────────────────────────────

export class MetricsOverviewDto {
  /** The instant the ledger figures are for. */
  asOf: Date;
  /** Platform billing bucket ("INR"). */
  currency: string;
  /** P1, paise ex-GST. */
  mrrPaise: number;
  /** P3. */
  payingBusinesses: number;
  /** P7, paise; null with nobody paying. */
  arpbPaise: number | null;
  /** P8: trials running at `asOf`. */
  activeTrials: number;
  /** P10: active businesses with an invoice in the 30 days to `asOf`. */
  activeBusinesses: number;
  /** P12 (current state, at `currentAsOf`). */
  pastDue: number;
  pastDueMrrPaise: number;
  onHold: number;
  /** What the on-hold rows would bill a month (not in MRR). */
  onHoldRecurringPaise: number;
  webhooksNeedingAttention: number;
  openBillingDrifts: number;
  currentAsOf: Date;
  /** First ledger instant: movement is exact from here ("Movement from …"). */
  ledgerStartsAt: Date | null;
  /** Other currencies present in the ledger, never added to `mrrPaise`. */
  otherCurrencies: string[];
}

// ── MRR series (P1 + P2 per month) ───────────────────────────────────────

export class MrrMonthDto {
  /** `YYYY-MM` (IST). */
  month: string;
  start: Date;
  end: Date;
  /** The month isn't over: `end` figures are as of now. */
  partial: boolean;
  mrrStartPaise: number;
  mrrEndPaise: number;
  payingStart: number;
  payingEnd: number;
  movement: MrrMovementDto;
}

export class MetricsMrrDto {
  asOf: Date;
  currency: string;
  from: string;
  to: string;
  months: MrrMonthDto[];
  ledgerStartsAt: Date | null;
}

// ── Churn (P4–P6) ────────────────────────────────────────────────────────

export class ChurnedBusinessDto {
  businessId: string | null;
  businessName: string | null;
  planName: string | null;
  mrrStartPaise: number;
  churnedAt: Date | null;
}

export class MetricsChurnDto {
  asOf: Date;
  currency: string;
  month: string;
  start: Date;
  end: Date;
  partial: boolean;
  payingAtStart: number;
  payingAtEnd: number;
  mrrStartPaise: number;
  mrrEndPaise: number;
  movement: MrrMovementDto;
  /** P4, 0..1; null with nobody paying at the start. */
  logoChurnRate: number | null;
  /** Churn + contraction of the businesses paying at the start (P5's numerator). */
  startCohortLossPaise: number;
  /** P5, 0..1, start cohort only; null with no MRR at the start. */
  grossMrrChurnRate: number | null;
  /** P6, a fraction (1.04 = 104 %); null with no MRR at the start. */
  netMrrRetention: number | null;
  /** P7 at the month's end (or now). */
  arpbPaise: number | null;
  churned: ChurnedBusinessDto[];
}

// ── Collected (P9) ───────────────────────────────────────────────────────

export class CollectedBucketDto {
  currency: string;
  payments: number;
  /** Charged, incl. GST, paise. */
  paidPaise: number;
  /** Charged, ex-GST, paise. */
  paidExGstPaise: number;
  refunds: number;
  refundedPaise: number;
  refundedExGstPaise: number;
  /** paid − refunded, incl. GST. */
  netPaise: number;
  /** paid − refunded, ex-GST. */
  netExGstPaise: number;
}

export class MetricsCollectedDto {
  asOf: Date;
  range: InstantWindowDto;
  previous: InstantWindowDto;
  buckets: CollectedBucketDto[];
  previousBuckets: CollectedBucketDto[];
}

// ── Tenant sales (P11) and analytics (pa11) ──────────────────────────────

export class TenantSalesBucketDto {
  currency: string;
  /** Σ per-business M1 net sales, decimal string. */
  netSales: string;
  grossSales: string;
  refunds: string;
  /** M8 invoices. */
  bills: number;
  /** Businesses with any sale or credit note in the range. */
  businesses: number;
}

export class TenantSalesBusinessDto {
  businessId: string;
  businessName: string;
  businessType: string;
  currency: string;
  netSales: string;
  bills: number;
}

export class TenantSalesTopDto {
  currency: string;
  businesses: TenantSalesBusinessDto[];
}

export class TenantSalesDayDto {
  /** `YYYY-MM-DD` (each business's own day, D5). */
  date: string;
  netSales: string;
}

export class TenantSalesSeriesDto {
  currency: string;
  days: TenantSalesDayDto[];
}

export class MetricsTenantSalesDto {
  asOf: Date;
  range: InstantWindowDto;
  previous: InstantWindowDto;
  buckets: TenantSalesBucketDto[];
  previousBuckets: TenantSalesBucketDto[];
  top: TenantSalesTopDto[];
}

export class GrowthCountDto {
  current: number;
  previous: number;
}

export class AdminAnalyticsDto extends MetricsTenantSalesDto {
  newUsers: GrowthCountDto;
  newBusinesses: GrowthCountDto;
  series: TenantSalesSeriesDto[];
}

// ── Live stats (pa12) ────────────────────────────────────────────────────

export class LiveOrdersDto {
  /** Orders placed since 00:00 IST, cancelled excluded. */
  placed: number;
  cancelled: number;
  /** Businesses with a placed order today. */
  businesses: number;
}

export class LiveHourDto {
  /** Start of the IST hour. */
  start: Date;
  /** `HH:00` IST. */
  label: string;
  /** Placed orders, cancelled excluded. */
  orders: number;
}

export class LiveWebhooksDto {
  /** Last 24 hours, by status. */
  processed: number;
  failed: number;
  needsAttention: number;
  pending: number;
}

export class LiveErrorDto {
  message: string;
  timestamp: Date;
  source: string;
}

export class AdminLiveStatsDto {
  asOf: Date;
  /** `YYYY-MM-DD` IST. */
  today: string;
  orders: LiveOrdersDto;
  /** P11 for today, per currency (each business's own day). */
  tenantSalesToday: TenantSalesBucketDto[];
  newUsersToday: number;
  newBusinessesToday: number;
  /** The last 24 IST hours, oldest first, every hour present. */
  ordersByHour: LiveHourDto[];
  webhooks: LiveWebhooksDto;
  recentErrors: LiveErrorDto[];
}

export class AdminHealthMemoryDto {
  usedMb: number;
  totalMb: number;
  percentage: number;
}

export class AdminHealthDatabaseDto {
  connected: boolean;
  latencyMs: number;
}

export class AdminHealthDto {
  asOf: Date;
  /** healthy | degraded */
  status: string;
  uptimeSeconds: number;
  memory: AdminHealthMemoryDto;
  database: AdminHealthDatabaseDto;
  pendingWebhooks: number;
  failedWebhooks: number;
}

// ── Billing drift (daily Dodo reconcile) ─────────────────────────────────

export class BillingDriftRowDto {
  id: string;
  subscriptionId: string | null;
  businessId: string | null;
  businessName: string | null;
  dodoSubscriptionId: string | null;
  field: string;
  ours: string | null;
  theirs: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  resolvedAt: Date | null;
  resolution: string | null;
  resolutionReason: string | null;
}

export class BillingDriftListDto {
  data: BillingDriftRowDto[];
  lastRunAt: Date | null;
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Snapshot this page was read at; send it back for the next page. */
  asOf: Date;
}

export class BillingReconcileResultDto {
  startedAt: Date;
  checked: number;
  /** Rows Dodo couldn't be asked about (left as they were). */
  skipped: number;
  drifts: number;
  cleared: number;
}
