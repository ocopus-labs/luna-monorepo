/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- the Razorpay SDK types refunds as any */
import type { BusinessId } from '@ocopus/domain';
import type { Refund } from '@prisma/client';
import { toGatewayMinorUnits, withGatewayTimeout } from 'src/lib/payments';
import type { GatewayName, RefundDeps } from './refund.types';

/** One gateway refund call for a refund row. */
export interface GatewayRefundSend {
  businessId: BusinessId;
  gateway: GatewayName;
  /** The charge being refunded: its gateway id and its own currency. */
  charge: { gatewayPaymentId: string | null; currency: string };
  refund: Refund;
  resume: boolean;
}

/** What the gateway said about the refund. */
export interface GatewayRefundResult {
  id: string;
  status: string;
}

/** The call's parameters, derived once from the row and its charge. */
interface RefundCall {
  key: string;
  amount: number;
  gatewayPaymentId: string;
  currency: string;
}

function refundCallOf(send: GatewayRefundSend): RefundCall {
  const { refund, charge } = send;
  return {
    key: refund.idempotencyKey ?? `refund:${refund.id}`,
    amount: Number(refund.amount),
    // The caller has checked it is set.
    gatewayPaymentId: String(charge.gatewayPaymentId),
    currency: charge.currency,
  };
}

/** Razorpay has no idempotency header on refunds: look it up by key first. */
async function sendRazorpayRefund(
  rzp: NonNullable<RefundDeps['razorpay']>,
  send: GatewayRefundSend,
  call: RefundCall,
): Promise<GatewayRefundResult> {
  const { businessId, refund } = send;
  const existing = await withGatewayTimeout(
    rzp.findRefundByKeyForBusiness(businessId, call.gatewayPaymentId, call.key),
    'Razorpay refund lookup',
  );
  const created =
    existing ??
    (await withGatewayTimeout(
      rzp.createRefundForBusiness(
        businessId,
        call.gatewayPaymentId,
        { amount: call.amount, currency: call.currency },
        { refund_key: call.key, refund_id: refund.id },
      ),
      'Razorpay refund',
    ));
  return { id: String(created.id), status: String(created.status ?? '') };
}

/**
 * On a resume, Stripe is looked up by `metadata.refund_key` first: its
 * Idempotency-Key expires after 24h, so it can't be the only guard.
 */
async function existingStripeRefund(
  stripe: NonNullable<RefundDeps['stripe']>,
  send: GatewayRefundSend,
  call: RefundCall,
): Promise<GatewayRefundResult | null> {
  if (!send.resume) return null;
  const existing = await withGatewayTimeout(
    stripe.findRefundByKeyForBusiness(
      send.businessId,
      call.gatewayPaymentId,
      call.key,
    ),
    'Stripe refund lookup',
  );
  return existing ? { id: existing.refundId, status: existing.status } : null;
}

async function sendStripeRefund(
  stripe: NonNullable<RefundDeps['stripe']>,
  send: GatewayRefundSend,
  call: RefundCall,
): Promise<GatewayRefundResult> {
  const existing = await existingStripeRefund(stripe, send, call);
  if (existing) return existing;
  const result = await withGatewayTimeout(
    stripe.refundForBusiness(send.businessId, {
      paymentIntentId: call.gatewayPaymentId,
      amount: toGatewayMinorUnits('stripe', call.amount, call.currency),
      idempotencyKey: call.key,
      metadata: { refund_key: call.key, refund_id: send.refund.id },
    }),
    'Stripe refund',
  );
  return { id: result.refundId, status: result.status };
}

/**
 * One gateway refund call for a refund row. Razorpay has no idempotency
 * header on refunds, so it is always looked up by `notes.refund_key` first.
 * On a resume, Stripe is looked up by `metadata.refund_key` too — its
 * Idempotency-Key expires after 24h, so it can't be the only guard.
 *
 * CH-1c: the amount goes out in the smallest unit of the payment's own
 * currency (the one it was charged in), so a refund and its charge agree.
 */
export async function sendGatewayRefund(
  deps: Pick<RefundDeps, 'razorpay' | 'stripe'>,
  send: GatewayRefundSend,
): Promise<GatewayRefundResult> {
  const call = refundCallOf(send);
  if (send.gateway === 'razorpay') {
    return sendRazorpayRefund(deps.razorpay, send, call);
  }
  return sendStripeRefund(deps.stripe, send, call);
}
