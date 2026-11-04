import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import {
  compactQuery,
  type AdminAnnouncementListParams,
  type BillingDriftListParams,
} from './list';

/**
 * Platform admin phase C (platform-admin brief §7, §12.2, §15.1): revenue
 * (pa10), analytics (pa11), monitoring (pa12), announcements (pa16) and AI
 * providers (pa17). Platform billing money is integer paise (INR, ex-GST);
 * tenant sales are decimal strings per currency, never added across
 * currencies and never called revenue. Nothing here sums money.
 */

export type MetricsOverview = Schema<'MetricsOverviewDto'>;
export type MetricsMrr = Schema<'MetricsMrrDto'>;
export type MrrMonth = Schema<'MrrMonthDto'>;
export type MrrMovement = Schema<'MrrMovementDto'>;
export type MetricsChurn = Schema<'MetricsChurnDto'>;
export type MetricsCollected = Schema<'MetricsCollectedDto'>;
export type CollectedBucket = Schema<'CollectedBucketDto'>;
export type AdminAnalytics = Schema<'AdminAnalyticsDto'>;
export type TenantSalesBucket = Schema<'TenantSalesBucketDto'>;
export type AdminLiveStats = Schema<'AdminLiveStatsDto'>;
export type AdminHealth = Schema<'AdminHealthDto'>;
export type BillingDriftList = Schema<'BillingDriftListDto'>;
export type BillingDriftRow = Schema<'BillingDriftRowDto'>;
export type BillingReconcileResult = Schema<'BillingReconcileResultDto'>;
export type Announcement = Schema<'AnnouncementDto'>;
export type AnnouncementList = Schema<'AnnouncementListDto'>;
export type CreateAnnouncementBody = Schema<'CreateAnnouncementDto'>;
export type UpdateAnnouncementBody = Schema<'UpdateAnnouncementDto'>;
export type AiProviderList = Schema<'AiProviderListDto'>;
export type AiProviderView = Schema<'AiProviderViewDto'>;
export type AiProviderTest = Schema<'AiProviderTestDto'>;
export type AiModel = Schema<'AiModelDto'>;
export type AiModelSync = Schema<'AiModelSyncDto'>;
export type AdminDaily = Schema<'AdminDailyDto'>;
export type AdminDailyRow = Schema<'AdminDailyRowDto'>;
export type AdminPlatformMix = Schema<'AdminPlatformMixDto'>;

export const adminRevenueKeys = {
  metricsOverview: () => ['admin', 'metrics', 'overview'] as const,
  mrr: (from: string, to: string) => ['admin', 'metrics', 'mrr', from, to] as const,
  churn: (month: string) => ['admin', 'metrics', 'churn', month] as const,
  collected: (from: string, to: string) => ['admin', 'metrics', 'collected', from, to] as const,
  analytics: (from: string, to: string) => ['admin', 'analytics', from, to] as const,
  liveStats: () => ['admin', 'live-stats'] as const,
  health: () => ['admin', 'health'] as const,
  drifts: (q: object) => ['admin', 'billing-drift', q] as const,
  announcements: (q: object) => ['admin', 'announcements', q] as const,
  aiProviders: () => ['admin', 'ai', 'providers'] as const,
  aiModels: () => ['admin', 'ai', 'models'] as const,
  daily: (from: string, to: string) => ['admin', 'metrics', 'daily', from, to] as const,
  platformMix: () => ['admin', 'metrics', 'platform-mix'] as const,
} as const;

// ── Revenue (pa10) ─────────────────────────────────────────────────────

export function fetchMetricsOverview(client: PolicyClient): Promise<MetricsOverview> {
  return unwrap(client.api.GET('/api/v1/admin/metrics/overview'));
}

export function fetchMrrSeries(
  client: PolicyClient,
  from: string,
  to: string,
): Promise<MetricsMrr> {
  return unwrap(
    client.api.GET('/api/v1/admin/metrics/mrr', {
      params: { query: { from, to, grain: 'month' } },
    }),
  );
}

export function fetchChurn(client: PolicyClient, month: string): Promise<MetricsChurn> {
  return unwrap(client.api.GET('/api/v1/admin/metrics/churn', { params: { query: { month } } }));
}

export function fetchCollected(
  client: PolicyClient,
  from: string,
  to: string,
): Promise<MetricsCollected> {
  return unwrap(
    client.api.GET('/api/v1/admin/metrics/collected', { params: { query: { from, to } } }),
  );
}

