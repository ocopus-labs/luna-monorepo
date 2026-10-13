import { unwrap, type Schema } from '@ocopus/contract';
import {
  isLiveServiceRequest,
  type ServiceRequestSocketPayload,
  type ServiceRequestType,
} from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * Call staff from the table QR (restroiq-gaps-brief §2). The guest calls go
 * through the **customer** client (no session; the device id header rides
 * along), the staff calls through the staff client. Shapes come straight
 * from the contract: they are already plain (ids, enums, ISO strings).
 */

export type GuestCall = Schema<'GuestServiceRequestDto'>;
export type GuestCalls = Schema<'GuestServiceRequestsResponseDto'>;
export type GuestBill = Schema<'GuestBillDto'>;
export type ServiceCall = Schema<'StaffServiceRequestDto'>;
export type ServiceCalls = Schema<'StaffServiceRequestsResponseDto'>;

/** Which table the guest is at: the QR (`table` + `t`) or a table-QR order's tracker. */
export type GuestTableAuth =
  | { readonly table: string; readonly t?: string | null }
  | { readonly trackingToken: string };

export const serviceRequestsKeys = {
  /** The floor's live calls (toast, floor badges, POS sheet share it). */
  staff: (businessId: string) => ['biz', businessId, 'service-requests'] as const,
  guest: (slug: string, where: string) => ['store', slug, 'service-requests', where] as const,
};

/** A stable key part for the guest's table. */
export function guestTableKey(auth: GuestTableAuth): string {
  return 'trackingToken' in auth ? `trk:${auth.trackingToken}` : `table:${auth.table}`;
}

function authQuery(auth: GuestTableAuth): Record<string, string> {
  if ('trackingToken' in auth) return { trackingToken: auth.trackingToken };
  return { table: auth.table, ...(auth.t ? { t: auth.t } : {}) };
}

// ── Guest ──

export async function fetchGuestCalls(
  c: PolicyClient,
  slug: string,
  auth: GuestTableAuth,
  signal?: AbortSignal,
): Promise<GuestCalls> {
  return unwrap(
    c.api.GET('/api/v1/public/order/{slug}/service-requests', {
      params: { path: { slug }, query: authQuery(auth) } as never,
      signal,
    }),
  );
}

export async function createGuestCall(
  c: PolicyClient,
  slug: string,
  auth: GuestTableAuth,
  type: ServiceRequestType,
  tablePin?: string,
): Promise<Schema<'CreateServiceRequestResponseDto'>> {
  return unwrap(
    c.api.POST('/api/v1/public/order/{slug}/service-requests', {
      params: { path: { slug } },
      body: { ...authQuery(auth), type, ...(tablePin ? { tablePin } : {}) },
    }),
  );
}

export async function cancelGuestCall(
  c: PolicyClient,
  slug: string,
  auth: GuestTableAuth,
  requestId: string,
): Promise<GuestCall> {
  const r = await unwrap(
    c.api.POST('/api/v1/public/order/{slug}/service-requests/{requestId}/cancel', {
      params: { path: { slug, requestId } },
      body: authQuery(auth),
    }),
  );
  return r.request;
}

// ── Staff ──

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const call = (businessId: string, requestId: string) => ({
  params: { path: { businessId, requestId } },
});

export async function fetchServiceCalls(c: PolicyClient, businessId: string): Promise<ServiceCalls> {
  return unwrap(c.api.GET('/api/v1/business/{businessId}/service-requests', biz(businessId)));
}

export async function acknowledgeServiceCall(
  c: PolicyClient,
  businessId: string,
  requestId: string,
): Promise<ServiceCall> {
  const r = await unwrap(
    c.api.POST(
      '/api/v1/business/{businessId}/service-requests/{requestId}/acknowledge',
      call(businessId, requestId),
    ),
  );
  return r.request;
}

export async function resolveServiceCall(
  c: PolicyClient,
  businessId: string,
  requestId: string,
): Promise<ServiceCall> {
  const r = await unwrap(
    c.api.POST(
      '/api/v1/business/{businessId}/service-requests/{requestId}/resolve',
      call(businessId, requestId),
    ),
  );
  return r.request;
}

export async function markServiceCallSpam(
  c: PolicyClient,
  businessId: string,
  requestId: string,
): Promise<Schema<'ServiceRequestSpamResponseDto'>> {
  return unwrap(
    c.api.POST(
      '/api/v1/business/{businessId}/service-requests/{requestId}/spam',
      call(businessId, requestId),
    ),
  );
}

export async function muteTableCalls(
  c: PolicyClient,
  businessId: string,
  tableId: string,
  minutes?: number,
): Promise<Schema<'TableCallsMuteResponseDto'>> {
  return unwrap(
    c.api.POST('/api/v1/business/{businessId}/tables/{tableId}/calls/mute', {
      params: { path: { businessId, tableId } },
      body: minutes ? { minutes } : {},
    }),
  );
}

export async function unmuteTableCalls(
  c: PolicyClient,
  businessId: string,
  tableId: string,
): Promise<Schema<'TableCallsMuteResponseDto'>> {
  return unwrap(
    c.api.DELETE('/api/v1/business/{businessId}/tables/{tableId}/calls/mute', {
      params: { path: { businessId, tableId } },
    }),
  );
}

/**
 * The live calls after one socket event (`service:requested` /
 * `service:updated`): upsert while live, drop once closed. Keeps the list
 * oldest first, so the floor reads in the order guests asked.
 */
export function applyServiceCallEvent(
  list: readonly ServiceCall[],
  e: ServiceRequestSocketPayload,
): ServiceCall[] {
  const rest = list.filter((x) => x.id !== e.id);
  if (!isLiveServiceRequest(e.status)) return rest;
  const next: ServiceCall = {
    id: e.id,
    tableId: e.tableId,
    tableLabel: e.tableLabel,
    type: e.type,
    status: e.status,
    ackById: e.ackById,
    ackByName: e.ackByName,
    createdAt: e.createdAt,
    acknowledgedAt: e.acknowledgedAt,
  };
  return [...rest, next].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
