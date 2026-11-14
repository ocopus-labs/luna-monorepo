import { ApiError } from '@ocopus/contract';
import { expectedTenderOf } from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { formatUserTime } from '../format/date';
import { formatMoney } from '../format/money';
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
      return m.store_track_step_sent_restaurant();
    case 'active':
      return m.store_track_step_accepted();
    case 'preparing':
      return m.store_track_step_preparing();
    case 'ready':
      return orderType === 'delivery' ? m.store_track_step_packed() : m.store_track_step_ready();
    case 'serving':
      return orderType === 'delivery'
        ? m.store_track_step_out()
        : orderType === 'dine_in'
          ? m.store_track_step_served()
          : m.store_track_step_picked_up();
    case 'completed':
      return m.store_track_step_completed();
  }
}

export function trackerSteps(order: Pick<TrackedOrder, 'status' | 'orderType'>): TrackerStep[] {
  // Takeaway skips "serving" as its own step (picked up = completed); a
  // takeaway the kitchen finished but not paid for yet is still "Ready".
  const flow = FLOW.filter((s) => !(s === 'serving' && order.orderType === 'takeaway'));
  const status = order.status === 'serving' && !flow.includes('serving') ? 'ready' : order.status;
  const at = flow.indexOf(status as (typeof FLOW)[number]);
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

const QR_STEPS: readonly { readonly id: QrStepId; readonly label: () => string; readonly statuses: readonly string[] }[] = [
  { id: 'sent', label: m.store_track_step_sent, statuses: ['pending_approval'] },
  { id: 'accepted', label: m.store_track_step_accepted, statuses: ['active'] },
  { id: 'preparing', label: m.store_track_step_preparing, statuses: ['preparing'] },
  { id: 'served', label: m.store_track_step_served, statuses: ['ready', 'serving'] },
];

/** Sent · Accepted · Preparing · Served for a table-QR order (brief §3.1 G5). */
export function qrTrackerSteps(order: Pick<TrackedOrder, 'status'>): { id: QrStepId; label: string; state: TrackerStepState }[] {
  const at = order.status === 'completed' ? QR_STEPS.length : QR_STEPS.findIndex((s) => s.statuses.includes(order.status));
  return QR_STEPS.map((s, i) => ({
    id: s.id,
    label: s.label(),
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
 * A pay-at-pickup order the kitchen finished (`serving`) is still waiting
 * while money is due (QA P2-5).
 */
export function readyToCollect(
  order: Pick<TrackedOrder, 'orderType' | 'status'> & { readonly balanceDue?: number },
): boolean {
  if (!isCounterOrder(order)) return false;
  return order.status === 'ready' || (order.status === 'serving' && (order.balanceDue ?? 0) > 0.004);
}

/** Money still due on an order the restaurant closed or finished (QA P2-5). */
function stillDue(order: Pick<TrackedOrder, 'balanceDue'>): boolean {
  return order.balanceDue > 0.004;
}

/**
 * QA P2-6: the table's bill on a table-QR tracker when the table has more
 * than this order on it ("Table bill ₹1,240 · 3 orders"), else null.
 */
export function tableBillLine(order: Pick<TrackedOrder, 'tableBill' | 'currency' | 'orderSource'>): string | null {
  if (!isTableQrOrder(order) || !order.tableBill || order.tableBill.orders < 2) return null;
  return m.store_track_table_bill({
    amount: formatMoney(order.tableBill.balanceDue, order.currency),
    count: order.tableBill.orders,
  });
}

/** `8:40 pm` in the business's zone (Asia/Kolkata when unknown). */
export function trackerClock(iso: string, timeZone = 'Asia/Kolkata'): string {
  return formatUserTime(iso, { timeZone, dateFormat: 'DD/MM/YYYY', timeFormat: '12h' });
}

/**
 * `8:10–8:25 pm` (CX4, plan §4.11): an arrival window in the business's
 * zone, the shared am/pm said once.
 */
export function trackerWindow(window: { from: string; to: string }, timeZone = 'Asia/Kolkata'): string {
  const from = trackerClock(window.from, timeZone);
  const to = trackerClock(window.to, timeZone);
  const [fromTime, fromPeriod] = from.split(' ');
  const [, toPeriod] = to.split(' ');
  return fromPeriod && fromPeriod === toPeriod ? `${fromTime}–${to}` : `${from}–${to}`;
}

/** The tab title: "Ready · Order 41" at the ready moment, so a background tab says so. */
export function trackerTitle(order: TrackedOrder | null): string {
  if (!order) return m.store_track_your_order();
  const base = m.store_track_order_number({ number: order.callNumber });
  if (readyToCollect(order)) return m.store_track_title_ready({ order: base });
  return order.business ? `${base} · ${order.business.name}` : base;
}

/** The H1 for a table-QR order (brief §3.1 status table). */
function qrHeadline(order: TrackedOrder): string {
  switch (order.status) {
    case 'cancelled':
      return order.cancelledBy === 'customer' ? m.store_track_you_cancelled() : m.store_track_restaurant_declined();
    case 'pending_approval':
      return m.store_track_step_sent_restaurant();
    case 'active':
      return m.store_track_step_accepted();
    case 'preparing':
      return m.store_track_preparing_yours();
    case 'ready':
      return order.tableNumber
        ? m.store_track_on_way_table({ table: order.tableNumber })
        : m.store_track_on_way_your_table();
    case 'serving':
      // Kitchen done: the food is out, the bill is open (QA P2-5).
      return stillDue(order) ? m.store_track_served_pay() : m.store_track_enjoy();
    case 'completed':
      return stillDue(order) ? m.store_track_bill_open() : m.store_track_enjoy();
    case 'refunded':
      return m.store_track_refunded_order();
    default:
      return m.store_track_your_order();
  }
}

/** The line under a table-QR order's H1. */
function qrDetail(order: TrackedOrder): string {
  switch (order.status) {
    case 'cancelled':
      if (['refunded', 'partially_refunded'].includes(order.paymentStatus)) return m.store_track_online_refunded();
      if (['paid', 'partial'].includes(order.paymentStatus)) return m.store_track_ask_refund();
      return order.cancelledBy === 'customer' ? m.store_track_nothing_charged() : m.store_track_nothing_charged_ask();
    case 'pending_approval':
      return m.store_track_waiting_staff();
    case 'active':
      return order.estimatedReadyAt
        ? m.store_track_kitchen_has_it_by({ time: trackerClock(order.estimatedReadyAt, order.business?.timezone) })
        : m.store_track_kitchen_has_it();
    case 'preparing':
      return order.estimatedReadyAt
        ? m.store_track_ready_by({ time: trackerClock(order.estimatedReadyAt, order.business?.timezone) })
        : '';
    case 'serving':
    case 'completed':
      // Never "Enjoy your meal" alone while the bill is open (QA P2-5).
      return stillDue(order)
        ? m.store_track_pay_table({ amount: formatMoney(order.balanceDue, order.currency) })
        : '';
    default:
      return '';
  }
}

/** The H1: one sentence about where the order is. */
export function statusHeadline(order: TrackedOrder): string {
  if (isTableQrOrder(order)) return qrHeadline(order);
  if (order.status === 'cancelled') {
    if (order.expired) return m.store_track_expired();
    return order.cancelledBy === 'customer' ? m.store_track_you_cancelled() : m.store_track_cancelled();
  }
  // CX7 (plan §6.1): once the rider has it, the delivery's own status leads.
  if (order.orderType === 'delivery') {
    if (order.deliveryStatus === 'delivered') return m.store_track_delivered();
    if (order.deliveryStatus === 'in_transit') return m.store_track_on_way_to_you();
    if (order.deliveryStatus === 'picked_up') return m.store_track_rider_has_it();
    if (order.deliveryStatus === 'failed') return m.store_track_delivery_failed();
  }
  switch (order.status) {
    case 'pending_approval':
      return m.store_track_waiting_restaurant();
    case 'active':
      return m.store_track_accepted_yours();
    case 'preparing':
      return m.store_track_preparing_yours();
    case 'ready':
      return order.orderType === 'delivery'
        ? m.store_track_packed_rider()
        : order.orderType === 'dine_in'
          ? order.tableNumber
            ? m.store_track_on_way_table({ table: order.tableNumber })
            : m.store_track_on_way_your_table()
          : m.store_track_ready_collect();
    case 'serving':
      if (order.orderType === 'delivery') return m.store_track_step_out();
      // Kitchen done, not paid: collect and pay at the counter (QA P2-5).
      if (stillDue(order)) return isCounterOrder(order) ? m.store_track_ready_collect() : m.store_track_served_pay();
      return m.store_track_enjoy();
    case 'completed':
      if (stillDue(order) && order.orderType !== 'delivery') return m.store_track_bill_open();
      if (order.orderType === 'dine_in') return m.store_track_enjoy();
      return isCounterOrder(order) ? m.store_track_collected() : m.store_track_complete();
    case 'refunded':
      return m.store_track_refunded_order();
    default:
      return m.store_track_your_order();
  }
}

/** The line under the headline. */
export function statusDetail(order: TrackedOrder): string {
  if (isTableQrOrder(order)) return qrDetail(order);
  if (order.status === 'cancelled') {
    if (order.expired) return m.store_track_expired_detail();
    if (order.cancelledBy === 'customer') return m.store_track_nothing_charged();
    if (['paid', 'partial', 'partially_refunded'].includes(order.paymentStatus)) {
      return m.store_track_contact_refund();
    }
    return m.store_track_declined_detail();
  }
  if (order.status === 'pending_approval') return m.store_track_confirm_soon();
  if (order.orderType === 'delivery' && order.deliveryStatus === 'delivered') return m.store_track_delivered_detail();
  if (order.orderType === 'delivery' && order.deliveryStatus === 'failed') {
    // QA-5: what happens next (the restaurant switched it to pickup, or is deciding).
    return order.deliveryResolution === 'pickup'
      ? m.store_track_delivery_pickup_detail()
      : m.store_track_delivery_failed_detail();
  }
  const zone = order.business?.timezone;
  // QA P2-5: ready or closed with money still due: say where to pay.
  if (
    order.orderType !== 'delivery' &&
    stillDue(order) &&
    (order.status === 'completed' || order.status === 'serving')
  ) {
    return m.store_track_pay_counter({ amount: formatMoney(order.balanceDue, order.currency) });
  }
  if (readyToCollect(order)) {
    return order.business?.hasPublicBoard
      ? m.store_track_show_number_board()
      : m.store_track_show_number();
  }
  if ((order.status === 'active' || order.status === 'preparing') && order.estimatedReadyAt) {
    return m.store_track_ready_by({ time: trackerClock(order.estimatedReadyAt, zone) });
  }
  if (order.status === 'completed' && order.completedAt) {
    const at = trackerClock(order.completedAt, zone);
    return isCounterOrder(order) ? m.store_track_collected_at({ time: at }) : m.store_track_completed_at({ time: at });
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
    return { label: m.store_pay_reported(), tone: 'warning' };
  }
  switch (order.paymentStatus) {
    case 'paid':
      return { label: m.store_pay_paid(), tone: 'success' };
    case 'partial':
      return {
        label: m.store_pay_partial({ paid: money(order.pricing.total - order.balanceDue), due: money(order.balanceDue) }),
        tone: 'warning',
      };
    case 'partially_refunded':
      return { label: m.store_pay_partly_refunded(), tone: 'muted' };
    case 'refunded':
      return { label: m.store_pay_refunded(), tone: 'muted' };
    default:
      if (order.status === 'cancelled') return { label: m.store_pay_not_charged(), tone: 'muted' };
      // Table QR pays at the end, like any table (brief §4.2): not a warning.
      if (isTableQrOrder(order)) return { label: m.store_pay_at_end(), tone: 'muted' };
      // QA-5 P2-4: cash on delivery, on its way: the rider takes the balance.
      if (order.payRider) return { label: m.store_pay_rider({ amount: money(order.balanceDue) }), tone: 'muted' };
      // Cash, UPI or a card at the counter / door (CQ-15): paid in person.
      if (expectedTenderOf(order.paymentMethod)) {
        return {
          label: order.orderType === 'delivery' ? m.store_pay_on_delivery() : m.store_pay_at_pickup(),
          tone: 'muted',
        };
      }
      return { label: m.store_pay_to_pay({ amount: money(order.balanceDue) }), tone: 'warning' };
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

/** The tracker's printable receipt / tax invoice page (CX4). */
export function receiptPath(token: string): string {
  return `${trackerPath(token)}/receipt`;
}
