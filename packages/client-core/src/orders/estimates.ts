import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * RX-70: estimates / quotations (Orders › Estimates). The list, one
 * estimate, the editor's live pricing (the till's own engine on the
 * server), saving, moving it on (sent, accepted, declined), sharing (a
 * public `/e/<token>` link and the share text), the PDF, and converting to
 * an order (a preview of each line then and now first). Every figure is the
 * server's. Online only; class C (customer names, never kept on a device).
 */

export type Estimate = Schema<'EstimateDetailDto'>;
export type EstimateSummary = Schema<'EstimateSummaryDto'>;
export type EstimateList = Schema<'EstimateListResponseDto'>;
export type EstimateLine = Schema<'EstimateLineDto'>;
export type EstimateTotals = Schema<'EstimateTotalsDto'>;
export type EstimateLineInput = Schema<'EstimateLineInputDto'>;
export type CreateEstimateInput = Schema<'CreateEstimateDto'>;
export type UpdateEstimateInput = Schema<'UpdateEstimateDto'>;
export type PriceEstimateInput = Schema<'PriceEstimateDto'>;
export type EstimatePrice = Schema<'EstimatePriceResponseDto'>;
export type EstimateShare = Schema<'EstimateShareResponseDto'>;
export type EstimateConvertPreview = Schema<'EstimateConvertPreviewDto'>;
export type EstimateConvertLine = Schema<'EstimateConvertLineDto'>;
export type EstimateConvertInput = Schema<'ConvertEstimateDto'>;
export type EstimateConvertResult = Schema<'EstimateConvertResponseDto'>;
export type EstimateSettings = Schema<'EstimateSettingsResponseDto'>;
export type UpdateEstimateSettingsInput = Schema<'UpdateEstimateSettingsDto'>;
export type EstimateManualStatus = Schema<'EstimateStatusDto'>['status'];
export type PublicEstimate = Schema<'PublicEstimateDto'>;

export interface EstimateListFilters {
  readonly status?: EstimateSummary['status'];
  readonly customerId?: string;
  readonly orderId?: string;
  readonly expiry?: 'expiring' | 'expired';
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
}

/** The business an estimates call is for, and the estimate when there is one. */
export interface EstimateRef {
  readonly businessId: string;
  readonly estimateId: string;
}

export const estimateKeys = {
  all: (businessId: string) => ['biz', businessId, 'estimates'] as const,
  list: (businessId: string, filters: EstimateListFilters = {}) =>
    ['biz', businessId, 'estimates', 'list', filters] as const,
  detail: (ref: EstimateRef) =>
    ['biz', ref.businessId, 'estimates', 'detail', ref.estimateId] as const,
  settings: (businessId: string) => ['biz', businessId, 'estimates', 'settings'] as const,
  convert: (ref: EstimateRef) =>
    ['biz', ref.businessId, 'estimates', 'convert', ref.estimateId] as const,
} as const;

const LIST = '/api/v1/business/{businessId}/estimates';
const ONE = '/api/v1/business/{businessId}/estimates/{estimateId}';

const bizPath = (businessId: string) => ({ params: { path: { businessId } } });
const onePath = (ref: EstimateRef) => ({
  params: { path: { businessId: ref.businessId, estimateId: ref.estimateId } },
});

const isSet = (v: unknown): v is string | number =>
  (typeof v === 'string' && v !== '') || typeof v === 'number';

/** Only the filters that are set go on the query string. */
function listQuery(filters: EstimateListFilters): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(filters)) {
    if (isSet(v)) out[k] = v;
  }
  return out;
}

export async function fetchEstimates(
  client: PolicyClient,
  businessId: string,
  filters: EstimateListFilters = {},
): Promise<EstimateList> {
  return unwrap(
    client.api.GET(LIST, {
      params: { path: { businessId }, query: listQuery(filters) },
    }),
  );
}

type EstimateResponse = Promise<{
  data?: { estimate: Estimate };
  error?: unknown;
  response: Response;
}>;

const estimateOf = async (call: EstimateResponse): Promise<Estimate> =>
  (await unwrap(call)).estimate;

export const fetchEstimate = (client: PolicyClient, ref: EstimateRef): Promise<Estimate> =>
  estimateOf(client.api.GET(ONE, onePath(ref)));

export const priceEstimate = (
  client: PolicyClient,
  businessId: string,
  body: PriceEstimateInput,
): Promise<EstimatePrice> =>
  unwrap(client.api.POST(`${LIST}/price` as const, { ...bizPath(businessId), body }));

export const createEstimate = (
  client: PolicyClient,
  businessId: string,
  body: CreateEstimateInput,
): Promise<Estimate> => estimateOf(client.api.POST(LIST, { ...bizPath(businessId), body }));

export const updateEstimate = (
  client: PolicyClient,
  ref: EstimateRef,
  body: UpdateEstimateInput,
): Promise<Estimate> => estimateOf(client.api.PATCH(ONE, { ...onePath(ref), body }));

export const setEstimateStatus = (
  client: PolicyClient,
  ref: EstimateRef,
  status: EstimateManualStatus,
): Promise<Estimate> =>
  estimateOf(client.api.POST(`${ONE}/status` as const, { ...onePath(ref), body: { status } }));

/** A new public link (the previous one stops working) and the share text. */
export const shareEstimate = (client: PolicyClient, ref: EstimateRef): Promise<EstimateShare> =>
  unwrap(client.api.POST(`${ONE}/share` as const, onePath(ref)));

export async function fetchEstimatePdf(client: PolicyClient, ref: EstimateRef): Promise<Blob> {
  const res = await client.api.GET(`${ONE}/pdf` as const, { ...onePath(ref), parseAs: 'blob' });
  return (await unwrap(res as never)) as Blob;
}

export const previewEstimateConversion = (
  client: PolicyClient,
  ref: EstimateRef,
): Promise<EstimateConvertPreview> =>
  unwrap(client.api.POST(`${ONE}/convert/preview` as const, onePath(ref)));

/**
 * Convert to an order at the total the preview showed: 409
 * `ESTIMATE_REPRICED` when today's prices moved meanwhile (preview again),
 * `ESTIMATE_MANUAL_LINES` when typed lines would be left off without
 * `dropManualLines`, `ITEM_OUT_OF_STOCK` (resend with `stockOverride`).
 */
export const convertEstimate = (
  client: PolicyClient,
  ref: EstimateRef,
  body: EstimateConvertInput,
): Promise<EstimateConvertResult> =>
  unwrap(client.api.POST(`${ONE}/convert` as const, { ...onePath(ref), body }));

export const deleteEstimate = (
  client: PolicyClient,
  ref: EstimateRef,
): Promise<{ deleted: boolean }> => unwrap(client.api.DELETE(ONE, onePath(ref)));

export const fetchEstimateSettings = (
  client: PolicyClient,
  businessId: string,
): Promise<EstimateSettings> =>
  unwrap(client.api.GET(`${LIST}/settings` as const, bizPath(businessId)));

export const updateEstimateSettings = (
  client: PolicyClient,
  businessId: string,
  body: UpdateEstimateSettingsInput,
): Promise<EstimateSettings> =>
  unwrap(client.api.PUT(`${LIST}/settings` as const, { ...bizPath(businessId), body }));

/** The public estimate behind a share link (no session; the guest host). */
export const fetchPublicEstimate = (client: PolicyClient, token: string): Promise<PublicEstimate> =>
  unwrap(client.api.GET('/api/v1/public/estimate/{token}', { params: { path: { token } } }));

export function invalidateEstimates(queryClient: QueryClient, businessId: string): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: estimateKeys.all(businessId) });
}
