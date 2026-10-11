import { ApiError } from '@ocopus/contract';
import { formatUserTime } from '../format/date';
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

/** Collected at the counter (takeaway, pickup): not dine-in, not delivery. */
export function isCounterOrder(order: Pick<TrackedOrder, 'orderType'>): boolean {
  return order.orderType !== 'dine_in' && order.orderType !== 'delivery';
}

/**
 * The ready moment (brief §5.1.2): a counter order waiting to be collected.
 * The tracker shows the call number large and alerts the guest once (D13).
 */
export function readyToCollect(order: Pick<TrackedOrder, 'orderType' | 'status'>): boolean {
  return order.status === 'ready' && isCounterOrder(order);
}

/** `8:40 pm` in the business's zone (Asia/Kolkata when unknown). */
export function trackerClock(iso: string, timeZone = 'Asia/Kolkata'): string {
  return formatUserTime(iso, { timeZone, dateFormat: 'DD/MM/YYYY', timeFormat: '12h' });
}

/** The tab title: "Ready · Order 41" at the ready moment, so a background tab says so. */
export function trackerTitle(order: TrackedOrder | null): string {
  if (!order) return 'Your order';
  const base = `Order ${order.callNumber}`;
  if (readyToCollect(order)) return `Ready · ${base}`;
  return order.business ? `${base} · ${order.business.name}` : base;
}

/** The H1: one sentence about where the order is. */
export function statusHeadline(order: TrackedOrder): string {
  if (order.status === 'cancelled') {
    if (order.expired) return 'This order expired';
    return order.cancelledBy === 'customer' ? 'You cancelled this order' : 'This order was cancelled';
  }
  switch (order.status) {
    case 'pending_approval':
      return 'Waiting for the restaurant to accept your order';
    case 'active':
      return 'Your order is accepted';
    case 'preparing':
      return 'Preparing your order';
    case 'ready':
      return order.orderType === 'delivery'
        ? 'Packed and waiting for the rider'
        : order.orderType === 'dine_in'
          ? order.tableNumber
            ? `On its way to Table ${order.tableNumber}`
            : 'On its way to your table'
          : 'Ready. Collect at the counter';
    case 'serving':
      return order.orderType === 'delivery' ? 'Out for delivery' : 'Enjoy your meal';
    case 'completed':
      if (order.orderType === 'dine_in') return 'Enjoy your meal';
      return isCounterOrder(order) ? 'Collected' : 'Order complete';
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
  const zone = order.business?.timezone;
  if (readyToCollect(order)) {
    return order.business?.hasPublicBoard
      ? 'Show this number at the counter. It’s on the screen by the counter too.'
      : 'Show this number at the counter.';
  }
  if ((order.status === 'active' || order.status === 'preparing') && order.estimatedReadyAt) {
    return `Ready by ${trackerClock(order.estimatedReadyAt, zone)}`;
  }
  if (order.status === 'completed' && order.completedAt) {
    const at = trackerClock(order.completedAt, zone);
    return isCounterOrder(order) ? `Collected at ${at}` : `Completed at ${at}`;
  }
  return '';
}

/** What an expired link may show (BE-PUB-08): the business's name and slug only. */
export interface ExpiredTracker {
  readonly name: string;
  readonly slug: string;
}

/**
 * A 410 `TRACKING_EXPIRED` from a tracker route (D10): the order ended over
 * 30 days ago. Null for any other error.
 */
export function trackingExpiredOf(err: unknown): ExpiredTracker | null {
  if (!(err instanceof ApiError) || (err.code !== 'TRACKING_EXPIRED' && err.status !== 410)) return null;
  const details = (err.details && typeof err.details === 'object' ? err.details : {}) as Record<string, unknown>;
  const b = (details.business && typeof details.business === 'object' ? details.business : {}) as Record<
    string,
    unknown
  >;
  return {
    name: typeof b.name === 'string' ? b.name : '',
    slug: typeof b.slug === 'string' ? b.slug : '',
  };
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

/**
 * Polling interval (ONL-FR-46, -49): 10 s; 3 s for 2 minutes after a gateway
 * return. In a hidden tab (D12) 30 s until the order is ready, so the title
 * and the vibration can fire on return, then paused until the tab is back.
 * Never once terminal.
 */
export function pollIntervalMs(
  order: TrackedOrder | null,
  confirmingSince: number | null,
  now = Date.now(),
  hidden = false,
): number | null {
  if (order?.isTerminal) return null;
  if (hidden) return order && (order.status === 'ready' || order.status === 'serving') ? null : 30_000;
  if (confirmingSince !== null && now - confirmingSince < 2 * 60_000) return 3_000;
  return 10_000;
}

/** "Can't refresh right now" shows after this long without a successful fetch. */
export const TRACKER_STALE_MS = 30_000;

/** Whether the payment the customer came back from is still unsettled. */
export function stillConfirming(order: TrackedOrder | null): boolean {
  return !!order && !['paid', 'partially_refunded', 'refunded'].includes(order.paymentStatus) && order.status !== 'cancelled';
}

/** The tracker's own path (also the gateway return URL). */
export function trackerPath(token: string): string {
  return `/order/track/${encodeURIComponent(token)}`;
}
