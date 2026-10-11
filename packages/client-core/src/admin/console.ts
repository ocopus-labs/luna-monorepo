import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import { formatDate } from '../format/date';
import type { BillingTone } from '../billing/business-billing';

/**
 * The platform admin console, phase B (platform-admin brief §15.1: pa01–pa05,
 * pa07 actions, pa08/09, pa13–15, pa18–20). SUPER_ADMIN routes; every
 * mutation carries a reason, the server audits it, and money arrives as
 * integer paise (platform billing) or decimal strings per currency (tenant
 * orders and payments). Nothing here sums money.
 */

export type AdminOverview = Schema<'AdminOverviewDto'>;
export type AdminAttentionItem = Schema<'AdminAttentionItemDto'>;
export type AdminBusinessRow = Schema<'AdminBusinessRowDto'>;
export type AdminBusinessList = Schema<'AdminBusinessListDto'>;
export type AdminBusinessDetail = Schema<'AdminBusinessDetailDto'>;
export type AdminBusinessOrder = Schema<'AdminBusinessOrderDto'>;
export type AdminBusinessOrderList = Schema<'AdminBusinessOrderListDto'>;
export type AdminBusinessPaymentList = Schema<'AdminBusinessPaymentListDto'>;
export type AdminTenantAuditList = Schema<'AdminTenantAuditListDto'>;
export type AdminUserRow = Schema<'AdminUserRowDto'>;
export type AdminUserList = Schema<'AdminUserListDto'>;
export type AdminUserDetail = Schema<'AdminUserDetailDto'>;
export type AdminUserSession = Schema<'AdminUserSessionDto'>;
export type AdminPlan = Schema<'AdminPlanDto'>;
export type AdminPlanDetail = Schema<'AdminPlanDetailDto'>;
export type AdminWebhookRow = Schema<'AdminWebhookRowDto'>;
export type AdminWebhookList = Schema<'AdminWebhookListDto'>;
export type AdminWebhookDetail = Schema<'AdminWebhookDetailDto'>;
export type PlatformAuditRow = Schema<'PlatformAuditRowDto'>;
export type PlatformAuditList = Schema<'PlatformAuditListDto'>;
export type StepUpStatus = Schema<'StepUpStatusDto'>;
export type MaintenanceStatus = Schema<'MaintenanceStatusDto'>;
export type SupportAccessSession = Schema<'SupportAccessSessionDto'>;
export type RevealedOrderCustomer = Schema<'RevealedOrderCustomerDto'>;
export type AdminBillingActionResult = Schema<'AdminBillingActionResultDto'>;
export type StartImpersonationResult = Schema<'StartImpersonationResponseDto'>;
export type CreatePlanBody = Schema<'CreatePlanDto'>;
export type UpdatePlanBody = Schema<'UpdatePlanDto'>;
export type CreatePlanVersionBody = Schema<'CreatePlanVersionDto'>;

export const ADMIN_PAGE_SIZE = 25;

/** Drop empty values; the API reads absent and empty the same way. */
type Compacted<T> = { [K in keyof T]?: Exclude<T[K], null> };

function compact<T extends Record<string, unknown>>(q: T): Compacted<T> {
  const out: Compacted<T> = {};
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '') continue;
    (out as Record<string, unknown>)[k] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

// ── Keys ───────────────────────────────────────────────────────────────

export const adminConsoleKeys = {
  all: ['admin'] as const,
  overview: () => ['admin', 'overview'] as const,
  businesses: (q: object) => ['admin', 'businesses', q] as const,
  business: (id: string) => ['admin', 'business', id] as const,
  businessTab: (id: string, tab: string, page: number) =>
    ['admin', 'business', id, tab, page] as const,
  users: (q: object) => ['admin', 'users', q] as const,
  user: (id: string) => ['admin', 'user', id] as const,
  userSessions: (id: string) => ['admin', 'user', id, 'sessions'] as const,
  plans: () => ['admin', 'plans'] as const,
  plan: (id: string) => ['admin', 'plan', id] as const,
  webhooks: (q: object) => ['admin', 'webhooks', q] as const,
  webhook: (id: string) => ['admin', 'webhook', id] as const,
  audit: (q: object) => ['admin', 'audit', q] as const,
  stepUp: () => ['admin', 'step-up'] as const,
  maintenance: () => ['admin', 'maintenance'] as const,
  supportAccess: () => ['account', 'support-access'] as const,
} as const;