/** Gained movement (up bars) and lost movement (down bars), paise. */
export function movementSides(m: MrrMovement): { gained: number; lost: number } {
  return {
    gained: m.newPaise + m.expansionPaise + m.reactivationPaise + Math.max(0, m.transfersPaise),
    lost: m.contractionPaise + m.churnPaise + Math.max(0, -m.transfersPaise),
  };
}

/** A 0..1 rate as "4.2 %"; null is "—" (nobody to divide by). */
export function percentText(rate: number | null | undefined, digits = 1): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—';
  return `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(rate * 100)}%`;
}

// ── Analytics (pa11) ───────────────────────────────────────────────────

export function fetchAdminAnalytics(
  client: PolicyClient,
  from: string,
  to: string,
): Promise<AdminAnalytics> {
  return unwrap(client.api.GET('/api/v1/admin/analytics', { params: { query: { from, to } } }));
}

/**
 * A count delta against the previous range (ADM-FR-32): "+20 (+20%)", or
 * "new" when the previous value was 0, never a percentage of nothing.
 */
export function countDelta(current: number, previous: number): string {
  if (previous === 0) return current === 0 ? 'No change' : 'New';
  const d = current - previous;
  if (d === 0) return 'No change';
  const pct = Math.round((d / previous) * 100);
  const sign = d > 0 ? '+' : '−';
  // Past 10× a percentage stops meaning anything: say the multiple.
  const rel =
    Math.abs(pct) > 999
      ? `${Math.round(current / previous).toLocaleString('en-IN')}×`
      : `${sign}${Math.abs(pct)}%`;
  return `${sign}${Math.abs(d).toLocaleString('en-IN')} (${rel})`;
}

// ── Monitoring (pa12) ──────────────────────────────────────────────────

/** Both pollers: every 10 s, never from cache, and only while the tab is visible. */
export const MONITORING_POLL_MS = 10_000;

/** UI-4g: counts per IST day (audit entries, webhooks received and failed), ≤ 366 days. */
export function fetchAdminDaily(
  client: PolicyClient,
  range: { readonly from: string; readonly to: string },
): Promise<AdminDaily> {
  return unwrap(client.api.GET('/api/v1/admin/metrics/daily', { params: { query: range } }));
}

/** UI-4g: businesses by plan and by state, and the 90-day signup funnel (counts only). */
export function fetchPlatformMix(client: PolicyClient): Promise<AdminPlatformMix> {
  return unwrap(client.api.GET('/api/v1/admin/metrics/platform-mix'));
}

export function fetchLiveStats(client: PolicyClient): Promise<AdminLiveStats> {
  return unwrap(client.api.GET('/api/v1/admin/live-stats'));
}

export function fetchAdminHealth(client: PolicyClient): Promise<AdminHealth> {
  return unwrap(client.api.GET('/api/v1/admin/health'));
}

// ── Reconcile findings ─────────────────────────────────────────────────

export function fetchBillingDrifts(
  client: PolicyClient,
  q: BillingDriftListParams = {},
): Promise<BillingDriftList> {
  return unwrap(
    client.api.GET('/api/v1/admin/billing-drift', {
      params: { query: compactQuery({ status: 'open' as const, limit: 25, ...q }) },
    }),
  );
}

export function acknowledgeBillingDrift(
  client: PolicyClient,
  id: string,
  reason: string,
): Promise<BillingDriftRow> {
  return unwrap(
    client.api.POST('/api/v1/admin/billing-drift/{id}/acknowledge', {
      params: { path: { id } },
      body: { reason },
    }),
  );
}

export function runBillingReconcile(client: PolicyClient): Promise<BillingReconcileResult> {
  return unwrap(client.api.POST('/api/v1/admin/billing-drift/run'));
}

/** What each reconcile field means, in the console's words. */
export const DRIFT_FIELD_LABEL: Readonly<Record<string, string>> = {
  status: 'Status',
  plan: 'Plan',
  amount: 'Recurring amount',
  cancel_at_period_end: 'Cancel at period end',
  period_end: 'Renewal date',
  scheduled_change: 'Scheduled change',
  ledger_mrr: 'MRR ledger',
  missing_at_dodo: 'Not found at Dodo',
};

// ── Announcements (pa16) ───────────────────────────────────────────────

export const ANNOUNCEMENTS_PAGE_SIZE = 20;

/** The targets the console offers (PRD 18 ADM-FR-25: no plan targeting at launch, Q39). */
export const ANNOUNCEMENT_TARGET_OPTIONS = [
  { value: 'all', label: 'Everyone' },
  { value: 'business_owners', label: 'Business owners' },
  { value: 'staff', label: 'Managers and staff' },
] as const;

