import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import { compactQuery, type AdminListParams } from './list';

/**
 * The breach register and audit-log integrity checks (compliance PR-6,
 * docs/compliance/incident-runbook.md). SUPER_ADMIN routes. Clocks come
 * from the server (`incidentClocks` in `@ocopus/domain`); the screen only
 * counts down to their `dueAt`.
 */

export type SecurityIncidentRow = Schema<'SecurityIncidentRowDto'>;
export type SecurityIncidentList = Schema<'SecurityIncidentListDto'>;
export type SecurityIncidentDetail = Schema<'SecurityIncidentDetailDto'>;
export type IncidentClockView = Schema<'IncidentClockDto'>;
export type CreateSecurityIncidentBody = Schema<'CreateSecurityIncidentDto'>;
export type UpdateSecurityIncidentBody = Schema<'UpdateSecurityIncidentDto'>;
export type TenantNoticeBody = Schema<'TenantNoticeDto'>;
export type TenantNoticePreview = Schema<'TenantNoticePreviewDto'>;
export type TenantNoticeResult = Schema<'TenantNoticeResultDto'>;
export type AuditChainReport = Schema<'AuditChainReportDto'>;

export type SecurityIncidentListParams = AdminListParams<'/api/v1/admin/security-incidents'>;

export const INCIDENT_PAGE_SIZE = 25;

export const incidentKeys = {
  all: ['admin', 'incidents'] as const,
  list: (q: object) => ['admin', 'incidents', 'list', q] as const,
  detail: (id: string) => ['admin', 'incidents', 'detail', id] as const,
} as const;

export function fetchSecurityIncidents(
  client: PolicyClient,
  q: SecurityIncidentListParams,
): Promise<SecurityIncidentList> {
  return unwrap(
    client.api.GET('/api/v1/admin/security-incidents', {
      params: { query: compactQuery({ limit: INCIDENT_PAGE_SIZE, ...q }) },
    }),
  );
}

export async function fetchSecurityIncident(
  client: PolicyClient,
  id: string,
): Promise<SecurityIncidentDetail> {
  const r = await unwrap(
    client.api.GET('/api/v1/admin/security-incidents/{id}', { params: { path: { id } } }),
  );
  return r.incident;
}

export async function createSecurityIncident(
  client: PolicyClient,
  body: CreateSecurityIncidentBody,
): Promise<SecurityIncidentDetail> {
  const r = await unwrap(client.api.POST('/api/v1/admin/security-incidents', { body }));
  return r.incident;
}

export async function updateSecurityIncident(
  client: PolicyClient,
  id: string,
  body: UpdateSecurityIncidentBody,
): Promise<SecurityIncidentDetail> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/admin/security-incidents/{id}', {
      params: { path: { id } },
      body,
    }),
  );
  return r.incident;
}

export function previewTenantNotice(
  client: PolicyClient,
  id: string,
  body: TenantNoticeBody,
): Promise<TenantNoticePreview> {
  return unwrap(
    client.api.POST('/api/v1/admin/security-incidents/{id}/tenant-notice/preview', {
      params: { path: { id } },
      body,
    }),
  );
}

export function sendTenantNotice(
  client: PolicyClient,
  id: string,
  body: TenantNoticeBody,
): Promise<TenantNoticeResult> {
  return unwrap(
    client.api.POST('/api/v1/admin/security-incidents/{id}/tenant-notice', {
      params: { path: { id } },
      body,
    }),
  );
}

export function verifyBusinessAuditChain(
  client: PolicyClient,
  businessId: string,
): Promise<AuditChainReport> {
  return unwrap(
    client.api.POST('/api/v1/admin/audit-chain/businesses/{id}/verify', {
      params: { path: { id: businessId } },
    }),
  );
}

export function verifyPlatformAuditChain(client: PolicyClient): Promise<AuditChainReport> {
  return unwrap(client.api.POST('/api/v1/admin/audit-chain/platform/verify'));
}

/** Why a chain broke, as people read it. */
export const AUDIT_CHAIN_BREAKS: Readonly<Record<string, string>> = {
  hash_mismatch: 'this entry was changed after it was sealed',
  prev_hash_mismatch: 'this entry doesn’t follow the one before it',
  sequence_gap: 'an entry before this one is missing',
  partial_seal: 'this entry’s seal is incomplete',
  head_mismatch: 'the newest entries are missing or the chain head was rewritten',
};

/** "2 h 05 m left", "40 m overdue": a clock's distance from now. */
export function clockDistance(dueAt: string, now: number): { text: string; overdue: boolean } {
  const ms = new Date(dueAt).getTime() - now;
  const overdue = ms < 0;
  const mins = Math.floor(Math.abs(ms) / 60_000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  const span =
    d > 0 ? `${d} d ${h} h` : h > 0 ? `${h} h ${String(m).padStart(2, '0')} m` : `${m} m`;
  return { text: overdue ? `${span} overdue` : `${span} left`, overdue };
}
