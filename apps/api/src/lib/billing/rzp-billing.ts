import { createHmac, timingSafeEqual } from 'crypto';
import { billingConfig } from './billing-config';
import { chargeForPrice, rateBpOf } from './platform-invoice';

/**
 * Pure Razorpay billing helpers (billing-razorpay brief §5, §6, §10).
 * Plain functions, no `@Injectable` (src/lib). Nothing here calls Razorpay.
 */

export type RzpInterval = 'month' | 'year';

/** Razorpay's subscription states (brief §1.1). */
export const RZP_SUBSCRIPTION_STATES = [
  'created',
  'authenticated',
  'active',
  'pending',
  'halted',
  'paused',
  'cancelled',
  'completed',
  'expired',
] as const;
export type RzpSubscriptionState = (typeof RZP_SUBSCRIPTION_STATES)[number];

/**
 * Tie-break for two states seen in the same second (§6.2 step 5): the
 * further-along state wins, so a replayed `activated` can't undo `halted`.
 */
const STATE_RANK: Record<string, number> = {
  created: 0,
  authenticated: 1,
  active: 2,
  pending: 3,
  paused: 4,
  halted: 4,
  cancelled: 5,
  completed: 5,
  expired: 5,
};

export function rzpStateRank(state: string | null | undefined): number {
  return state ? (STATE_RANK[state] ?? -1) : -1;
}

/** Terminal at Razorpay: "cannot be restarted". */
export function rzpStateIsTerminal(state: string | null | undefined): boolean {
  return state === 'cancelled' || state === 'completed' || state === 'expired';
}

/** Unix seconds (Razorpay's timestamps) to a Date; null for 0/absent. */
export function fromUnix(v: unknown): Date | null {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(Math.round(n) * 1000);
}

export function toUnix(d: Date): number {
  return Math.floor(d.getTime() / 1000);
}

// ── Signatures (§10) ─────────────────────────────────────────────────────

function hmacHex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data, 'utf8').digest('hex');
}

/** Constant-time compare of two hex digests; false on any length mismatch. */
function sameHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** `X-Razorpay-Signature` for a raw body (the fake gateway and tests sign with it). */
export function signRzpWebhook(rawBody: string, secret: string): string {
  return hmacHex(secret, rawBody);
}

/**
 * Verify a webhook: HMAC-SHA256 of the **raw** body, against the current
 * secret and then the previous one (rotation). Fails closed: no secret, no
 * signature, or a non-matching one is `null`.
 */
export function verifyRzpWebhookSignature(
  rawBody: string | null | undefined,
  signature: string | null | undefined,
  secrets: { current: string | null; previous?: string | null },
): 'current' | 'previous' | null {
  if (typeof rawBody !== 'string' || !signature) return null;
  const sig = signature.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sig)) return null;
  if (
    secrets.current &&
    sameHex(signRzpWebhook(rawBody, secrets.current), sig)
  ) {
    return 'current';
  }
  if (
    secrets.previous &&
    sameHex(signRzpWebhook(rawBody, secrets.previous), sig)
  ) {
    return 'previous';
  }
  return null;
}

/** Checkout.js handler signature: HMAC(`payment_id|subscription_id`, key secret). */
export function signRzpCheckout(
  paymentId: string,
  subscriptionId: string,
  keySecret: string,
): string {
  return hmacHex(keySecret, `${paymentId}|${subscriptionId}`);
}

export function verifyRzpCheckoutSignature(input: {
  paymentId: string;
  subscriptionId: string;
  signature: string;
  keySecret: string | null;
}): boolean {
  if (!input.keySecret || !input.paymentId || !input.subscriptionId) {
    return false;
  }
  const sig = (input.signature ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sig)) return false;
  return sameHex(
    signRzpCheckout(input.paymentId, input.subscriptionId, input.keySecret),
    sig,
  );
}

// ── Checkout timing (D5) ─────────────────────────────────────────────────

/**
 * A checkout during the trial authorises now and charges at the trial end
 * (`start_at`) when at least `minHours` of trial are left; otherwise null
 * (charge now). Razorpay refuses a `start_at` in the past.
 */
export function trialConversionStartAt(
  trialEnd: Date | null | undefined,
  now: Date,
  minHours: number,
): Date | null {
  if (!trialEnd) return null;
  return trialEnd.getTime() - now.getTime() >= minHours * 3_600_000
    ? trialEnd
    : null;
}

// ── Plans (BE-RZP-04) ────────────────────────────────────────────────────

/** Razorpay's plan period for our interval (always `interval: 1`). */
export function rzpPeriodOf(interval: RzpInterval): 'monthly' | 'yearly' {
  return interval === 'year' ? 'yearly' : 'monthly';
}