// ── Overview (pa01) ────────────────────────────────────────────────────

export function fetchAdminOverview(client: PolicyClient): Promise<AdminOverview> {
  return unwrap(client.api.GET('/api/v1/admin/overview'));
}

// ── Businesses (pa02, pa03) ────────────────────────────────────────────

export interface AdminBusinessQuery {
  readonly page: number;
  readonly status?: string | null;
  readonly type?: string | null;
  readonly plan?: string | null;
  readonly billingStatus?: string | null;
  readonly search?: string | null;
}

export function adminBusinessParams(q: AdminBusinessQuery) {
  return {
    page: Math.max(1, Math.floor(q.page) || 1),
    limit: ADMIN_PAGE_SIZE,
    ...compact({
      status: q.status,
      type: q.type,
      plan: q.plan,
      billingStatus: q.billingStatus,
      search: q.search,
    }),
  };
}

export function fetchAdminBusinesses(
  client: PolicyClient,
  q: AdminBusinessQuery,
): Promise<AdminBusinessList> {
  return unwrap(
    client.api.GET('/api/v1/admin/businesses', { params: { query: adminBusinessParams(q) } }),
  );
}

export async function fetchAdminBusiness(
  client: PolicyClient,
  id: string,
): Promise<AdminBusinessDetail> {
  const r = await unwrap(
    client.api.GET('/api/v1/admin/businesses/{id}', { params: { path: { id } } }),
  );
  return r.business;
}

export function fetchAdminBusinessOrders(
  client: PolicyClient,
  id: string,
  page: number,
): Promise<AdminBusinessOrderList> {
  return unwrap(
    client.api.GET('/api/v1/admin/businesses/{id}/orders', {
      params: { path: { id }, query: { page, limit: 20 } },
    }),
  );
}

export function fetchAdminBusinessPayments(
  client: PolicyClient,
  id: string,
  page: number,
): Promise<AdminBusinessPaymentList> {
  return unwrap(
    client.api.GET('/api/v1/admin/businesses/{id}/payments', {
      params: { path: { id }, query: { page, limit: 20 } },
    }),
  );
}

export function fetchAdminBusinessAudit(
  client: PolicyClient,
  id: string,
  page: number,
): Promise<AdminTenantAuditList> {
  return unwrap(
    client.api.GET('/api/v1/admin/businesses/{id}/audit-logs', {
      params: { path: { id }, query: { page, limit: 20 } },
    }),
  );
}

export function revealOrderCustomer(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  reason: string,
): Promise<RevealedOrderCustomer> {
  return unwrap(
    client.api.POST('/api/v1/admin/businesses/{id}/orders/{orderId}/reveal', {
      params: { path: { id: businessId, orderId } },
      body: { reason },
    }),
  );
}

export async function setAdminBusinessStatus(
  client: PolicyClient,
  id: string,
  status: 'active' | 'suspended',
  reason?: string,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/admin/businesses/{id}/status', {
      params: { path: { id } },
      body: { status, ...(reason ? { reason } : {}) },
    }),
  );
}

export async function transferAdminBusiness(
  client: PolicyClient,
  id: string,
  newOwnerId: string,
  reason: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/admin/businesses/{id}/transfer-ownership', {
      params: { path: { id } },
      body: { newOwnerId, reason },
    }),
  );
}

