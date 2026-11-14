import type { PaymentView, RefundMethod } from '@ocopus/client-core';

/** Tenders a refund can name directly when no gateway sends it back. */
const DIRECT_METHODS: readonly RefundMethod[] = ['cash', 'upi', 'card'];

/** The payment's gateway, when it is one we can refund through. */
export function refundGateway(payment: PaymentView): 'razorpay' | 'stripe' | null {
  return payment.gateway === 'razorpay' || payment.gateway === 'stripe' ? payment.gateway : null;
}

/**
 * Where a refund goes unless the person picks otherwise (CQ-5, A-6): back
 * the way the money came. A gateway payment goes back through the gateway,
 * an app (Swiggy/Zomato) payment through the app, stored value onto the
 * wallet or voucher, and a manual UPI or card payment by UPI or card, never
 * the drawer's cash (cash for a non-cash payment needs a reason, QA P2-13,
 * so it must be a choice, not the default). Anything else is `other`.
 */
export function defaultRefundMethod(payment: PaymentView): RefundMethod {
  if (payment.method === 'store_credit' || payment.method === 'gift_voucher') return payment.method;
  if (payment.method === 'aggregator') return 'aggregator';
  if (refundGateway(payment)) return 'original';
  return (DIRECT_METHODS as readonly string[]).includes(payment.method)
    ? (payment.method as RefundMethod)
    : 'other';
}
