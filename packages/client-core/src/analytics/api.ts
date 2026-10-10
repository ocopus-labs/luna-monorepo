import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * Analytics phase A: the business home (analytics-brief §6.1, §7.2). `home`
 * is every member's and carries no money; `overview` is the money, for
 * revenue roles only (the page never requests it for STAFF). Every figure is
 * a server aggregate; the web never sums or subtracts money.
 */

export type HomeData = Schema<'HomeResponseDto'>;
export type HomeLive = Schema<'HomeLiveDto'>;
export type HomeHourBucket = Schema<'HomeHourDto'>;
export type HomeRecentOrder = Schema<'HomeRecentOrderDto'>;
export type HomeComparison = Schema<'AnalyticsComparisonDto'>;
export type OverviewData = Schema<'AnalyticsOverviewResponseDto'>;
export type OverviewHour = Schema<'OverviewHourDto'>;
export type AnalyticsChange = Schema<'AnalyticsChangeDto'>;
export type SalesData = Schema<'AnalyticsSalesResponseDto'>;
export type TrendData = Schema<'AnalyticsTrendResponseDto'>;
export type TrendPoint = Schema<'TrendPointDto'>;
export type BreakdownData = Schema<'AnalyticsBreakdownResponseDto'>;
export type BreakdownRow = Schema<'BreakdownRowDto'>;
export type HeatmapData = Schema<'AnalyticsHeatmapResponseDto'>;
export type BreakdownBy = BreakdownData['by'];
export type CompareMode = 'prev' | 'week';

/** Query keys under `biz:<id>:analytics…`, released with the business. */
export const analyticsKeys = {
  all: (businessId: string) => ['biz', businessId, 'analytics'] as const,
  home: (businessId: string, from: string, to: string) =>
    ['biz', businessId, 'analytics', 'home', from, to] as const,
  overview: (businessId: string, from: string, to: string) =>
    ['biz', businessId, 'analytics', 'overview', from, to] as const,
  sales: (businessId: string, from: string, to: string, compare: CompareMode | null) =>
    ['biz', businessId, 'analytics', 'sales', from, to, compare ?? 'auto'] as const,
  trend: (businessId: string, from: string, to: string, compare: CompareMode | null) =>
    ['biz', businessId, 'analytics', 'trend', from, to, compare ?? 'auto'] as const,
  breakdown: (
    businessId: string,
    by: BreakdownBy,
    from: string,
    to: string,
    sort: 'quantity' | 'value' | null = null,
    limit: number | null = null,
  ) =>
    [
      'biz',
      businessId,
      'analytics',
      'breakdown',
      by,
      from,
      to,
      sort ?? 'default',
      limit ?? 'default',
    ] as const,
  heatmap: (businessId: string, from: string, to: string) =>
    ['biz', businessId, 'analytics', 'heatmap', from, to] as const,
} as const;

const biz = (businessId: string) => ({ businessId });

export async function fetchHome(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
): Promise<HomeData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/home', {
      params: { path: biz(businessId), query: { from, to } },
    }),
  );
}

export async function fetchOverview(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
): Promise<OverviewData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/overview', {
      params: { path: biz(businessId), query: { from, to } },
    }),
  );
}

// ── Analytics phase B: the analytics page (an09–an12), MANAGER and above ──

const withCompare = (from: string, to: string, compare: CompareMode | null) =>
  compare ? { from, to, compare } : { from, to };

export async function fetchSales(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
  compare: CompareMode | null = null,
): Promise<SalesData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/sales', {
      params: { path: biz(businessId), query: withCompare(from, to, compare) },
    }),
  );
}

export async function fetchTrend(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
  compare: CompareMode | null = null,
): Promise<TrendData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/trend', {
      params: { path: biz(businessId), query: withCompare(from, to, compare) },
    }),
  );
}

export async function fetchBreakdown(
  client: PolicyClient,
  businessId: string,
  by: BreakdownBy,
  from: string,
  to: string,
  options: { limit?: number; sort?: 'quantity' | 'value' | null } = {},
): Promise<BreakdownData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/breakdown', {
      params: {
        path: biz(businessId),
        query: {
          by,
          from,
          to,
          ...(options.limit ? { limit: String(options.limit) } : {}),
          ...(options.sort ? { sort: options.sort } : {}),
        },
      },
    }),
  );
}

export async function fetchHeatmap(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
): Promise<HeatmapData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/heatmap', {
      params: { path: biz(businessId), query: { from, to } },
    }),
  );
}