export const ANNOUNCEMENT_TARGET_LABEL: Readonly<Record<string, string>> = {
  all: 'Everyone',
  business_owners: 'Business owners',
  staff: 'Managers and staff',
  specific_plan: 'Plan (not available)',
};

export const ANNOUNCEMENT_TYPE_OPTIONS = [
  { value: 'info', label: 'Information' },
  { value: 'warning', label: 'Warning' },
  { value: 'critical', label: 'Critical' },
  { value: 'maintenance', label: 'Maintenance' },
] as const;

export function fetchAnnouncements(
  client: PolicyClient,
  q: AdminAnnouncementListParams = {},
): Promise<AnnouncementList> {
  return unwrap(
    client.api.GET('/api/v1/admin/announcements', {
      params: { query: compactQuery({ limit: ANNOUNCEMENTS_PAGE_SIZE, ...q }) },
    }),
  );
}

export async function createAnnouncement(
  client: PolicyClient,
  body: CreateAnnouncementBody,
): Promise<Announcement> {
  return (await unwrap(client.api.POST('/api/v1/admin/announcements', { body }))).announcement;
}

export async function updateAnnouncement(
  client: PolicyClient,
  id: string,
  body: UpdateAnnouncementBody,
): Promise<Announcement> {
  return (
    await unwrap(
      client.api.PATCH('/api/v1/admin/announcements/{id}', { params: { path: { id } }, body }),
    )
  ).announcement;
}

export async function toggleAnnouncement(client: PolicyClient, id: string): Promise<Announcement> {
  return (
    await unwrap(
      client.api.PATCH('/api/v1/admin/announcements/{id}/publish', { params: { path: { id } } }),
    )
  ).announcement;
}

export async function deleteAnnouncement(client: PolicyClient, id: string): Promise<void> {
  await unwrap(client.api.DELETE('/api/v1/admin/announcements/{id}', { params: { path: { id } } }));
}

/** Where an announcement is in its life, for the list's status column. */
export function announcementState(
  a: Pick<Announcement, 'isActive' | 'publishAt' | 'expiresAt'>,
  now = new Date(),
): 'draft' | 'scheduled' | 'live' | 'ended' {
  if (!a.isActive) return 'draft';
  if (a.expiresAt && new Date(a.expiresAt) <= now) return 'ended';
  if (a.publishAt && new Date(a.publishAt) > now) return 'scheduled';
  return 'live';
}

// ── AI providers (pa17) ────────────────────────────────────────────────

export function fetchAiProviders(client: PolicyClient): Promise<AiProviderList> {
  return unwrap(client.api.GET('/api/v1/admin/ai/providers'));
}

export async function fetchAiModels(client: PolicyClient): Promise<AiModel[]> {
  return (await unwrap(client.api.GET('/api/v1/admin/ai/models'))).models;
}

export async function setAiProviderEnabled(
  client: PolicyClient,
  slug: string,
  enabled: boolean,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/admin/ai/providers/{slug}', {
      params: { path: { slug } },
      body: { enabled },
    }),
  );
}

export function testAiProvider(client: PolicyClient, slug: string): Promise<AiProviderTest> {
  return unwrap(
    client.api.POST('/api/v1/admin/ai/providers/{slug}/test', { params: { path: { slug } } }),
  );
}

export async function setAiModelEnabled(
  client: PolicyClient,
  id: string,
  enabled: boolean,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/admin/ai/models/{id}', {
      params: { path: { id } },
      body: { enabled },
    }),
  );
}

/** Make a switched-on model its provider's default (the one tried first). */
export async function setAiModelDefault(client: PolicyClient, id: string): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/admin/ai/models/{id}/default', { params: { path: { id } } }),
  );
}

export function syncAiModels(client: PolicyClient): Promise<AiModelSync> {
  return unwrap(client.api.POST('/api/v1/admin/ai/models/sync'));
}

export const AI_STATUS: Readonly<
  Record<string, { label: string; tone: 'success' | 'warning' | 'destructive' | 'neutral' }>
> = {
  HEALTHY: { label: 'Healthy', tone: 'success' },
  DEGRADED: { label: 'Degraded', tone: 'warning' },
  ERROR: { label: 'Error', tone: 'destructive' },
  NO_KEY: { label: 'No key', tone: 'neutral' },
  GATEWAY_UNCONFIGURED: { label: 'Gateway not set up', tone: 'neutral' },
};
