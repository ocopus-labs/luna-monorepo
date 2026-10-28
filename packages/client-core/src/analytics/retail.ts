import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * RX-46 retail reports (Reports › Retail): size curve, sell-through, stock
 * ageing, ABC, stock valuation and GMROI for one outlet. MANAGER+ and
 * ACCOUNTANT only (pages never request them for STAFF). Every figure is the
 * server's; screens show one currency at a time and never add money.
 */

export type RetailOptionsData = Schema<'RetailOptionsResponseDto'>;
export type RetailValuationData = Schema<'RetailValuationResponseDto'>;
export type RetailValuationRow = Schema<'RetailValuationRowDto'>;
export type RetailAgeingData = Schema<'RetailAgeingResponseDto'>;
export type RetailAgeingRow = Schema<'RetailAgeingRowDto'>;
export type RetailSellThroughData = Schema<'RetailSellThroughResponseDto'>;
export type RetailSellThroughRow = Schema<'RetailSellThroughRowDto'>;
export type RetailGmroiData = Schema<'RetailGmroiResponseDto'>;
export type RetailGmroiRow = Schema<'RetailGmroiRowDto'>;
export type RetailAbcData = Schema<'RetailAbcResponseDto'>;
export type RetailAbcRow = Schema<'RetailAbcRowDto'>;
export type RetailSizeCurveData = Schema<'RetailSizeCurveResponseDto'>;
export type RetailSizeRow = Schema<'RetailSizeRowDto'>;

export const RETAIL_REPORTS = [
  'sell-through',
  'size-curve',
  'ageing',
  'abc',
  'valuation',
  'gmroi',
] as const;
export type RetailReportId = (typeof RETAIL_REPORTS)[number];
export type RetailGrouping = 'category' | 'style' | 'variant';

/** Every filter a retail report takes (absent = the report's default). */
export interface RetailParams {
  from?: string;
  to?: string;
  by?: RetailGrouping;
  category?: string;
  collection?: string;
  item?: string;
  axis?: string;
  edges?: string;
  measure?: 'revenue' | 'margin';
  a?: string;
  b?: string;
}

const KEYS: readonly (keyof RetailParams)[] = [
  'from',
  'to',
  'by',
  'category',
  'collection',
  'item',
  'axis',
  'edges',
  'measure',
  'a',
  'b',
];

/** Only the filters that are set, in a fixed order (stable keys and URLs). */
export function retailQuery(p: RetailParams): RetailParams {
  const out: Record<string, string> = {};
  for (const k of KEYS) {
    const v = p[k];
    if (isSet(v)) out[k] = String(v);
  }
  return out as RetailParams;
}

/** A filter that is set: not absent, null or empty. */
const isSet = (v: RetailParams[keyof RetailParams] | null): v is string => v != null && v !== '';

export const retailKeys = {
  all: (businessId: string) => ['biz', businessId, 'analytics', 'retail'] as const,
  options: (businessId: string) => ['biz', businessId, 'analytics', 'retail', 'options'] as const,
  report: (businessId: string, report: RetailReportId, p: RetailParams) =>
    [
      'biz',
      businessId,
      'analytics',
      'retail',
      report,
      ...KEYS.map((k) => retailQuery(p)[k] ?? ''),
    ] as const,
} as const;

const path = (businessId: string) => ({ businessId });

export async function fetchRetailOptions(
  client: PolicyClient,
  businessId: string,
): Promise<RetailOptionsData> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/analytics/retail/options', {
      params: { path: path(businessId) },
    }),
  );
}

/** A report request: the outlet and the filters that are set. */
const reportInit = ({ businessId, p }: { businessId: string; p: RetailParams }) => ({
  params: { path: path(businessId), query: retailQuery(p) },
});

const REPORTS = '/api/v1/business/{businessId}/analytics/retail';

export const fetchRetailValuation = async (
  client: PolicyClient,
  businessId: string,
  p: RetailParams,
): Promise<RetailValuationData> =>
  unwrap(client.api.GET(`${REPORTS}/valuation` as const, reportInit({ businessId, p })));

export const fetchRetailAgeing = async (
  client: PolicyClient,
  businessId: string,
  p: RetailParams,
): Promise<RetailAgeingData> =>
  unwrap(client.api.GET(`${REPORTS}/ageing` as const, reportInit({ businessId, p })));

export const fetchRetailSellThrough = async (
  client: PolicyClient,
  businessId: string,
  p: RetailParams,
): Promise<RetailSellThroughData> =>
  unwrap(client.api.GET(`${REPORTS}/sell-through` as const, reportInit({ businessId, p })));

export const fetchRetailGmroi = async (
  client: PolicyClient,
  businessId: string,
  p: RetailParams,
): Promise<RetailGmroiData> =>
  unwrap(client.api.GET(`${REPORTS}/gmroi` as const, reportInit({ businessId, p })));

export const fetchRetailAbc = async (
  client: PolicyClient,
  businessId: string,
  p: RetailParams,
): Promise<RetailAbcData> =>
  unwrap(client.api.GET(`${REPORTS}/abc` as const, reportInit({ businessId, p })));

export const fetchRetailSizeCurve = async (
  client: PolicyClient,
  businessId: string,
  p: RetailParams,
): Promise<RetailSizeCurveData> =>
  unwrap(client.api.GET(`${REPORTS}/size-curve` as const, reportInit({ businessId, p })));

/** Same-origin path of one retail report as CSV (every row; audited). */
export function retailExportPath(
  businessId: string,
  report: RetailReportId,
  p: RetailParams,
): string {
  const q = new URLSearchParams({ report, ...(retailQuery(p) as Record<string, string>) });
  return `/api/v1/business/${encodeURIComponent(businessId)}/analytics/retail/export?${q.toString()}`;
}
