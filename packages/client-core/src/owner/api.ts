import { unwrap, type Schema } from '@ocopus/contract';
import type { RemoteApprovalReauthMethod, RemoteApprovalStatus } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import type { PolicyClient } from '../http/clients';

/**
 * Owner home (NAT-08, native-apps-brief §2.2) and remote manager approval
 * (BE-NAT-01). Every figure is a server aggregate in the outlet's currency;
 * the app never sums money. The till side (`createRemoteApproval` …
 * `claimRemoteApproval`) gets the same single-use token the PIN path does,
 * so the order routes re-validate the discount against the order.
 */

export type OwnerToday = Schema<'OwnerHomeTodayDto'>;
export type OwnerHour = Schema<'OwnerHomeHourDto'>;
export type PendingApproval = Schema<'RemoteApprovalPendingDto'>;
export type OwnerAlert = Schema<'PushAlertDto'>;
export type RemoteApprovalState = Schema<'RemoteApprovalRequestStatusDto'>;

export const ownerKeys = {
  today: (businessId: string) => ['biz', businessId, 'owner', 'today'] as const,
  approvals: (businessId: string) => ['biz', businessId, 'owner', 'approvals'] as const,
  alerts: (businessId: string) => ['biz', businessId, 'owner', 'alerts'] as const,
  /**
   * OFF-04b: the account's outlets today (`reportKeys.outletsToday`), as the
   * dashboard of this business shows and saves it on an owner's device.
   */
  outletsToday: (businessId: string) => ['biz', businessId, 'owner', 'outlets-today'] as const,
  request: (businessId: string, requestId: string) =>
    ['biz', businessId, 'approval-request', requestId] as const,
} as const;

const biz = (businessId: string) => ({ params: { path: { businessId } } });
const req = (businessId: string, requestId: string) => ({
  params: { path: { businessId, requestId } },
});

export async function fetchOwnerToday(
  client: PolicyClient,
  businessId: string,
): Promise<OwnerToday> {
  return unwrap(client.api.GET('/api/v1/business/{businessId}/owner-home/today', biz(businessId)));
}

export async function fetchPendingApprovals(
  client: PolicyClient,
  businessId: string,
): Promise<PendingApproval[]> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/manager-approvals/pending', biz(businessId)),
  );
  return raw.requests;
}

export async function fetchOwnerAlerts(
  client: PolicyClient,
  businessId: string,
): Promise<OwnerAlert[]> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/push/alerts', biz(businessId)),
  );
  return raw.alerts;
}

export interface ReauthProof {
  readonly method: RemoteApprovalReauthMethod;
  /** `password` only; sent in this one request body and never kept. */
  readonly password?: string;
}

export async function approveRemoteRequest(
  client: PolicyClient,
  businessId: string,
  requestId: string,
  reauth: ReauthProof,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/manager-approvals/{requestId}/approve', {
      ...req(businessId, requestId),
      body: {
        reauth: {
          method: reauth.method,
          ...(reauth.password ? { password: reauth.password } : {}),
        },
      },
    }),
  );
}

export async function rejectRemoteRequest(
  client: PolicyClient,
  businessId: string,
  requestId: string,
): Promise<void> {
  await unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/manager-approvals/{requestId}/reject',
      req(businessId, requestId),
    ),
  );
}

// ── The till ───────────────────────────────────────────────────────────

export interface RemoteRequestCreated {
  readonly id: string;
  readonly expiresAt: string;
}

export async function createRemoteApproval(
  client: PolicyClient,
  businessId: string,
  body:
    | {
        discount: { type: 'fixed' | 'percentage'; value: number };
        orderId?: string;
        /** A new sale: the cart subtotal from a server quote (the approval's cap is priced on it). */
        subtotal?: number;
      }
    | {
        /** CQ-11: an order action, bound to its order (and a void to its line and units). */
        action: 'void_after_kot' | 'cancel_order';
        orderId: string;
        itemId?: string;
        quantity?: number;
      },
): Promise<RemoteRequestCreated> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/manager-approvals/requests', {
      ...biz(businessId),
      body,
    }),
  );
  return { id: raw.id, expiresAt: raw.expiresAt };
}

