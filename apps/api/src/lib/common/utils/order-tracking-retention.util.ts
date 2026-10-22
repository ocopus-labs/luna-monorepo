/**
 * Tracker link retention (BE-PUB-08, D10), shared by the public tracker
 * (`customer-order`) and the account's order list (`customer-auth`, CX4), so
 * both agree on when an order's link stops working.
 */

/** Orders that have ended: completed, cancelled or refunded. */
export const TERMINAL_ORDER_STATUSES = ['completed', 'cancelled', 'refunded'];

/**
 * BE-PUB-08 (D10): a tracker link shows the order for this many days after
 * the order ends; after that every token route answers 410
 * `TRACKING_EXPIRED` with the business name and slug only.
 */
export const ORDER_TRACKING_TTL_DAYS = 30;

/** An ISO string or Date from the `timestamps` JSON, else null. */
export function stampDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value !== 'string' || value === '') return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t);
}

/** What retention needs to know about an order. */
export interface TrackingRetentionOrder {
  status: string;
  actualCompletionTime?: Date | null;
  timestamps?: unknown;
  updatedAt: Date;
}

/**
 * When an order ended, for tracker retention (BE-PUB-08): the completion
 * time, else the cancel or refund stamp, else its last update. Null while the
 * order is still open.
 */
export function orderTrackingEndedAt(
  order: TrackingRetentionOrder,
): Date | null {
  if (!TERMINAL_ORDER_STATUSES.includes(order.status)) return null;
  const stamps = (order.timestamps ?? {}) as Record<string, unknown>;
  return (
    order.actualCompletionTime ??
    stampDate(stamps.cancelledAt) ??
    stampDate(stamps.refundedAt) ??
    stampDate(stamps.completedAt) ??
    order.updatedAt
  );
}

/** Whether a tracker link for this order has passed its retention (D10). */
export function orderTrackingExpired(
  order: TrackingRetentionOrder,
  now: Date = new Date(),
): boolean {
  const endedAt = orderTrackingEndedAt(order);
  return (
    !!endedAt &&
    now.getTime() - endedAt.getTime() > ORDER_TRACKING_TTL_DAYS * 86_400_000
  );
}
