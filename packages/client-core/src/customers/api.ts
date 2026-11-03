import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * Customers phase A (customers-brief §5.1-5.2). Every figure here is a server
 * figure. Contact details never go into a URL, query key, storage or log: a
 * search term travels in a POST body (D9), and query keys for searches use a
 * one-way token, not the term (`searchKey`).
 */

export type CustomerListRow = Schema<'CustomerListRowDto'>;
export type CustomerList = Schema<'CustomerListResponseDto'>;
export type CustomerStats = Schema<'CustomerStatsDto'>;
export type CustomerActivity = Schema<'CustomerActivityResponseDto'>;
export type CustomerDetail = Schema<'CustomerProfileResponseDto'>;
export type CustomerRecord = Schema<'CustomerRecordDto'>;
export type CustomerOrderRow = Schema<'CustomerOrderRowDto'>;
export type CustomerOrders = Schema<'CustomerOrdersResponseDto'>;
export type ConsentList = Schema<'CustomerConsentListResponseDto'>;
export type ConsentEvent = Schema<'CustomerConsentEventDto'>;
export type ConsentNotice = Schema<'CustomerConsentNoticeDto'>;
export type DuplicatePairs = Schema<'DuplicatePairsResponseDto'>;
export type MergePreview = Schema<'MergePreviewResponseDto'>;
export type MergeResult = Schema<'MergeResultResponseDto'>;
export type EraseResult = Schema<'EraseResultResponseDto'>;
export type CreateCustomerInput = Schema<'CreateCustomerDto'>;
export type UpdateCustomerInput = Schema<'UpdateCustomerDto'>;
export type RecordConsentInput = Schema<'RecordCustomerConsentDto'>;
export type MergeFieldChoices = Schema<'MergeFieldChoicesDto'>;

export type CustomerStatusFilter = 'active' | 'inactive' | 'erased';
export type CustomerConsentFilter = 'subscribed' | 'none' | 'unsubscribed';

/** Filters that may sit in the URL (no contact details). */
export interface CustomerListFilters {
  readonly status?: CustomerStatusFilter;
  readonly tag?: string;
  readonly consent?: CustomerConsentFilter;
  readonly limit?: number;
  readonly offset?: number;
}

/**
 * A query-key stand-in for a search term: a short non-reversible hash, so a
 * typed phone or email never sits in the query cache key (devtools,
 * persisters). Collisions only cost a refetch.
 */
export function searchKey(term: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < term.length; i++) {
    h ^= term.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `t${(h >>> 0).toString(36)}:${term.length}`;
}

/** Query keys under `biz:<id>:customers…`, released with the business. */
export const customerKeys = {
  all: (businessId: string) => ['biz', businessId, 'customers'] as const,
  list: (businessId: string, filters: CustomerListFilters, search: string | null) =>
    ['biz', businessId, 'customers', 'list', filters, search] as const,
  stats: (businessId: string) => ['biz', businessId, 'customers', 'stats'] as const,
  activity: (businessId: string) => ['biz', businessId, 'customers', 'activity'] as const,
  detail: (businessId: string, id: string) =>
    ['biz', businessId, 'customers', 'detail', id] as const,
  orders: (businessId: string, id: string) =>
    ['biz', businessId, 'customers', 'orders', id] as const,
  consents: (businessId: string, id: string) =>
    ['biz', businessId, 'customers', 'consents', id] as const,
  notice: (businessId: string) => ['biz', businessId, 'customers', 'notice'] as const,
  duplicates: (businessId: string) => ['biz', businessId, 'customers', 'duplicates'] as const,
  mergePreview: (businessId: string, survivorId: string, duplicateId: string) =>
    ['biz', businessId, 'customers', 'merge-preview', survivorId, duplicateId] as const,
} as const;

/**
 * What a write invalidates (customers-brief §12.1): any customer write →
 * everything under `customers`; a consent write → the profile, its consent
 * history and the strip (subscriber count).
 */
export async function invalidateCustomers(
  queryClient: QueryClient,
  businessId: string,
): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: customerKeys.all(businessId) });
}

export async function invalidateConsent(
  queryClient: QueryClient,
  businessId: string,
  customerId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: customerKeys.detail(businessId, customerId) }),
    queryClient.invalidateQueries({ queryKey: customerKeys.consents(businessId, customerId) }),
    queryClient.invalidateQueries({ queryKey: customerKeys.stats(businessId) }),
    queryClient.invalidateQueries({
      queryKey: ['biz', businessId, 'customers', 'list'],
    }),
  ]);
}

const path = (businessId: string) => ({ businessId });
const filterQuery = (f: CustomerListFilters) => ({
  ...(f.status ? { status: f.status } : {}),
  ...(f.tag ? { tag: f.tag } : {}),
  ...(f.consent ? { consent: f.consent } : {}),
  limit: f.limit ?? 25,
  offset: f.offset ?? 0,
});

/**
 * The list. With a search term it goes through `POST …/search` so the term
 * stays out of the URL and the access log (D9).
 */
export async function fetchCustomers(
  client: PolicyClient,
  businessId: string,
  filters: CustomerListFilters,
  term?: string | null,
): Promise<CustomerList> {
  const t = term?.trim();
  if (t) {
    return unwrap(
      client.api.POST('/api/v1/business/{businessId}/customers/search', {
        params: { path: path(businessId) },
        body: { term: t, ...filterQuery(filters) },
      }),
    );
  }
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/customers', {
      params: { path: path(businessId), query: filterQuery(filters) as never },
    }),
  );
}

