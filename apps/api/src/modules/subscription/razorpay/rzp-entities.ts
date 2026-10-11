import { fromUnix, maskRzpMethod } from 'src/lib/billing';
import type {
  GatewayPaymentV2,
  GatewayPlanV2,
  GatewaySubscriptionV2,
} from '../billing-gateway';

/**
 * Razorpay entities (API responses and webhook `payload.*.entity`) to our
 * normalised shapes. One mapper for the client, the fake and the webhook, so
 * a field Razorpay renames is fixed in one place.
 */

type Json = Record<string, unknown>;

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** Razorpay sends `notes: []` when empty; we only keep string values. */
export function notesOf(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v as Json)) {
    if (typeof val === 'string') out[k] = val;
    else if (typeof val === 'number') out[k] = String(val);
  }
  return out;
}

export function toSubscription(e: Json): GatewaySubscriptionV2 {
  return {
    id: str(e.id) ?? '',
    status: str(e.status) ?? 'created',
    planId: str(e.plan_id) ?? '',
    customerId: str(e.customer_id),
    currentStart: fromUnix(e.current_start),
    currentEnd: fromUnix(e.current_end),
    chargeAt: fromUnix(e.charge_at),
    startAt: fromUnix(e.start_at),
    endedAt: fromUnix(e.ended_at),
    createdAt: fromUnix(e.created_at),
    paidCount: num(e.paid_count) ?? 0,
    remainingCount: num(e.remaining_count),
    totalCount: num(e.total_count),
    notes: notesOf(e.notes),
    shortUrl: str(e.short_url),
    paymentMethod: str(e.payment_method),
  };
}

export function toPayment(e: Json): GatewayPaymentV2 {
  const card = e.card && typeof e.card === 'object' ? (e.card as Json) : null;
  const masked = maskRzpMethod({
    method: e.method,
    vpa: e.vpa,
    bank: e.bank,
    card: card ? { network: card.network, last4: card.last4 } : null,
  });
  return {
    id: str(e.id) ?? '',
    status: str(e.status) ?? 'created',
    amountPaise: Math.max(0, num(e.amount) ?? 0),
    currency: (str(e.currency) ?? 'INR').toUpperCase(),
    method: masked.method,
    // A stored (minimised) entity keeps only the masked label.
    masked: str(e.masked) ?? masked.masked,
    feePaise: num(e.fee),
    feeTaxPaise: num(e.tax),
    createdAt: fromUnix(e.created_at),
    invoiceId: str(e.invoice_id),
    errorCode: str(e.error_code),
  };
}

export function toPlan(e: Json): GatewayPlanV2 {
  const item = e.item && typeof e.item === 'object' ? (e.item as Json) : {};
  return {
    planId: str(e.id) ?? '',
    period: str(e.period) ?? '',
    interval: num(e.interval) ?? 0,
    amountPaise: num(item.amount) ?? 0,
    currency: (str(item.currency) ?? '').toUpperCase(),
    name: str(item.name),
    notes: notesOf(e.notes),
  };
}