export async function bulkAdminBusinesses(
  client: PolicyClient,
  ids: readonly string[],
  action: 'suspend' | 'activate',
): Promise<{ processed: number; failed: number }> {
  const r = (await unwrap(
    client.api.POST('/api/v1/admin/businesses/bulk-action', {
      body: { ids: [...ids], action },
    }),
  )) as { processed?: number; failed?: number } | undefined;
  return { processed: r?.processed ?? 0, failed: r?.failed ?? 0 };
}

// ── Users (pa04, pa05) ─────────────────────────────────────────────────

export interface AdminUserQuery {
  readonly page: number;
  readonly role?: string | null;
  readonly banned?: string | null;
  readonly twoFactor?: string | null;
  readonly search?: string | null;
}

export function adminUserParams(q: AdminUserQuery) {
  return {
    page: Math.max(1, Math.floor(q.page) || 1),
    limit: ADMIN_PAGE_SIZE,
    ...compact({
      role: oneOf(q.role, ['user', 'super_admin'] as const),
      banned: oneOf(q.banned, FLAGS),
      twoFactor: oneOf(q.twoFactor, FLAGS),
      search: q.search,
    }),
  };
}

const FLAGS = ['true', 'false'] as const;

/** A URL value narrowed to the API's allowlist (anything else is dropped). */
function oneOf<T extends string>(v: string | null | undefined, allowed: readonly T[]): T | null {
  return v && (allowed as readonly string[]).includes(v) ? (v as T) : null;
}

export function fetchAdminUsers(client: PolicyClient, q: AdminUserQuery): Promise<AdminUserList> {
  return unwrap(client.api.GET('/api/v1/admin/users', { params: { query: adminUserParams(q) } }));
}

export async function fetchAdminUser(client: PolicyClient, id: string): Promise<AdminUserDetail> {
  const r = await unwrap(client.api.GET('/api/v1/admin/users/{id}', { params: { path: { id } } }));
  return r.user;
}

export function fetchAdminUserSessions(
  client: PolicyClient,
  id: string,
): Promise<AdminUserSession[]> {
  return unwrap(client.api.GET('/api/v1/admin/users/{id}/sessions', { params: { path: { id } } }));
}

type UserAction = 'unban' | 'verify-email' | 'disable-2fa' | 'send-reset-code';

const USER_ACTION_PATHS = {
  unban: '/api/v1/admin/users/{id}/unban',
  'verify-email': '/api/v1/admin/users/{id}/verify-email',
  'disable-2fa': '/api/v1/admin/users/{id}/disable-2fa',
  'send-reset-code': '/api/v1/admin/users/{id}/send-reset-code',
} as const;

export async function adminUserAction(
  client: PolicyClient,
  id: string,
  action: UserAction,
): Promise<void> {
  await unwrap(client.api.POST(USER_ACTION_PATHS[action], { params: { path: { id } } }));
}

export async function banAdminUser(
  client: PolicyClient,
  id: string,
  body: { reason: string; expiresIn?: number },
): Promise<void> {
  await unwrap(client.api.POST('/api/v1/admin/users/{id}/ban', { params: { path: { id } }, body }));
}

export async function setAdminUserRole(
  client: PolicyClient,
  id: string,
  role: 'user' | 'super_admin',
  reason: string,
): Promise<void> {
  await unwrap(
    client.api.PATCH('/api/v1/admin/users/{id}/role', {
      params: { path: { id } },
      body: { role, reason },
    }),
  );
}

export async function revokeAdminUserSessions(client: PolicyClient, id: string): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/admin/users/{id}/sessions', { params: { path: { id } } }),
  );
}

export async function deleteAdminUser(client: PolicyClient, id: string): Promise<void> {
  await unwrap(client.api.DELETE('/api/v1/admin/users/{id}', { params: { path: { id } } }));
}

export function startImpersonation(
  client: PolicyClient,
  userId: string,
  body: { reason: string; mode: 'read' | 'write'; durationMinutes: number },
): Promise<StartImpersonationResult> {
  return unwrap(
    client.api.POST('/api/v1/admin/users/{id}/impersonate', {
      params: { path: { id: userId } },
      body,
    }),
  );
}

