import { roundMoney } from './order-payment.util';

/**
 * Revenue = what the customer was invoiced on a settled order, less the
 * credit notes issued against it.
 *
 *  - Orders count when fully paid: `paid` and `partially_refunded`. A fully
 *    `refunded` order nets to zero and is left out.
 *  - Only COMPLETED refunds count (a gateway refund is `pending` until the
 *    gateway confirms it, and may end `failed`).
 *  - A refund reduces revenue by its credit-note value: not the part that
 *    returned a gateway surplus or an order-level over-payment — the invoice
 *    total already reflects those. Rows written before `creditNoteAmount`
 *    existed count in full.
 */
// Statuses whose orders were invoiced (GST) — refunded ones get credit notes —
// and those that count as revenue, from @ocopus/domain.
import {
  REVENUE_PAYMENT_STATUSES,
  INVOICED_PAYMENT_STATUSES,
} from '@ocopus/domain';
export { REVENUE_PAYMENT_STATUSES, INVOICED_PAYMENT_STATUSES };

export interface RefundForReporting {
  amount: unknown;
  creditNoteAmount?: unknown;
  payment: { orderId: string };
}

/** Credit-note value of a completed refund (full amount on legacy rows). */
export function creditNoteValue(refund: {
  amount: unknown;
  creditNoteAmount?: unknown;
}): number {
  const cn = refund.creditNoteAmount;
  return roundMoney(
    cn === null || cn === undefined ? Number(refund.amount) : Number(cn),
  );
}

/** Net revenue per order id: invoice total − credit notes, floored at 0. */
export function netRevenueByOrder(
  orders: Array<{ id: string; pricing: unknown }>,
  refunds: RefundForReporting[],
): Map<string, number> {
  const credited = new Map<string, number>();
  for (const r of refunds) {
    credited.set(
      r.payment.orderId,
      (credited.get(r.payment.orderId) ?? 0) + creditNoteValue(r),
    );
  }
  const out = new Map<string, number>();
  for (const o of orders) {
    const total = Number((o.pricing as { total?: unknown } | null)?.total ?? 0);
    out.set(o.id, roundMoney(Math.max(0, total - (credited.get(o.id) ?? 0))));
  }
  return out;
}

/** Longest reporting window (days) a revenue query may cover. */
export const MAX_REVENUE_WINDOW_DAYS = 366;