export async function fetchRemoteApproval(
  client: PolicyClient,
  businessId: string,
  requestId: string,
): Promise<RemoteApprovalState> {
  return unwrap(
    client.api.GET(
      '/api/v1/business/{businessId}/manager-approvals/requests/{requestId}',
      req(businessId, requestId),
    ),
  );
}

export async function cancelRemoteApproval(
  client: PolicyClient,
  businessId: string,
  requestId: string,
): Promise<void> {
  await unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/manager-approvals/requests/{requestId}/cancel',
      req(businessId, requestId),
    ),
  );
}

/** Exchange an approved request for the single-use token (once). Same shape as the PIN path's `Approval`. */
export async function claimRemoteApproval(
  client: PolicyClient,
  businessId: string,
  requestId: string,
): Promise<{ token: string; expiresAt: string; approverName: string }> {
  const raw = await unwrap(
    client.api.POST(
      '/api/v1/business/{businessId}/manager-approvals/requests/{requestId}/claim',
      req(businessId, requestId),
    ),
  );
  return {
    token: raw.approvalToken,
    expiresAt: raw.expiresAt,
    approverName: raw.approver.name || 'Manager',
  };
}

// ── Pure helpers (unit-tested) ─────────────────────────────────────────

/** Whole seconds until `iso` (never negative). */
export function secondsUntil(iso: string, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(iso) - now) / 1000));
}

/** `2:05`, `0:09`. */
export function clockLeft(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The status a socket ping or poll reports, reduced to what the till does next. */
export function tillNextStep(
  status: RemoteApprovalStatus | 'claimed' | string,
  claimed = false,
): 'wait' | 'claim' | 'denied' | 'expired' | 'cancelled' | 'done' {
  if (status === 'approved') return claimed ? 'done' : 'claim';
  if (status === 'claimed') return 'done';
  if (status === 'denied') return 'denied';
  if (status === 'expired') return 'expired';
  if (status === 'cancelled') return 'cancelled';
  return 'wait';
}

/** What an approver reads for the discount: "15% off" or the fixed amount via `money`. */
export function discountWords(
  d: { type: 'percentage' | 'fixed'; value: number },
  money: (v: number) => string,
): string {
  return d.type === 'percentage'
    ? m.dash_cc_discount_percent_off({ value: String(Number(d.value)) })
    : m.dash_cc_discount_amount_off({ amount: money(d.value) });
}

/** The short order number an approver reads (`ORD-…-0042` → `0042`). */
const shortOrder = (orderNumber: string | undefined): string =>
  orderNumber?.split('-').at(-1) ?? '';

/**
 * CQ-11: what an approver reads for any request: the discount ("15% off"),
 * or the void ("Void 2 of Butter Naan") or cancel ("Cancel order 0042").
 */
export function approvalWords(
  r: Pick<PendingApproval, 'action' | 'discount' | 'item' | 'order'>,
  money: (v: number) => string,
): string {
  if (r.action === 'cancel_order') {
    return m.dash_approval_what_cancel({ number: shortOrder(r.order?.orderNumber) });
  }
  if (r.action === 'void_after_kot') {
    const item = r.item?.name ?? m.dash_approval_a_line();
    return r.item?.quantity
      ? m.dash_approval_what_void_part({ count: r.item.quantity, item })
      : m.dash_approval_what_void({ item });
  }
  return r.discount ? discountWords(r.discount, money) : '';
}

/** An alert path we may navigate to: ours, absolute, no scheme or protocol-relative. */
export function safeAlertPath(path: string | null | undefined): string | null {
  if (!path || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return null;
  return path;
}