export async function stopImpersonation(client: PolicyClient): Promise<{ restored: boolean }> {
  const r = await unwrap(client.api.POST('/api/v1/admin/impersonate/stop'));
  return { restored: r.restored };
}

// ── Subscription actions (pa07) ────────────────────────────────────────

export type AdminBillingAction =
  | { kind: 'cancel'; mode: 'period_end' | 'immediate'; reason: string }
  | { kind: 'change-plan'; planSlug: string; reason: string }
  | { kind: 'extend-trial'; days: number; reason: string }
  | { kind: 'comp'; planSlug: string; until: string; reason: string };

export function adminBillingAction(
  client: PolicyClient,
  subscriptionId: string,
  action: AdminBillingAction,
): Promise<AdminBillingActionResult> {
  const path = { params: { path: { id: subscriptionId } } };
  switch (action.kind) {
    case 'cancel':
      return unwrap(
        client.api.POST('/api/v1/admin/subscriptions/{id}/cancel', {
          ...path,
          body: { mode: action.mode, reason: action.reason },
        }),
      );
    case 'change-plan':
      return unwrap(
        client.api.POST('/api/v1/admin/subscriptions/{id}/change-plan', {
          ...path,
          body: { planSlug: action.planSlug, reason: action.reason },
        }),
      );
    case 'extend-trial':
      return unwrap(
        client.api.POST('/api/v1/admin/subscriptions/{id}/extend-trial', {
          ...path,
          body: { days: action.days, reason: action.reason },
        }),
      );
    case 'comp':
      return unwrap(
        client.api.POST('/api/v1/admin/subscriptions/{id}/comp', {
          ...path,
          body: { planSlug: action.planSlug, until: action.until, reason: action.reason },
        }),
      );
  }
}

/** Which admin actions a subscription row offers (the server re-checks). */
export function adminBillingActionsFor(row: {
  status: string;
  source: string;
  dodoSubscriptionId: string | null;
  cancelAtPeriodEnd: boolean;
  trialEnd: string | null;
}): { cancel: boolean; changePlan: boolean; extendTrial: boolean; comp: boolean } {
  const live = ['trialing', 'active', 'past_due', 'on_hold'].includes(row.status);
  const paid = !!row.dodoSubscriptionId;
  return {
    cancel: live && (paid ? !row.cancelAtPeriodEnd : row.source !== 'free'),
    changePlan: live && paid && row.status === 'active' && !row.cancelAtPeriodEnd,
    extendTrial: row.status === 'trialing' && !!row.trialEnd,
    comp: live && !paid,
  };
}

// ── Plans (pa08, pa09) ─────────────────────────────────────────────────

export async function fetchAdminPlans(client: PolicyClient): Promise<AdminPlan[]> {
  const r = await unwrap(client.api.GET('/api/v1/admin/plans'));
  return r.plans;
}

export async function fetchAdminPlan(client: PolicyClient, id: string): Promise<AdminPlanDetail> {
  const r = await unwrap(client.api.GET('/api/v1/admin/plans/{id}', { params: { path: { id } } }));
  return r.plan;
}

export async function createAdminPlan(client: PolicyClient, body: CreatePlanBody): Promise<void> {
  await unwrap(client.api.POST('/api/v1/admin/plans', { body }));
}

export async function updateAdminPlan(
  client: PolicyClient,
  id: string,
  body: UpdatePlanBody,
): Promise<AdminPlanDetail> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/admin/plans/{id}', { params: { path: { id } }, body }),
  );
  return r.plan;
}

export async function createAdminPlanVersion(
  client: PolicyClient,
  id: string,
  body: CreatePlanVersionBody,
): Promise<AdminPlanDetail> {
  const r = await unwrap(
    client.api.POST('/api/v1/admin/plans/{id}/versions', { params: { path: { id } }, body }),
  );
  return r.plan;
}

export async function toggleAdminPlanArchive(client: PolicyClient, id: string): Promise<void> {
  await unwrap(client.api.PATCH('/api/v1/admin/plans/{id}/archive', { params: { path: { id } } }));
}

