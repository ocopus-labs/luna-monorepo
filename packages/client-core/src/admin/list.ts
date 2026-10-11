import type { paths } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';

/**
 * The shared contract of every platform-admin list (admin-tables brief):
 * the server sorts, filters and pages; the browser keeps the query in the
 * URL, refetches on focus and on return, and treats a list as stale after
 * `ADMIN_LIST_STALE_MS`. Offset lists echo an `asOf` snapshot that page 2+
 * sends back so new rows never repeat or skip a row between pages.
 */

/** Lists are fresh for 10 s (≤ 15 s), then refetch on focus or return. */
export const ADMIN_LIST_STALE_MS = 10_000;

/** Live-ish lists (webhooks, drift, overview) poll this often while visible. */
export const ADMIN_LIVE_POLL_MS = 30_000;

type GetQuery<P extends keyof paths> = paths[P] extends {
  get: { parameters: { query?: infer Q } };
}
  ? NonNullable<Q>
  : never;

/** The validated query DTO of an admin GET route, as the contract has it. */
export type AdminListParams<P extends keyof paths> = GetQuery<P>;

export type AdminBusinessListParams = AdminListParams<'/api/v1/admin/businesses'>;
export type AdminUserListParams = AdminListParams<'/api/v1/admin/users'>;
export type AdminSubscriptionListParams = AdminListParams<'/api/v1/admin/subscriptions'>;
export type AdminWebhookListParams = AdminListParams<'/api/v1/admin/webhooks'>;
export type PlatformAuditListParams = AdminListParams<'/api/v1/admin/audit/platform'>;
export type AdminInvoiceListParams = AdminListParams<'/api/v1/admin/billing/invoices'>;
export type AdminAnnouncementListParams = AdminListParams<'/api/v1/admin/announcements'>;
export type BillingDriftListParams = AdminListParams<'/api/v1/admin/billing-drift'>;
export type AdminBusinessTabParams = AdminListParams<'/api/v1/admin/businesses/{id}/orders'>;

/** Drop empty values and trim strings; the API reads absent and empty alike. */
export function compactQuery<T extends object>(q: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    const value = typeof v === 'string' ? v.trim() : v;
    if (value === '') continue;
    out[k] = value;
  }
  return out as T;
}

/**
 * After any admin mutation: every admin list and detail is marked stale and
 * the visible ones refetch, so no admin screen shows a pre-mutation row.
 */
export function invalidateAdmin(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ['admin'] });
}

/** `"1,204 businesses"` in en-IN grouping. */
export function resultCount(total: number, noun: readonly [string, string]): string {
  return `${new Intl.NumberFormat('en-IN').format(total)} ${total === 1 ? noun[0] : noun[1]}`;
}
