import { unwrap } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import { minorFromApi } from '../pos/model';

/**
 * BE-POS-06 (Q43): the pending gateway attempt guarding an order, read from
 * the server so every device shows "don't charge the customer again" (PRD 03
 * POS-FR-44/45, PRD 04 ORD-FR-23, -72). The server creates and arms it; the
 * client only reads it, asks the gateway again, or (MANAGER+) clears it.
 */
export interface GatewayAttempt {
  readonly orderId: string;
  readonly gateway: 'stripe' | 'razorpay';
  readonly reference: string;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly startedAt: string;
  readonly armedAt: string | null;
  readonly startedByName: string | null;
}

export type GatewayCheckState = 'settled' | 'failed' | 'pending' | 'none';

export interface GatewayCheck {
  readonly state: GatewayCheckState;
  readonly message: string;
  readonly attempt: GatewayAttempt | null;
  readonly refundRequired: boolean;
}

export const gatewayAttemptKey = (businessId: string, orderId: string) =>
  ['biz', businessId, 'orders', 'gateway-attempt', orderId] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseGatewayAttempt(raw: unknown): GatewayAttempt | null {
  if (!isRecord(raw)) return null;
  const gateway = raw.gateway === 'stripe' || raw.gateway === 'razorpay' ? raw.gateway : null;
  if (!gateway || typeof raw.orderId !== 'string') return null;
  const currency = typeof raw.currency === 'string' ? raw.currency : 'INR';
  return {
    orderId: raw.orderId,
    gateway,
    reference: typeof raw.reference === 'string' ? raw.reference : '',
    amountMinor: minorFromApi(raw.amount ?? 0, currency),
    currency,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
    armedAt: typeof raw.armedAt === 'string' ? raw.armedAt : null,
    startedByName: typeof raw.startedByName === 'string' ? raw.startedByName : null,
  };
}

export function parseGatewayCheck(raw: unknown): GatewayCheck {
  const r = isRecord(raw) ? raw : {};
  const state: GatewayCheckState =
    r.state === 'settled' || r.state === 'failed' || r.state === 'none' ? r.state : 'pending';
  return {
    state,
    message: typeof r.message === 'string' ? r.message : '',
    attempt: parseGatewayAttempt(r.attempt),
    refundRequired: r.refundRequired === true,
  };
}

/** The gateway's name as staff say it. */
export const gatewayLabel = (g: GatewayAttempt['gateway']) => (g === 'stripe' ? 'Stripe' : 'Razorpay');

export async function fetchGatewayAttempt(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<GatewayAttempt | null> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/orders/{orderId}/gateway-attempt', {
      params: { path: { businessId, orderId } },
    }),
  );
  return parseGatewayAttempt(isRecord(raw) ? raw.attempt : null);
}

/** "Check again": the server asks the gateway and settles or clears the attempt. */
export async function checkGatewayAttempt(
  client: PolicyClient,
  businessId: string,
  orderId: string,
): Promise<GatewayCheck> {
  return parseGatewayCheck(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/gateway-attempt/check', {
        params: { path: { businessId, orderId } },
      }),
    ),
  );
}

/** MANAGER+ only; the reason (required, ≤ 500) is audited on the order. */
export async function clearGatewayAttempt(
  client: PolicyClient,
  businessId: string,
  orderId: string,
  reason: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/business/{businessId}/orders/{orderId}/gateway-attempt/clear', {
      params: { path: { businessId, orderId } },
      body: { reason: reason.trim() },
    }),
  );
}

export const GATEWAY_CLEAR_REASON_MAX = 500;