/** A plan limit as people read it: -1 = Unlimited, 0 = Not included. */
export function planLimitText(limit: number, unit: string): string {
  if (limit < 0) return 'Unlimited';
  if (limit === 0) return 'Not included';
  return `${new Intl.NumberFormat('en-IN').format(limit)} ${unit}`;
}

// ── Webhooks (pa13, pa14) ──────────────────────────────────────────────

export interface AdminWebhookQuery {
  readonly page: number;
  readonly status?: string | null;
  readonly eventType?: string | null;
  readonly businessId?: string | null;
}

export function fetchAdminWebhooks(
  client: PolicyClient,
  q: AdminWebhookQuery,
): Promise<AdminWebhookList> {
  return unwrap(
    client.api.GET('/api/v1/admin/webhooks', {
      params: {
        query: {
          page: Math.max(1, q.page),
          limit: ADMIN_PAGE_SIZE,
          ...compact({ status: q.status, eventType: q.eventType, businessId: q.businessId }),
        },
      },
    }),
  );
}

export async function fetchAdminWebhook(
  client: PolicyClient,
  id: string,
): Promise<AdminWebhookDetail> {
  const r = await unwrap(
    client.api.GET('/api/v1/admin/webhooks/{id}', { params: { path: { id } } }),
  );
  return r.event;
}

export async function retryAdminWebhook(client: PolicyClient, id: string): Promise<string | null> {
  const r = await unwrap(
    client.api.POST('/api/v1/admin/webhooks/{id}/retry', { params: { path: { id } } }),
  );
  return r.event?.status ?? null;
}

/** Webhook statuses (§5 set) as people read them, with their tone. */
export const WEBHOOK_STATUS: Readonly<Record<string, { label: string; tone: BillingTone }>> = {
  processing: { label: 'Processing', tone: 'info' },
  processed: { label: 'Processed', tone: 'success' },
  ignored: { label: 'Ignored', tone: 'neutral' },
  stale: { label: 'Stale', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'destructive' },
  needs_attention: { label: 'Needs attention', tone: 'warning' },
};

export const webhookStatus = (s: string) =>
  WEBHOOK_STATUS[s] ?? { label: s.replace(/_/g, ' '), tone: 'neutral' as BillingTone };

export const webhookRetryable = (s: string) => s === 'failed' || s === 'needs_attention';

// ── Platform audit (pa15) ──────────────────────────────────────────────

export interface PlatformAuditQuery {
  readonly action?: string | null;
  readonly actor?: string | null;
  readonly businessId?: string | null;
  readonly from?: string | null;
  readonly to?: string | null;
  readonly cursor?: string | null;
}

export function platformAuditParams(q: PlatformAuditQuery) {
  return compact({
    action: q.action,
    actor: q.actor,
    businessId: q.businessId,
    from: q.from,
    to: q.to,
  });
}

export function fetchPlatformAudit(
  client: PolicyClient,
  q: PlatformAuditQuery,
): Promise<PlatformAuditList> {
  return unwrap(
    client.api.GET('/api/v1/admin/audit/platform', {
      params: { query: { ...platformAuditParams(q), ...compact({ cursor: q.cursor }), limit: 50 } },
    }),
  );
}

/** The audit action as a short sentence ("admin.billing.comp" → "Billing · comp"). */
export function auditActionLabel(action: string): string {
  const parts = action.replace(/^admin\./, '').split('.');
  const head = parts[0]?.replace(/_/g, ' ') ?? action;
  const tail = parts.slice(1).join(' ').replace(/_/g, ' ');
  const cap = head.charAt(0).toUpperCase() + head.slice(1);
  return tail ? `${cap} · ${tail}` : cap;
}

// ── Exports (BE-PA-30): same-origin, cookie-authenticated downloads ────

export type AdminExportKind = 'businesses' | 'users' | 'subscriptions' | 'platform-audit';

