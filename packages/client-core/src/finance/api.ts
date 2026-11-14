import { unwrap, type Schema } from '@ocopus/contract';
import type { OrderPaymentMethod, PaymentRowStatus } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * Finance phase A: payments and the cash drawer (PRD 13, finance-brief §5.1,
 * §5.2, §6). Every figure is a server aggregate; the web never sums money.
 * Reads are uncached on the server; writes return the changed session so the
 * caller patches and invalidates `financeKeys`.
 */

export type PaymentSummary = Schema<'PaymentSummaryDto'>;
export type PaymentMethodSummary = Schema<'PaymentMethodSummaryDto'>;
export type PaymentListResponse = Schema<'PaymentListResponseDto'>;
export type PaymentListRow = Schema<'PaymentListRowDto'>;
export type PaymentStatusCounts = Schema<'PaymentStatusCountsDto'>;
export type DrawerCurrent = Schema<'CurrentDrawerResponseDto'>;
export type DrawerStatusWire = Schema<'DrawerStatusDto'>;
/** OFF-06: a till that may still hold offline sales (the close screen). */
export type DrawerDeviceWarning = Schema<'DrawerDeviceWarningDto'>;
export type DrawerSession = Schema<'DrawerSessionDto'>;
export type DrawerSessionDetail = Schema<'DrawerSessionDetailDto'>;
export type DrawerMovement = Schema<'DrawerMovementDto'>;
export type DrawerTotals = Schema<'DrawerTotalsDto'>;
export type DrawerHistory = Schema<'DrawerHistoryResponseDto'>;
export type CloseDrawerInput = Schema<'CloseDrawerDto'>;

export interface PaymentListFilters {
  readonly from?: string;
  readonly to?: string;
  readonly status?: PaymentRowStatus;
  readonly method?: OrderPaymentMethod;
  readonly scope?: 'own_shift';
  readonly limit?: number;
  readonly offset?: number;
}

/** Query keys under `biz:<id>:finance…`, released with the business. */
export const financeKeys = {
  all: (businessId: string) => ['biz', businessId, 'finance'] as const,
  payments: (businessId: string) => ['biz', businessId, 'finance', 'payments'] as const,
  paymentList: (businessId: string, filters: PaymentListFilters) =>
    ['biz', businessId, 'finance', 'payments', 'list', filters] as const,
  paymentSummary: (businessId: string, from: string, to: string) =>
    ['biz', businessId, 'finance', 'payments', 'summary', from, to] as const,
  payment: (businessId: string, id: string) =>
    ['biz', businessId, 'finance', 'payments', 'one', id] as const,
  drawer: (businessId: string) => ['biz', businessId, 'finance', 'drawer'] as const,
  drawerCurrent: (businessId: string) =>
    ['biz', businessId, 'finance', 'drawer', 'current'] as const,
  /** CQ-3: open/required for the till (under `drawer`, so an open or close refreshes it). */
  drawerStatus: (businessId: string) => ['biz', businessId, 'finance', 'drawer', 'status'] as const,
  drawerHistory: (businessId: string, offset: number) =>
    ['biz', businessId, 'finance', 'drawer', 'history', offset] as const,
  drawerSession: (businessId: string, id: string) =>
    ['biz', businessId, 'finance', 'drawer', 'session', id] as const,
} as const;

const biz = (businessId: string) => ({ businessId });

export async function fetchPaymentSummary(
  client: PolicyClient,
  businessId: string,
  from: string,
  to: string,
): Promise<PaymentSummary> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/payments/summary', {
      params: { path: biz(businessId), query: { from, to } },
    }),
  );
  return res.summary;
}

export async function fetchPaymentList(
  client: PolicyClient,
  businessId: string,
  filters: PaymentListFilters,
): Promise<PaymentListResponse> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/payments', {
      params: {
        path: biz(businessId),
        query: {
          ...(filters.scope
            ? { scope: filters.scope }
            : {
                ...(filters.from ? { from: filters.from } : {}),
                ...(filters.to ? { to: filters.to } : {}),
              }),
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.method ? { method: filters.method } : {}),
          limit: String(filters.limit ?? 20),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

/** One payment as the order page reads it (untyped in the contract; parse with `parsePayment`). */
export async function fetchPaymentRaw(
  client: PolicyClient,
  businessId: string,
  paymentId: string,
): Promise<Record<string, unknown>> {
  const res = (await unwrap(
    client.api.GET('/api/v1/business/{businessId}/payments/{paymentId}', {
      params: { path: { businessId, paymentId } },
    }),
  )) as { payment?: Record<string, unknown> } | undefined;
  return res?.payment ?? {};
}

/** Same-origin path of the payments CSV (MANAGER+, ACCOUNTANT), for a download link. */
export function paymentsExportPath(
  businessId: string,
  query: { from: string; to: string; status?: string; method?: string },
): string {
  const q = new URLSearchParams({ from: query.from, to: query.to });
  if (query.status) q.set('status', query.status);
  if (query.method) q.set('method', query.method);
  return `/api/v1/business/${encodeURIComponent(businessId)}/payments/export?${q.toString()}`;
}

// ── Cash drawer ─────────────────────────────────────────────────────────

export async function fetchDrawerCurrent(
  client: PolicyClient,
  businessId: string,
): Promise<DrawerCurrent> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/cash-drawer/current', {
      params: { path: biz(businessId) },
    }),
  );
}

/**
 * CQ-3: whether a drawer is open and whether cash needs one (`required`:
 * the business's `cashDrawerRequired`, on unless the owner opted out). No
 * figures, so STAFF read it too.
 */
export async function fetchDrawerStatus(
  client: PolicyClient,
  businessId: string,
): Promise<{ open: boolean; required: boolean }> {
  const res: DrawerStatusWire = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/cash-drawer/status', {
      params: { path: biz(businessId) },
    }),
  );
  return { open: res.open === true, required: res.required !== false };
}

export async function fetchDrawerHistory(
  client: PolicyClient,
  businessId: string,
  offset = 0,
  limit = 20,
): Promise<DrawerHistory> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/cash-drawer/history', {
      params: { path: biz(businessId), query: { limit: String(limit), offset: String(offset) } },
    }),
  );
}

export async function fetchDrawerSession(
  client: PolicyClient,
  businessId: string,
  sessionId: string,
): Promise<DrawerSessionDetail> {
  const res = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/cash-drawer/{sessionId}', {
      params: { path: { businessId, sessionId } },
    }),
  );
  return res.session;
}

export async function openDrawer(
  client: PolicyClient,
  businessId: string,
  openingAmount: number,
): Promise<DrawerSessionDetail> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/cash-drawer/open', {
      params: { path: biz(businessId) },
      body: { openingAmount },
    }),
  );
  return res.session;
}

/**
 * Records a manager's "Open drawer" with no sale (`cash_drawer.no_sale`);
 * the till pulses the drawer only after this succeeds.
 */
export async function recordNoSale(
  client: PolicyClient,
  businessId: string,
  input: { reason?: string; printerName?: string },
): Promise<{ recordedAt: string; sessionId: string | null }> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/cash-drawer/no-sale', {
      params: { path: biz(businessId) },
      body: {
        ...(input.reason && { reason: input.reason }),
        ...(input.printerName && { printerName: input.printerName.slice(0, 80) }),
      },
    }),
  );
}

export async function closeDrawer(
  client: PolicyClient,
  businessId: string,
  input: CloseDrawerInput,
): Promise<DrawerSessionDetail> {
  const res = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/cash-drawer/close', {
      params: { path: biz(businessId) },
      body: input,
    }),
  );
  return res.session;
}