const STATS_PATH = '/api/v1/business/{businessId}/customers/stats';
const ACTIVITY_PATH = '/api/v1/business/{businessId}/customers/activity';

export async function fetchCustomerStats(
  client: PolicyClient,
  businessId: string,
): Promise<CustomerStats> {
  return (await figures(client, businessId, STATS_PATH)).stats;
}

/** Who comes back (UI-4e): counts only, no names or contacts, no money. */
export function fetchCustomerActivity(
  client: PolicyClient,
  businessId: string,
): Promise<CustomerActivity> {
  return figures(client, businessId, ACTIVITY_PATH);
}

/** The counts-only figure reads (stats, activity): one business path each. */
function figures(
  client: PolicyClient,
  businessId: string,
  route: typeof STATS_PATH,
): Promise<{ stats: CustomerStats }>;
function figures(
  client: PolicyClient,
  businessId: string,
  route: typeof ACTIVITY_PATH,
): Promise<CustomerActivity>;
function figures(
  client: PolicyClient,
  businessId: string,
  route: typeof STATS_PATH | typeof ACTIVITY_PATH,
): Promise<{ stats: CustomerStats } | CustomerActivity> {
  const init = { params: { path: path(businessId) } };
  return route === STATS_PATH
    ? unwrap(client.api.GET(STATS_PATH, init))
    : unwrap(client.api.GET(ACTIVITY_PATH, init));
}

export async function fetchCustomerDetail(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<CustomerDetail> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/customers/{customerId}', {
      params: { path: { businessId, customerId } },
    }),
  );
}

export async function fetchCustomerOrders(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<CustomerOrders> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/customers/{customerId}/orders', {
      params: { path: { businessId, customerId } },
    }),
  );
}

export async function fetchCustomerConsents(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<ConsentList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/customers/{customerId}/consents', {
      params: { path: { businessId, customerId } },
    }),
  );
}

export async function fetchConsentNotice(
  client: PolicyClient,
  businessId: string,
): Promise<ConsentNotice> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/customers/consent-notice', {
      params: { path: path(businessId) },
    }),
  );
}

export async function recordCustomerConsent(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  body: RecordConsentInput,
): Promise<ConsentList & { changed: boolean }> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/customers/{customerId}/consents', {
      params: { path: { businessId, customerId } },
      body,
    }),
  );
}

export async function createCustomer(
  client: PolicyClient,
  businessId: string,
  body: CreateCustomerInput,
): Promise<CustomerRecord> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/customers', {
      params: { path: path(businessId) },
      body,
    }),
  );
  return r.customer;
}

export async function updateCustomer(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  body: UpdateCustomerInput,
): Promise<CustomerRecord> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/customers/{customerId}', {
      params: { path: { businessId, customerId } },
      body,
    }),
  );
  return r.customer;
}

export async function deleteCustomer(
  client: PolicyClient,
  businessId: string,
  customerId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/customers/{customerId}', {
      params: { path: { businessId, customerId } },
    }),
  );
}

export async function fetchCustomerDuplicates(
  client: PolicyClient,
  businessId: string,
): Promise<DuplicatePairs> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/customers/duplicates', {
      params: { path: path(businessId) },
    }),
  );
}

export async function fetchMergePreview(
  client: PolicyClient,
  businessId: string,
  survivorId: string,
  duplicateId: string,
): Promise<MergePreview> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/customers/merge/preview', {
      params: { path: path(businessId), query: { survivorId, duplicateId } },
    }),
  );
}

export async function mergeCustomers(
  client: PolicyClient,
  businessId: string,
  body: {
    survivorId: string;
    duplicateId: string;
    fieldChoices?: MergeFieldChoices;
    idempotencyKey: string;
  },
): Promise<MergeResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/customers/merge', {
      params: { path: path(businessId) },
      body,
    }),
  );
}

export async function eraseCustomer(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  confirmName: string,
  /** The open privacy request this erase answers; the ledger closes it (compliance PR-4). */
  requestId?: string,
): Promise<EraseResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/customers/{customerId}/erase', {
      params: { path: { businessId, customerId } },
      body: { confirmName, ...(requestId ? { requestId } : {}) },
    }),
  );
}

/**
 * The per-customer DSR export, fetched through the authenticated client and
 * handed back as JSON text (the caller turns it into a one-off Blob download;
 * nothing is cached or persisted).
 */
export async function fetchCustomerDataExport(
  client: PolicyClient,
  businessId: string,
  customerId: string,
  /** The open privacy request this export answers; the ledger closes it (compliance PR-4). */
  requestId?: string,
): Promise<string> {
  const data = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/customers/{customerId}/data-export', {
      params: { path: { businessId, customerId }, ...(requestId ? { query: { requestId } } : {}) },
    }),
  );
  return JSON.stringify(data, null, 2);
}

/** The M+ CSV export path (same-origin, cookie-authenticated download). */
export function customersExportPath(businessId: string, filters: CustomerListFilters): string {
  const q = new URLSearchParams();
  if (filters.status) q.set('status', filters.status);
  if (filters.tag) q.set('tag', filters.tag);
  if (filters.consent) q.set('consent', filters.consent);
  const qs = q.toString();
  return `/api/v1/business/${encodeURIComponent(businessId)}/customers/export${qs ? `?${qs}` : ''}`;
}
