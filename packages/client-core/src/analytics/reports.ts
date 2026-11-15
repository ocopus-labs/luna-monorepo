import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * Analytics phase C (analytics-brief §6.3–6.5, §11): the reports hub, the
 * report builder and the home's multi-outlet strip. Every figure is a server
 * aggregate; exports are server files (the client never builds a CSV from
 * state). Paths below are same-origin, for `<a href download>` links.
 */

export type ReportHubData = Schema<'ReportHubResponseDto'>;
export type ReportItemRow = Schema<'ReportItemRowDto'>;
export type ReportCategoryRow = Schema<'ReportCategoryRowDto'>;
export type ReportPaymentMethodRow = Schema<'ReportPaymentMethodRowDto'>;
export type ReportSourceRow = Schema<'ReportSourceRowDto'>;
export type ReportDimensionsData = Schema<'ReportDimensionsResponseDto'>;
export type ReportDimension = Schema<'ReportDimensionDto'>;
export type ReportMetric = Schema<'ReportMetricDto'>;
export type ReportResult = Schema<'ReportResultDto'>;
export type ReportColumn = Schema<'ReportColumnDto'>;
export type ReportRow = Schema<'ReportRowDto'>;
export type ReportQuery = Schema<'ReportQueryDto'>;
export type ReportFilters = Schema<'ReportFilterDto'>;
export type SavedReport = Schema<'SavedReportDto'>;
export type OutletsToday = Schema<'OutletsTodayResponseDto'>;
export type OutletToday = Schema<'OutletTodayDto'>;
export type DayCloseData = Schema<'DayCloseResponseDto'>;
export type DayCloseDrawer = Schema<'DayCloseDrawerDto'>;
export type DayCloseTaxRate = Schema<'DayCloseTaxRateDto'>;

/** The builder's dimension limit (an17) and the server's row cap. */
export const REPORT_MAX_DIMENSIONS = 2;

export const reportKeys = {
  hub: (businessId: string, from: string, to: string) =>
    ['biz', businessId, 'analytics', 'report', from, to] as const,
  dayClose: (businessId: string, date: string) =>
    ['biz', businessId, 'analytics', 'day-close', date] as const,
  dimensions: (businessId: string) =>
    ['biz', businessId, 'analytics', 'reports', 'dimensions'] as const,
  saved: (businessId: string) => ['biz', businessId, 'analytics', 'reports', 'saved'] as const,
  result: (businessId: string, query: ReportQuery) =>
    ['biz', businessId, 'analytics', 'reports', 'result', JSON.stringify(query)] as const,
  /** Account-level: not under a business, released with the session. */
  outletsToday: () => ['account', 'outlets', 'today'] as const,
} as const;

const biz = (businessId: string) => ({ businessId });
const enc = encodeURIComponent;

export async function fetchReport(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
): Promise<ReportHubData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/report', {
      params: { path: biz(businessId), query: { from, to } },
    }),
  );
}

/**
 * CQ-21: the day close ("Z report") for one business day (MANAGER and
 * above; STAFF and ACCOUNTANT get a 403). Every figure is the server's.
 */
export async function fetchDayClose(
  client: PolicyClient,
  businessId: string,
  date: string,
): Promise<DayCloseData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/day-close', {
      params: { path: biz(businessId), query: { date } },
    }),
  );
}

/** Same-origin path of the report CSV (revenue roles; ACCOUNTANT: summary only). */
export function reportExportPath(businessId: string, from: string, to: string): string {
  const q = new URLSearchParams({ from, to });
  return `/api/v1/business/${enc(businessId)}/analytics/report/export?${q.toString()}`;
}

/** Same-origin path of the sales register CSV (`orders/export`, MANAGER+ and ACCOUNTANT). */
export function salesExportPath(businessId: string, from: string, to: string): string {
  const q = new URLSearchParams({ from, to });
  return `/api/v1/business/${enc(businessId)}/orders/export?${q.toString()}`;
}

// ── Builder ──────────────────────────────────────────────────────────────

export async function fetchReportDimensions(
  client: PolicyClient,
  businessId: string,
): Promise<ReportDimensionsData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/reports/dimensions', {
      params: { path: biz(businessId) },
    }),
  );
}

export async function runReport(
  client: PolicyClient,
  businessId: string,
  query: ReportQuery,
): Promise<ReportResult> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/analytics/reports/query', {
      params: { path: biz(businessId) },
      body: query,
    }),
  );
  return res.result;
}

/** The shown result as a CSV file from the server (an17 Export). */
export async function exportReportResult(
  client: PolicyClient,
  businessId: string,
  query: ReportQuery,
): Promise<Blob> {
  const result = await client.api.POST(
    '/api/v1/business/{businessId}/analytics/reports/query/export',
    { params: { path: biz(businessId) }, body: query, parseAs: 'blob' },
  );
  return (await unwrap(result as never)) as Blob;
}

export async function fetchSavedReports(
  client: PolicyClient,
  businessId: string,
): Promise<SavedReport[]> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/reports/saved', {
      params: { path: biz(businessId) },
    }),
  );
  return res.reports;
}

export async function saveReport(
  client: PolicyClient,
  businessId: string,
  input: { name: string; isShared: boolean; config: ReportQuery },
): Promise<SavedReport> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/analytics/reports/saved', {
      params: { path: biz(businessId) },
      body: input,
    }),
  );
  return res.report;
}

export async function deleteSavedReport(
  client: PolicyClient,
  businessId: string,
  reportId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/analytics/reports/saved/{reportId}', {
      params: { path: { businessId, reportId } },
    }),
  );
}

/**
 * A saved report's stored config as a query for the builder's form: only
 * the keys the builder knows, so an old config can't smuggle anything in
 * (the server validates it again on every run).
 */
export function savedReportQuery(report: Pick<SavedReport, 'config'>): ReportQuery {
  const c = report.config as Partial<ReportQuery> & { filters?: Record<string, unknown> };
  const f = c.filters ?? {};
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const filters: ReportFilters = {
    from: str(f.from) ?? str(f.startDate)?.slice(0, 10),
    to: str(f.to) ?? str(f.endDate)?.slice(0, 10),
    staffId: str(f.staffId),
    category: str(f.category),
    paymentMethod: str(f.paymentMethod) as ReportFilters['paymentMethod'],
    orderSource: str(f.orderSource) as ReportFilters['orderSource'],
    orderStatus: str(f.orderStatus) as ReportFilters['orderStatus'],
  };
  for (const k of Object.keys(filters) as (keyof ReportFilters)[]) {
    if (filters[k] === undefined) delete filters[k];
  }
  return {
    dimensions: Array.isArray(c.dimensions)
      ? c.dimensions.filter((d) => typeof d === 'string')
      : [],
    metrics: Array.isArray(c.metrics) ? c.metrics.filter((m) => typeof m === 'string') : [],
    filters,
    ...(Array.isArray(c.sortBy) ? { sortBy: c.sortBy.filter((s) => typeof s === 'string') } : {}),
  };
}

// ── The home's multi-outlet strip (an08) ─────────────────────────────────

export async function fetchOutletsToday(client: PolicyClient): Promise<OutletsToday> {
  return unwrap(client.api.GET('/api/v1/account/outlets/today', {}));
}