export interface RzpPlanShape {
  period: string;
  interval: number;
  amountPaise: number;
  currency: string;
}

/** A Razorpay plan bills exactly what we'd create for this interval. */
export function rzpPlanMatches(
  plan: RzpPlanShape,
  want: { interval: RzpInterval; amountPaise: number; currency: string },
): boolean {
  return (
    plan.period === rzpPeriodOf(want.interval) &&
    plan.interval === 1 &&
    plan.amountPaise === want.amountPaise &&
    plan.currency.toUpperCase() === want.currency.toUpperCase()
  );
}

/** Ids we accept as Razorpay plan ids (`plan_` + 14 alphanumerics). */
export function isRzpPlanId(id: string | null | undefined): boolean {
  return typeof id === 'string' && /^plan_[A-Za-z0-9]{14}$/.test(id);
}

// ── Mandate display (§4.4) ───────────────────────────────────────────────

/**
 * A masked label for the payment method on a Razorpay payment entity:
 * `UPI · r***@okhdfc`, `Visa ·· 4242`, `eMandate · HDFC`. Never the full VPA
 * or card number.
 */
export function maskRzpMethod(payment: {
  method?: unknown;
  vpa?: unknown;
  card?: { network?: unknown; last4?: unknown } | null;
  bank?: unknown;
}): { method: string | null; masked: string | null } {
  const method = typeof payment.method === 'string' ? payment.method : null;
  if (!method) return { method: null, masked: null };
  if (method === 'upi' && typeof payment.vpa === 'string') {
    const [user, handle] = payment.vpa.split('@');
    const masked = user ? `${user.slice(0, 1)}***@${handle ?? ''}` : null;
    return { method, masked: masked ? `UPI · ${masked}` : 'UPI' };
  }
  if (method === 'card' && payment.card) {
    const network =
      typeof payment.card.network === 'string' ? payment.card.network : 'Card';
    const last4 =
      typeof payment.card.last4 === 'string' &&
      /^\d{4}$/.test(payment.card.last4)
        ? payment.card.last4
        : null;
    return { method, masked: last4 ? `${network} ·· ${last4}` : network };
  }
  if (method === 'emandate' || method === 'nach') {
    const bank = typeof payment.bank === 'string' ? payment.bank : null;
    return { method, masked: bank ? `eMandate · ${bank}` : 'eMandate' };
  }
  return { method, masked: null };
}

// ── Amounts (D2, §8.4) ───────────────────────────────────────────────────

/** Ex-GST price → what the Razorpay plan debits (price x (1 + rate), D2). */
export function rzpPlanAmountPaise(pricePaise: number): number {
  const cfg = billingConfig();
  return cfg.pricesTaxExclusive
    ? chargeForPrice(pricePaise, rateBpOf(cfg.gstRatePercent))
    : pricePaise;
}

/** A plan row's ex-GST price for the interval, in paise (0 when unpriced). */
export function planPricePaise(
  plan: { priceMonthly: unknown; priceYearly?: unknown },
  interval: RzpInterval,
): number {
  const price = interval === 'year' ? plan.priceYearly : plan.priceMonthly;
  const n = price == null ? 0 : Number(price);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

export function rzpPlanAmountPaiseFor(
  plan: { priceMonthly: unknown; priceYearly?: unknown },
  interval: RzpInterval,
): number {
  return rzpPlanAmountPaise(planPricePaise(plan, interval));
}

// ── Trial conversions (D5) ───────────────────────────────────────────────

/**
 * How long past the trial end an approved conversion keeps the trial while
 * Razorpay debits and its webhook lands. Bounded: a mandate Razorpay never
 * starts must not extend a trial for ever.
 */
export const RZP_CONVERSION_GRACE_MS = 48 * 3_600_000;

/** The row holds an AutoPay mandate approved for a later start. */
export function hasAuthorizedConversion(row: {
  pendingRzpSubscriptionId?: string | null;
  metadata?: unknown;
}): boolean {
  const meta =
    row.metadata &&
    typeof row.metadata === 'object' &&
    !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};
  return (
    !!row.pendingRzpSubscriptionId && typeof meta.rzpAuthorizedAt === 'string'
  );
}

/** A trial whose approved conversion hasn't started yet still counts as the trial. */
export function conversionKeepsTrial(
  row: {
    trialEnd: Date | null;
    pendingRzpSubscriptionId?: string | null;
    metadata?: unknown;
  },
  now: Date,
): boolean {
  return (
    !!row.trialEnd &&
    hasAuthorizedConversion(row) &&
    now.getTime() < row.trialEnd.getTime() + RZP_CONVERSION_GRACE_MS
  );
}
