import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import { formatDate } from '../format/date';
import { daysLeft, type BillingTone } from '../billing/business-billing';

/**
 * Platform admin, subscriptions by business (platform-admin brief §15.1
 * pa06/pa07, phase A: read only). SUPER_ADMIN routes; the payer's email and
 * the GSTIN arrive masked from the server and are shown as sent.
 *
 * MRR is integer paise per row (`mrrPaise`); format it, never sum it here.
 */

export type AdminSubscriptionRow = Schema<'AdminSubscriptionRowDto'>;
export type AdminSubscriptionPage = Schema<'AdminSubscriptionListResponseDto'>;
export type AdminSubscriptionDetail = Schema<'AdminSubscriptionDetailDto'>;
export type AdminSubscriptionTimelineItem = Schema<'AdminSubscriptionTimelineItemDto'>;
export type AdminSubscriptionDetailResponse = Schema<'AdminSubscriptionDetailResponseDto'>;

export const ADMIN_SUBSCRIPTION_PAGE_SIZE = 25;

/** The filters pa06 sends; empty values are left out of the query. */
export interface AdminSubscriptionQuery {
  readonly page: number;
  readonly limit?: number;
  readonly status?: string | null;
  readonly planId?: string | null;
  readonly source?: string | null;
  readonly search?: string | null;
}

export function adminSubscriptionParams(q: AdminSubscriptionQuery) {
  const query: {
    page: number;
    limit: number;
    status?: string;
    planId?: string;
    source?: string;
    search?: string;
  } = {
    page: Math.max(1, Math.floor(q.page) || 1),
    limit: q.limit ?? ADMIN_SUBSCRIPTION_PAGE_SIZE,
  };
  if (q.status) query.status = q.status;
  if (q.planId) query.planId = q.planId;
  if (q.source) query.source = q.source;
  const search = q.search?.trim();
  if (search) query.search = search;
  return query;
}

export async function fetchAdminSubscriptions(
  client: PolicyClient,
  q: AdminSubscriptionQuery,
): Promise<AdminSubscriptionPage> {
  return unwrap(
    client.api.GET('/api/v1/admin/subscriptions', {
      params: { query: adminSubscriptionParams(q) },
    }),
  );
}

export async function fetchAdminSubscription(
  client: PolicyClient,
  id: string,
): Promise<AdminSubscriptionDetailResponse> {
  return unwrap(client.api.GET('/api/v1/admin/subscriptions/{id}', { params: { path: { id } } }));
}

export const adminKeys = {
  subscriptions: (q: AdminSubscriptionQuery) =>
    ['admin', 'subscriptions', adminSubscriptionParams(q)] as const,
  subscription: (id: string) => ['admin', 'subscription', id] as const,
} as const;

// ── Rules ──────────────────────────────────────────────────────────────

/** Statuses the pa06 filter offers, as people read them. */
export const ADMIN_STATUS_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'trialing', label: 'Trial' },
  { value: 'past_due', label: 'Payment failed' },
  { value: 'on_hold', label: 'On hold' },
  { value: 'canceled', label: 'Canceled' },
  { value: 'expired', label: 'Expired' },
  { value: 'failed', label: 'Failed' },
];

/** Where a row's entitlement comes from (`source`). */
export const ADMIN_SOURCE_LABELS: Readonly<Record<string, string>> = {
  free: 'Free',
  trial: 'Trial',
  dodo: 'Dodo',
  comp: 'Migration',
  admin: 'Admin comp',
};

export const sourceLabel = (source: string): string =>
  ADMIN_SOURCE_LABELS[source] ?? source.replace(/_/g, ' ');

type AdminStatusInput = Pick<
  AdminSubscriptionRow,
  'status' | 'source' | 'cancelAtPeriodEnd' | 'currentPeriodEnd' | 'trialEnd' | 'compUntil'
>;

/** The admin status pill: the row's own status, with the date that matters. */
export function adminStatusView(
  row: AdminStatusInput,
  now: Date = new Date(),
): { label: string; tone: BillingTone } {
  switch (row.status) {
    case 'past_due':
      return { label: 'Payment failed', tone: 'destructive' };
    case 'on_hold':
      return { label: 'On hold', tone: 'destructive' };
    case 'failed':
      return { label: 'Failed', tone: 'destructive' };
    case 'canceled':
      return { label: 'Canceled', tone: 'neutral' };
    case 'expired':
      return { label: 'Expired', tone: 'neutral' };
    case 'trialing': {
      const d = daysLeft(row.trialEnd, now);
      return { label: `Trial · ${d} ${d === 1 ? 'day' : 'days'} left`, tone: 'info' };
    }
    default:
      break;
  }
  if (row.compUntil && (row.source === 'comp' || row.source === 'admin')) {
    return { label: `Comp until ${formatDate(row.compUntil)}`, tone: 'info' };
  }
  if (row.cancelAtPeriodEnd && row.currentPeriodEnd) {
    return { label: `Cancels ${formatDate(row.currentPeriodEnd)}`, tone: 'warning' };
  }
  if (row.source === 'free') return { label: 'Free', tone: 'neutral' };
  return { label: 'Active', tone: 'success' };
}

/**
 * The renews/ends cell: what the next date means for this row. Null when
 * the row has no date (Free).
 */
export function adminRenewal(row: AdminStatusInput): { label: string; at: string } | null {
  if (row.status === 'trialing' && row.trialEnd) return { label: 'Trial ends', at: row.trialEnd };
  if (row.compUntil && (row.source === 'comp' || row.source === 'admin')) {
    return { label: 'Comp ends', at: row.compUntil };
  }
  if (!row.currentPeriodEnd) return null;
  if (row.cancelAtPeriodEnd || row.status === 'canceled' || row.status === 'expired') {
    return { label: 'Ends', at: row.currentPeriodEnd };
  }
  return { label: 'Renews', at: row.currentPeriodEnd };
}

/** The timeline's kind, as a short word beside each entry. */
export const TIMELINE_KIND_LABELS: Readonly<Record<AdminSubscriptionTimelineItem['kind'], string>> =
  {
    mrr: 'MRR',
    webhook: 'Webhook',
    payment: 'Payment',
    admin: 'Admin',
  };
