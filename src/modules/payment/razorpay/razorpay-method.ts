import type { PaymentMethod } from '../interfaces';

/**
 * Razorpay reports payment.method as one of its own names (`netbanking`,
 * `emi`, `cardless_emi`, `paylater`, `upi`, `card`, `wallet`, …). Payment.method
 * must stay within PAYMENT_METHODS (reporting buckets on it), so map to ours
 * and keep Razorpay's raw name alongside as `gatewayMethod`.
 */
const RAZORPAY_TO_PAYMENT_METHOD: Record<string, PaymentMethod> = {
  card: 'card',
  upi: 'upi',
  wallet: 'wallet',
  netbanking: 'net_banking',
  net_banking: 'net_banking',
};

export function normalizeRazorpayMethod(raw: unknown): {
  method: PaymentMethod;
  gatewayMethod: string | null;
} {
  const gatewayMethod =
    typeof raw === 'string' && raw.trim() ? raw.trim().toLowerCase() : null;
  if (!gatewayMethod) return { method: 'razorpay', gatewayMethod: null };
  const mapped = RAZORPAY_TO_PAYMENT_METHOD[gatewayMethod];
  if (mapped) return { method: mapped, gatewayMethod };
  // emi, cardless_emi, paylater, bank_transfer, … — anything we don't model.
  return { method: 'other', gatewayMethod };
}
