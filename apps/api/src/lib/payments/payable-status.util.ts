/**
 * The order payment statuses a guest payment may start from (CH-1b, shared
 * by every public path since CH-2b): nothing paid yet, or partly paid (a
 * split, some cash at the counter). `paid`, `partially_refunded` and
 * `refunded` orders are settled: a refund doesn't reopen a bill to the guest.
 */
export const PAYABLE_ORDER_PAYMENT_STATUSES = ['pending', 'partial'] as const;

/** Whether an order's payment status still takes a guest payment. */
export function isPayableOrderPaymentStatus(
  paymentStatus: string | null | undefined,
): boolean {
  return (PAYABLE_ORDER_PAYMENT_STATUSES as readonly string[]).includes(
    String(paymentStatus),
  );
}