const EXPORT_PATHS: Record<AdminExportKind, string> = {
  businesses: '/api/v1/admin/businesses/export',
  users: '/api/v1/admin/users/export',
  subscriptions: '/api/v1/admin/subscriptions/export',
  'platform-audit': '/api/v1/admin/audit/platform/export',
};

export function adminExportPath(
  kind: AdminExportKind,
  query: Record<string, string | null | undefined>,
): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${EXPORT_PATHS[kind]}?${s}` : EXPORT_PATHS[kind];
}

// ── Step-up, maintenance, support access ───────────────────────────────

export function fetchStepUp(client: PolicyClient): Promise<StepUpStatus> {
  return unwrap(client.api.GET('/api/v1/admin/step-up'));
}

export function verifyStepUp(client: PolicyClient, code: string): Promise<StepUpStatus> {
  return unwrap(client.api.POST('/api/v1/admin/step-up', { body: { code } }));
}

export function fetchAdminMaintenance(client: PolicyClient): Promise<MaintenanceStatus> {
  return unwrap(client.api.GET('/api/v1/admin/maintenance'));
}

export function setAdminMaintenance(
  client: PolicyClient,
  body: { on: boolean; message: string | null; until: string | null; startsAt?: string | null },
): Promise<MaintenanceStatus> {
  return unwrap(client.api.PUT('/api/v1/admin/maintenance', { body }));
}

/** Public: the `/maintenance` page polls it. */
export function fetchMaintenance(client: PolicyClient): Promise<MaintenanceStatus> {
  return unwrap(client.api.GET('/api/v1/maintenance'));
}

export async function fetchSupportAccess(client: PolicyClient): Promise<SupportAccessSession[]> {
  const r = await unwrap(client.api.GET('/api/v1/account/support-access'));
  return r.sessions;
}

/** "Read only" / "Can make changes". */
export const impersonationModeLabel = (mode: 'read' | 'write') =>
  mode === 'write' ? 'Can make changes' : 'Read only';

/** Minutes left, never below 0. */
export function minutesLeft(until: string | Date, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((new Date(until).getTime() - now.getTime()) / 60_000));
}

/** The admin billing status of a business row (pa02), with its tone. */
export function adminBillingView(b: { status: string; plan: string; source: string }): {
  label: string;
  tone: BillingTone;
} {
  switch (b.status) {
    case 'trialing':
      return { label: 'Trial', tone: 'info' };
    case 'past_due':
      return { label: 'Payment failed', tone: 'destructive' };
    case 'on_hold':
      return { label: 'On hold', tone: 'destructive' };
    case 'cancel_scheduled':
      return { label: 'Cancels at period end', tone: 'warning' };
    default:
      return b.source === 'free'
        ? { label: 'Free', tone: 'neutral' }
        : b.source === 'comp' || b.source === 'admin'
          ? { label: 'Complimentary', tone: 'info' }
          : { label: 'Active', tone: 'success' };
  }
}

/** Ban durations the pa05 dialog offers, in seconds (≤ 365 days, BE-PA-38). */
export const BAN_DURATIONS: readonly { value: string; label: string; seconds: number | null }[] = [
  { value: '1d', label: '1 day', seconds: 86_400 },
  { value: '7d', label: '7 days', seconds: 7 * 86_400 },
  { value: '30d', label: '30 days', seconds: 30 * 86_400 },
  { value: '365d', label: '1 year', seconds: 365 * 86_400 },
  { value: 'permanent', label: 'Permanent', seconds: null },
];

export const dateLabel = (d: string | Date | null | undefined) => (d ? formatDate(d) : '—');

export type ImpersonationState = Schema<'ImpersonationStateDto'>;

/** The caller's support-session state (pa19 banner), or null. */
export async function fetchImpersonationState(
  client: PolicyClient,
): Promise<ImpersonationState | null> {
  const r = await unwrap(client.api.GET('/api/v1/account/impersonation'));
  return r.impersonation ?? null;
}
