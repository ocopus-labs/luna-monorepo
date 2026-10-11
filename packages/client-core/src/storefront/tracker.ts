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

/**
 * A table-QR dine-in order (qr-ordering-simple-brief): staff accept it, the
 * kitchen cooks, the table pays at the end. Its tracker has its own copy,
 * four steps and a pay section from Accepted on.
 */
export function isTableQrOrder(order: Pick<TrackedOrder, 'orderSource'>): boolean {
  return order.orderSource === 'customer_qr';
}

export type QrStepId = 'sent' | 'accepted' | 'preparing' | 'served';

const QR_STEPS: readonly { readonly id: QrStepId; readonly label: string; readonly statuses: readonly string[] }[] = [
  { id: 'sent', label: 'Sent', statuses: ['pending_approval'] },
  { id: 'accepted', label: 'Accepted', statuses: ['active'] },
  { id: 'preparing', label: 'Preparing', statuses: ['preparing'] },
  { id: 'served', label: 'Served', statuses: ['ready', 'serving'] },
];

/** Sent · Accepted · Preparing · Served for a table-QR order (brief §3.1 G5). */
export function qrTrackerSteps(order: Pick<TrackedOrder, 'status'>): { id: QrStepId; label: string; state: TrackerStepState }[] {
  const at = order.status === 'completed' ? QR_STEPS.length : QR_STEPS.findIndex((s) => s.statuses.includes(order.status));
  return QR_STEPS.map((s, i) => ({
    id: s.id,
    label: s.label,
    state: at < 0 ? 'upcoming' : i < at ? 'done' : i === at ? 'current' : 'upcoming',
  }));
}

/**
 * Whether the tracker's pay section is offered on a table-QR order (brief
 * §3.1 G6, §8 item 2): from Accepted until the order is closed, while
 * something is still due. Before that there is nothing to pay for (it may
 * be rejected); a closed order only shows its payment line.
 */
export function qrPayOpen(order: Pick<TrackedOrder, 'orderSource' | 'status' | 'paymentStatus' | 'balanceDue'>): boolean {
  return (
    isTableQrOrder(order) &&
    ['active', 'preparing', 'ready', 'serving'].includes(order.status) &&
    ['pending', 'partial'].includes(order.paymentStatus) &&
    order.balanceDue > 0
  );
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

/** The H1 for a table-QR order (brief §3.1 status table). */
function qrHeadline(order: TrackedOrder): string {
  switch (order.status) {
    case 'cancelled':
      return order.cancelledBy === 'customer' ? 'You cancelled this order' : 'The restaurant couldn’t take this order';
    case 'pending_approval':
      return 'Sent to the restaurant';
    case 'active':
      return 'Accepted';
    case 'preparing':
      return 'Preparing your order';
    case 'ready':
    case 'serving':
      return order.tableNumber ? `On its way to Table ${order.tableNumber}` : 'On its way to your table';
    case 'completed':
      return 'Enjoy your meal';
    case 'refunded':
      return 'This order was refunded';
    default:
      return 'Your order';
  }
}

/** The line under a table-QR order's H1. */
function qrDetail(order: TrackedOrder): string {
  switch (order.status) {
    case 'cancelled':
      if (['refunded', 'partially_refunded'].includes(order.paymentStatus)) return 'Your online payment was refunded.';
      if (['paid', 'partial'].includes(order.paymentStatus)) return 'Please ask the staff about your refund.';
      return order.cancelledBy === 'customer' ? 'Nothing was charged.' : 'Nothing was charged. Please ask the staff.';
    case 'pending_approval':
      return 'Waiting for staff to accept it. This usually takes a minute.';
    case 'active':
      return order.estimatedReadyAt
        ? `The kitchen has it. Ready by ${trackerClock(order.estimatedReadyAt, order.business?.timezone)}`
        : 'The kitchen has it.';
    case 'preparing':
      return order.estimatedReadyAt ? `Ready by ${trackerClock(order.estimatedReadyAt, order.business?.timezone)}` : '';
    default:
      return '';
  }
}

/** The H1: one sentence about where the order is. */
export function statusHeadline(order: TrackedOrder): string {
  if (isTableQrOrder(order)) return qrHeadline(order);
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
  if (isTableQrOrder(order)) return qrDetail(order);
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
      // Table QR pays at the end, like any table (brief §4.2): not a warning.
      if (isTableQrOrder(order)) return { label: 'Pay at the end', tone: 'muted' };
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
