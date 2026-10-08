import type { TrackedOrder } from './model';

/**
 * What the order tracker says (PRD 06 ONL-FR-46..50, -67, -68). Pure, so the
 * copy and the step model are unit-tested and shared by the QR and online
 * flows.
 */

export type TrackerStepState = 'done' | 'current' | 'upcoming';

export interface TrackerStep {
  readonly id: string;
  readonly label: string;
  readonly state: TrackerStepState;
}

const FLOW = ['pending_approval', 'active', 'preparing', 'ready', 'serving', 'completed'] as const;

function stepLabel(id: (typeof FLOW)[number], orderType: string): string {
  switch (id) {
    case 'pending_approval':
      return 'Sent to the restaurant';
    case 'active':
      return 'Accepted';
    case 'preparing':
      return 'Preparing';
    case 'ready':
      return orderType === 'delivery' ? 'Packed' : 'Ready';
    case 'serving':
      return orderType === 'delivery' ? 'Out for delivery' : orderType === 'dine_in' ? 'Served' : 'Picked up';
    case 'completed':
      return 'Completed';
  }
}

export function trackerSteps(order: Pick<TrackedOrder, 'status' | 'orderType'>): TrackerStep[] {
  // Takeaway skips "serving" as its own step (picked up = completed).
  const flow = FLOW.filter((s) => !(s === 'serving' && order.orderType === 'takeaway'));
  const at = flow.indexOf(order.status as (typeof FLOW)[number]);
  return flow.map((id, i) => ({
    id,
    label: stepLabel(id, order.orderType),
    state: at < 0 ? 'upcoming' : i < at || order.status === 'completed' ? 'done' : i === at ? 'current' : 'upcoming',
  }));
}

/** The H1: one sentence about where the order is. */
export function statusHeadline(order: TrackedOrder): string {
  if (order.status === 'cancelled') {
    if (order.expired) return 'This order expired';
    return order.cancelledBy === 'customer' ? 'You cancelled this order' : 'This order was cancelled';
  }
  switch (order.status) {
    case 'pending_approval':
      return 'Waiting for the restaurant to accept';
    case 'active':
      return 'Your order is accepted';
    case 'preparing':
      return 'Preparing your order';
    case 'ready':
      return order.orderType === 'delivery'
        ? 'Packed and waiting for the rider'
        : order.orderType === 'dine_in'
          ? 'Your food is on its way to the table'
          : 'Ready for pickup';
    case 'serving':
      return order.orderType === 'delivery' ? 'Out for delivery' : 'Enjoy your meal';
    case 'completed':
      return 'Order complete';
    case 'refunded':
      return 'This order was refunded';
    default:
      return 'Your order';
  }
}

/** The line under the headline. */
export function statusDetail(order: TrackedOrder): string {
  if (order.status === 'cancelled') {
    if (order.expired) return "It wasn't paid within 30 minutes, so the restaurant didn't start it.";
    if (order.cancelledBy === 'customer') return 'Nothing was charged.';
    if (['paid', 'partial', 'partially_refunded'].includes(order.paymentStatus)) {
      return 'Contact the restaurant about your refund.';
    }
    return "The restaurant couldn't take this order.";
  }
  if (order.status === 'pending_approval') return 'They usually confirm within a few minutes.';
  return '';
}

export type PaymentTone = 'success' | 'warning' | 'muted' | 'destructive';

export interface PaymentLine {
  readonly label: string;
  readonly tone: PaymentTone;
}

/** Payment and refund state (ONL-FR-48). Amounts are formatted by the caller. */
export function paymentLine(order: TrackedOrder, money: (n: number) => string): PaymentLine {
  if (order.awaitingConfirmation) {
    return { label: 'Payment reported · waiting for the restaurant to confirm', tone: 'warning' };
  }
  switch (order.paymentStatus) {
    case 'paid':
      return { label: 'Paid', tone: 'success' };
    case 'partial':
      return {
        label: `${money(order.pricing.total - order.balanceDue)} paid · ${money(order.balanceDue)} due`,
        tone: 'warning',
      };
    case 'partially_refunded':
      return { label: 'Partly refunded', tone: 'muted' };
    case 'refunded':
      return { label: 'Refunded', tone: 'muted' };
    default:
      if (order.status === 'cancelled') return { label: 'Not charged', tone: 'muted' };
      if (order.paymentMethod === 'cash') {
        return {
          label: order.orderType === 'delivery' ? 'Pay on delivery' : 'Pay at pickup',
          tone: 'muted',
        };
      }
      return { label: `${money(order.balanceDue)} to pay`, tone: 'warning' };
  }
}

/** Polling interval (ONL-FR-46, -49): 10 s; 3 s for 2 minutes after a gateway return. */
export function pollIntervalMs(order: TrackedOrder | null, confirmingSince: number | null, now = Date.now()): number | null {
  if (order?.isTerminal) return null;
  if (confirmingSince !== null && now - confirmingSince < 2 * 60_000) return 3_000;
  return 10_000;
}

/** Whether the payment the customer came back from is still unsettled. */
export function stillConfirming(order: TrackedOrder | null): boolean {
  return !!order && !['paid', 'partially_refunded', 'refunded'].includes(order.paymentStatus) && order.status !== 'cancelled';
}

/** The tracker's own path (also the gateway return URL). */
export function trackerPath(token: string): string {
  return `/order/track/${encodeURIComponent(token)}`;
}
