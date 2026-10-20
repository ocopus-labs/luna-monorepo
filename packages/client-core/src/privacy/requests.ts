import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import { compactQuery, type AdminListParams } from '../admin/list';

/**
 * Data-subject requests (compliance PR-4): the public request form, Luna's
 * admin queue and legal hold, each business's queue of its guests'
 * requests, and the staff data export (an emailed ZIP link). Deadlines come
 * from the server (`dsrClock` in `@ocopus/domain`); screens only show them.
 */

export type PrivacyRequestRow = Schema<'PrivacyRequestRowDto'>;
export type PrivacyRequestList = Schema<'PrivacyRequestListDto'>;
export type PrivacyRequestDetail = Schema<'PrivacyRequestDetailDto'>;
export type UpdatePrivacyRequestBody = Schema<'UpdatePrivacyRequestDto'>;
export type CreateLoggedPrivacyRequestBody = Schema<'CreateLoggedPrivacyRequestDto'>;
export type CreatePrivacyRequestBody = Schema<'CreatePrivacyRequestDto'>;
export type PrivacyRequestSubmitted = Schema<'PrivacyRequestSubmittedDto'>;
export type PrivacyRequestVerified = Schema<'PrivacyRequestVerifiedDto'>;
export type SetLegalHoldBody = Schema<'SetLegalHoldDto'>;
export type LegalHoldResult = Schema<'LegalHoldResponseDto'>;
export type DataExportJob = Schema<'DataExportJobDto'>;

export type PrivacyRequestListParams = AdminListParams<'/api/v1/admin/privacy-requests'>;
export type BusinessPrivacyRequestListParams =
  AdminListParams<'/api/v1/business/{businessId}/privacy-requests'>;

export const PRIVACY_REQUEST_PAGE_SIZE = 25;

export const privacyRequestKeys = {
  all: ['privacy-requests'] as const,
  adminList: (q: object) => ['privacy-requests', 'admin', 'list', q] as const,
  adminDetail: (id: string) => ['privacy-requests', 'admin', 'detail', id] as const,
  businessList: (businessId: string, q: object) =>
    ['privacy-requests', 'business', businessId, 'list', q] as const,
  businessDetail: (businessId: string, id: string) =>
    ['privacy-requests', 'business', businessId, 'detail', id] as const,
  accountExport: ['account', 'data-export'] as const,
} as const;

// ── Public form ─────────────────────────────────────────────────────────

/** Send the form; the API emails a 6-digit code to confirm the address. */
export function submitPrivacyRequest(
  client: PolicyClient,
  body: CreatePrivacyRequestBody,
): Promise<PrivacyRequestSubmitted> {
  return unwrap(client.api.POST('/api/v1/privacy/requests', { body }));
}

/** Confirm the code: the request opens, is routed, and its clock starts. */
export function verifyPrivacyRequest(
  client: PolicyClient,
  id: string,
  code: string,
): Promise<PrivacyRequestVerified> {
  return unwrap(
    client.api.POST('/api/v1/privacy/requests/{id}/verify', {
      params: { path: { id } },
      body: { code },
    }),
  );
}

// ── Admin queue ─────────────────────────────────────────────────────────

export function fetchPrivacyRequests(
  client: PolicyClient,
  q: PrivacyRequestListParams,
): Promise<PrivacyRequestList> {
  return unwrap(
    client.api.GET('/api/v1/admin/privacy-requests', {
      params: { query: compactQuery({ limit: PRIVACY_REQUEST_PAGE_SIZE, ...q }) },
    }),
  );
}

export async function fetchPrivacyRequest(
  client: PolicyClient,
  id: string,
): Promise<PrivacyRequestDetail> {
  const r = await unwrap(
    client.api.GET('/api/v1/admin/privacy-requests/{id}', { params: { path: { id } } }),
  );
  return r.request;
}

export async function logPrivacyRequest(
  client: PolicyClient,
  body: CreateLoggedPrivacyRequestBody,
): Promise<PrivacyRequestDetail> {
  const r = await unwrap(client.api.POST('/api/v1/admin/privacy-requests', { body }));
  return r.request;
}

export async function updatePrivacyRequest(
  client: PolicyClient,
  id: string,
  body: UpdatePrivacyRequestBody,
): Promise<PrivacyRequestDetail> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/admin/privacy-requests/{id}', {
      params: { path: { id } },
      body,
    }),
  );
  return r.request;
}

/** Set (an ISO instant) or clear (null) a business's legal hold. Super admin. */
export function setBusinessLegalHold(
  client: PolicyClient,
  businessId: string,
  body: SetLegalHoldBody,
): Promise<LegalHoldResult> {
  return unwrap(
    client.api.PUT('/api/v1/admin/businesses/{id}/legal-hold', {
      params: { path: { id: businessId } },
      body,
    }),
  );
}

// ── A business's guest requests ─────────────────────────────────────────

export function fetchBusinessPrivacyRequests(
  client: PolicyClient,
  businessId: string,
  q: BusinessPrivacyRequestListParams,
): Promise<PrivacyRequestList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/privacy-requests', {
      params: {
        path: { businessId },
        query: compactQuery({ limit: PRIVACY_REQUEST_PAGE_SIZE, ...q }),
      },
    }),
  );
}

export async function fetchBusinessPrivacyRequest(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<PrivacyRequestDetail> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/privacy-requests/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return r.request;
}

export async function updateBusinessPrivacyRequest(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: UpdatePrivacyRequestBody,
): Promise<PrivacyRequestDetail> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/privacy-requests/{id}', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return r.request;
}

// ── Staff data export (v2) ──────────────────────────────────────────────

/** Start an export (or get the one being prepared); the link is emailed. */
export async function requestAccountExport(
  client: PolicyClient,
): Promise<{ job: DataExportJob; reused: boolean }> {
  const r = await unwrap(client.api.POST('/api/v1/users/me/export'));
  return { job: r.job, reused: r.reused };
}

export async function fetchAccountExport(client: PolicyClient): Promise<DataExportJob | null> {
  const r = await unwrap(client.api.GET('/api/v1/users/me/export'));
  return r.job ?? null;
}

/**
 * The ZIP behind an emailed link, for the signed-in owner of the export. The
 * token goes in the POST body: a URL (query or path) ends up in logs.
 */
export async function downloadAccountExport(
  client: PolicyClient,
  id: string,
  token: string,
): Promise<Blob> {
  const blob = await unwrap(
    client.api.POST('/api/v1/users/me/export/{id}/download', {
      params: { path: { id } },
      body: { token },
      parseAs: 'blob',
    }),
  );
  return blob as unknown as Blob;
}

/** "12 days left", "3 days overdue", "Due today": a request's distance from its deadline. */
export function daysRemainingLabel(days: number | null | undefined): string {
  if (days == null) return '—';
  if (days === 0) return 'Due today';
  if (days < 0) return `${-days} ${days === -1 ? 'day' : 'days'} overdue`;
  return `${days} ${days === 1 ? 'day' : 'days'} left`;
}
