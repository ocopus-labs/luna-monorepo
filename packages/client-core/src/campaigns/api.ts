import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * Campaigns and segments (customers-brief §5.6-5.8). Every count is a server
 * figure from recipient rows; schedules are business-time wall clocks. No
 * contact detail ever appears in these shapes beyond masked previews.
 */

export type CampaignView = Schema<'CampaignViewDto'>;
export type CampaignFigures = Schema<'CampaignFiguresDto'>;
export type CampaignList = Schema<'CampaignListResponseDto'>;
export type CampaignDetail = Schema<'CampaignDetailResponseDto'>;
export type CampaignAudience = Schema<'CampaignAudienceResponseDto'>;
export type CampaignSendResult = Schema<'CampaignSendResponseDto'>;
export type CampaignSettings = Schema<'CampaignSettingsResponseDto'>;
export type CampaignSettingsInput = Schema<'UpdateCampaignSettingsDto'>;
export type CampaignInput = Schema<'CreateCampaignDto'>;
export type RenderedCampaign = Schema<'RenderedCampaignResponseDto'>;
export type SegmentView = Schema<'SegmentViewDto'>;
export type SegmentRules = Schema<'SegmentRulesDto'>;
export type SegmentPreview = Schema<'SegmentPreviewResponseDto'>;
export type UnsubscribeView = Schema<'UnsubscribeViewDto'>;
export type UnsubscribeResult = Schema<'UnsubscribeResultDto'>;
export type RenderCampaignInput = Schema<'RenderCampaignDto'>;
export type SendCampaignInput = Schema<'SendCampaignDto'>;
export type CampaignTestSent = Schema<'CampaignTestSendResponseDto'>;
export type SegmentInput = Schema<'CreateSegmentDto'>;

export const campaignKeys = {
  all: (businessId: string) => ['biz', businessId, 'campaigns'] as const,
  list: (businessId: string) => ['biz', businessId, 'campaigns', 'list'] as const,
  detail: (businessId: string, id: string) =>
    ['biz', businessId, 'campaigns', 'detail', id] as const,
  audience: (businessId: string, segmentId: string | null) =>
    ['biz', businessId, 'campaigns', 'audience', segmentId ?? 'all'] as const,
  settings: (businessId: string) => ['biz', businessId, 'campaigns', 'settings'] as const,
  segments: (businessId: string) => ['biz', businessId, 'campaigns', 'segments'] as const,
  segmentPreview: (businessId: string, rules: string) =>
    ['biz', businessId, 'campaigns', 'segment-preview', rules] as const,
} as const;

/** Any campaign or segment write → everything under `campaigns`. */
export async function invalidateCampaigns(
  queryClient: QueryClient,
  businessId: string,
): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: campaignKeys.all(businessId) });
}

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const one = (businessId: string, id: string) => ({ params: { path: { businessId, id } } });

export async function fetchCampaigns(
  client: PolicyClient,
  businessId: string,
): Promise<CampaignList> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/campaigns', biz(businessId)));
}

export async function fetchCampaign(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<CampaignDetail> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/campaigns/{id}', one(businessId, id)),
  );
}

export async function createCampaign(
  client: PolicyClient,
  businessId: string,
  body: CampaignInput,
): Promise<CampaignDetail> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/campaigns', { ...biz(businessId), body }),
  );
}

export async function fetchCampaignAudience(
  client: PolicyClient,
  businessId: string,
  segmentId: string | null,
): Promise<CampaignAudience> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/campaigns/audience', {
      ...biz(businessId),
      body: segmentId ? { segmentId } : {},
    }),
  );
}

export async function renderCampaign(
  client: PolicyClient,
  businessId: string,
  body: RenderCampaignInput,
): Promise<RenderedCampaign> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/campaigns/render', { ...biz(businessId), body }),
  );
}

/** Send now (no `sendAt`) or schedule at a business-time `YYYY-MM-DDTHH:mm`. */
export async function sendCampaign(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: SendCampaignInput,
): Promise<CampaignSendResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/campaigns/{id}/send', {
      ...one(businessId, id),
      body,
    }),
  );
}

export async function sendCampaignTest(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<CampaignTestSent> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/campaigns/{id}/test', one(businessId, id)),
  );
}

export async function unscheduleCampaign(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<CampaignDetail> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/campaigns/{id}/unschedule', one(businessId, id)),
  );
}

export async function resumeCampaign(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<CampaignDetail> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/campaigns/{id}/resume', one(businessId, id)),
  );
}

export async function cancelCampaign(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<CampaignDetail> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/campaigns/{id}/cancel', one(businessId, id)),
  );
}

export async function deleteCampaign(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/campaigns/{id}', one(businessId, id)),
  );
}

export async function fetchCampaignSettings(
  client: PolicyClient,
  businessId: string,
): Promise<CampaignSettings> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/campaigns/settings', biz(businessId)),
  );
}

export async function updateCampaignSettings(
  client: PolicyClient,
  businessId: string,
  body: CampaignSettingsInput,
): Promise<CampaignSettings> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/campaigns/settings', {
      ...biz(businessId),
      body,
    }),
  );
}

export async function fetchSegments(
  client: PolicyClient,
  businessId: string,
): Promise<SegmentView[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/customers/segments', biz(businessId)),
  );
  return r.segments;
}

export async function previewSegment(
  client: PolicyClient,
  businessId: string,
  rules: SegmentRules,
): Promise<SegmentPreview> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/customers/segments/preview', {
      ...biz(businessId),
      body: { rules },
    }),
  );
}

export async function createSegment(
  client: PolicyClient,
  businessId: string,
  body: SegmentInput,
): Promise<SegmentView> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/customers/segments', {
      ...biz(businessId),
      body,
    }),
  );
  return r.segment;
}

export async function refreshSegment(
  client: PolicyClient,
  businessId: string,
  segmentId: string,
): Promise<SegmentView> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/customers/segments/{segmentId}/refresh', {
      params: { path: { businessId, segmentId } },
    }),
  );
  return r.segment;
}

export async function deleteSegment(
  client: PolicyClient,
  businessId: string,
  segmentId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/customers/segments/{segmentId}', {
      params: { path: { businessId, segmentId } },
    }),
  );
}

/** The public unsubscribe page: anonymous, the token is the credential. */
export async function fetchUnsubscribe(
  client: PolicyClient,
  token: string,
): Promise<UnsubscribeView> {
  return unwrap(
    client.api.GET('/api/v1/public/unsubscribe/{token}', { params: { path: { token } } }),
  );
}

export async function confirmUnsubscribe(
  client: PolicyClient,
  token: string,
): Promise<UnsubscribeResult> {
  return unwrap(
    client.api.POST('/api/v1/public/unsubscribe/{token}', { params: { path: { token } } }),
  );
}
