/**
 * The rider link's rules (consumer-pages-plan v2 §4.9, §4.10, §6.2, CX7):
 * which moves a rider may make from `/r/<token>`, when a retried move is
 * already done, when a location ping is accepted, and the delivery steps a
 * guest sees. Pure, so the API (which decides), the rider page (which
 * queues and retries) and the tracker (which explains) agree.
 */

import { canMoveDelivery } from './delivery';
import { haversineKm } from './delivery-rules';

/**
 * The moves a rider may make: every delivery move except assigning (staff
 * only): Picked up → On the way → Delivered, or Couldn't deliver from any of
 * them. `pending` has no rider yet.
 */
export const RIDER_DELIVERY_MOVES = {
  assigned: ['picked_up', 'failed'],
  picked_up: ['in_transit', 'failed'],
  in_transit: ['delivered', 'failed'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** Every status a rider may ask for. */
export const RIDER_TARGET_STATUSES = ['picked_up', 'in_transit', 'delivered', 'failed'] as const;
export type RiderTargetStatus = (typeof RIDER_TARGET_STATUSES)[number];

export function isRiderTargetStatus(value: unknown): value is RiderTargetStatus {
  return typeof value === 'string' && (RIDER_TARGET_STATUSES as readonly string[]).includes(value);
}

/** The moves open to a rider from `status` (empty once it ended or before a driver). */
export function riderMovesFrom(status: string): readonly RiderTargetStatus[] {
  return (RIDER_DELIVERY_MOVES as Record<string, readonly RiderTargetStatus[]>)[status] ?? [];
}

export function canRiderMove(from: string, to: string): boolean {
  return riderMovesFrom(from).includes(to as RiderTargetStatus) && canMoveDelivery(from, to);
}

/** The forward flow, for "is this retried move already done?". */
const FORWARD_FLOW = ['pending', 'assigned', 'picked_up', 'in_transit', 'delivered'] as const;

/**
 * A rider's move that is already done, so a retry (a queued move sent again
 * after the answer was lost offline) succeeds instead of failing: the
 * delivery is at that status, or past it on the forward flow (a queued
 * "Picked up" arriving after "On the way"). A move the delivery went another
 * way from (queued "Delivered" on a failed delivery) is not settled.
 */
export function riderMoveSettled(current: string, requested: string): boolean {
  if (current === requested) return true;
  const at = FORWARD_FLOW.indexOf(current as (typeof FORWARD_FLOW)[number]);
  const want = FORWARD_FLOW.indexOf(requested as (typeof FORWARD_FLOW)[number]);
  return at !== -1 && want !== -1 && at >= want;
}

/** The rider's big next button: the forward move from here, else null. */
export function riderNextMove(status: string): Exclude<RiderTargetStatus, 'failed'> | null {
  const next = riderMovesFrom(status).find((s) => s !== 'failed');
  return (next as Exclude<RiderTargetStatus, 'failed'> | undefined) ?? null;
}

// ── Live location (plan §4.10) ────────────────────────────────────────

/** A rider's point is accepted only while the food is with them. */
export const RIDER_LOCATION_STATUSES = ['picked_up', 'in_transit'] as const;

export function riderLocationAccepted(status: string): boolean {
  return (RIDER_LOCATION_STATUSES as readonly string[]).includes(status);
}

/** The rider page posts at most this often while sharing. */
export const RIDER_LOCATION_INTERVAL_MS = 15_000;

/** A fix less precise than this (metres) is not sent: it would mislead the guest. */
export const RIDER_LOCATION_MAX_ACCURACY_M = 500;

/**
 * The guest's view of the rider's point is rounded to this many decimals
 * (~110 m of latitude), never the rider's ~1 m fix (CX8 privacy follow-up):
 * a tracker link can be forwarded, and a precise moving dot near the end of
 * the trip shows the guest's door.
 */
export const RIDER_GUEST_DECIMALS = 3;

/**
 * Within this many metres of the drop point the guest's tracker stops getting
 * the rider's point at all and says "Arriving" instead (CX8).
 */
export const RIDER_ARRIVING_M = 150;

export type GuestRiderView =
  | { readonly kind: 'point'; readonly lat: number; readonly lng: number }
  | { readonly kind: 'arriving' }
  /** No drop pin to measure "arriving" against: the guest gets no point at all. */
  | { readonly kind: 'hidden' };

const roundTo = (v: number, decimals: number) => {
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
};

/**
 * What a guest may see of a fresh rider point: rounded to
 * {@link RIDER_GUEST_DECIMALS}, or just "arriving" once the exact point is
 * within {@link RIDER_ARRIVING_M} of the drop pin, or nothing without a drop
 * pin. The distance is measured on the exact points (server-side only); the
 * guest never gets either.
 */
export function guestRiderView(
  rider: { readonly lat: number; readonly lng: number },
  drop: { readonly lat: number; readonly lng: number } | null | undefined,
): GuestRiderView {
  // Without a drop pin a rounded dot would still follow the rider to the
  // door: send nothing (the tracker map needs the pin anyway).
  if (!drop || !Number.isFinite(drop.lat) || !Number.isFinite(drop.lng)) return { kind: 'hidden' };
  const metres = haversineKm([rider.lat, rider.lng], [drop.lat, drop.lng]) * 1000;
  if (metres < RIDER_ARRIVING_M) return { kind: 'arriving' };
  return {
    kind: 'point',
    lat: roundTo(rider.lat, RIDER_GUEST_DECIMALS),
    lng: roundTo(rider.lng, RIDER_GUEST_DECIMALS),
  };
}

/** Why a rider couldn't deliver (the staff board shows the words). */
export const RIDER_FAIL_REASONS = ['unreachable', 'wrong_address', 'refused', 'closed', 'other'] as const;
export type RiderFailReason = (typeof RIDER_FAIL_REASONS)[number];

/** The reason as staff read it on the board (English, as staff-entered reasons are stored). */
export const RIDER_FAIL_REASON_TEXT: Readonly<Record<RiderFailReason, string>> = {
  unreachable: 'Customer not reachable',
  wrong_address: 'Address not found',
  refused: 'Customer refused the order',
  closed: 'Nobody at the address',
  other: 'Rider couldn’t deliver',
};

// ── The guest's delivery steps (plan §6.1) ────────────────────────────

export type DeliveryStepId = 'placed' | 'preparing' | 'picked_up' | 'on_the_way' | 'delivered';
export type StepState = 'done' | 'current' | 'upcoming';

export interface DeliveryStepInput {
  /** The order's status (`pending_approval`, `active`, `preparing`, `ready`, `completed`, …). */
  readonly orderStatus: string;
  /** The delivery's status, or null before it exists. */
  readonly deliveryStatus: string | null;
}

/**
 * The tracker's steps for a delivery order: Placed → Preparing → Picked up →
 * On the way → Delivered. The delivery's own status leads once the rider
 * has it; before that the order's (accepted and cooking = Preparing).
 */
export function deliverySteps(input: DeliveryStepInput): { id: DeliveryStepId; state: StepState }[] {
  const ids: DeliveryStepId[] = ['placed', 'preparing', 'picked_up', 'on_the_way', 'delivered'];
  const d = input.deliveryStatus;
  let current: number;
  if (d === 'delivered' || input.orderStatus === 'completed') current = 5;
  else if (d === 'in_transit') current = 3;
  else if (d === 'picked_up') current = 2;
  else if (['active', 'preparing', 'ready', 'serving'].includes(input.orderStatus)) current = 1;
  else current = 0;
  return ids.map((id, i) => ({
    id,
    state: i < current ? 'done' : i === current ? 'current' : 'upcoming',
  }));
}

// ── Settling a delivery (QA-5) ────────────────────────────────────────

/**
 * How a rider records the money taken at the door ("Collected ₹X — Cash /
 * UPI"). Cash goes into the money system as a cash payment (drawer or late
 * cash), UPI as a UPI payment a manager verifies.
 */
export const RIDER_COLLECT_METHODS = ['cash', 'upi'] as const;
export type RiderCollectMethod = (typeof RIDER_COLLECT_METHODS)[number];

export function isRiderCollectMethod(value: unknown): value is RiderCollectMethod {
  return typeof value === 'string' && (RIDER_COLLECT_METHODS as readonly string[]).includes(value);
}

/**
 * Checkout methods the guest pays at the door or the counter (cash, UPI to
 * the business's own QR, a card on delivery): the rider collects cash and UPI.
 * Anything else (`online`, the business's gateway) is paid online; a rider
 * never collects it unless staff converted the order to cash on delivery.
 */
export const PAY_AT_DOOR_METHODS = ['cash', 'upi', 'card'] as const;
export type PayAtDoorMethod = (typeof PAY_AT_DOOR_METHODS)[number];

/**
 * The till tender a guest's checkout method says to expect (CQ-15): "UPI
 * expected" opens the payment on UPI, whose QR carries the exact amount.
 * Null for a method paid online (or none chosen).
 */
export function expectedTenderOf(method: unknown): PayAtDoorMethod | null {
  return typeof method === 'string' &&
    (PAY_AT_DOOR_METHODS as readonly string[]).includes(method)
    ? (method as PayAtDoorMethod)
    : null;
}

/**
 * Whether the guest's checkout method is paid at the door. No method (a till
 * order, an order from before the field existed) is paid in person too.
 */
export function isPayAtDoorMethod(method: string | null | undefined): boolean {
  if (!method) return true;
  return (PAY_AT_DOOR_METHODS as readonly string[]).includes(method);
}

/**
 * Delivery statuses that keep a settled order open (QA-5): the rider has the
 * food, or a failed delivery waits for staff's decision. A delivery nobody
 * was assigned to doesn't hold the order (a business that doesn't use the
 * board keeps closing paid orders at kitchen done).
 */
export const ORDER_HOLDING_DELIVERY_STATUSES = ['assigned', 'picked_up', 'in_transit', 'failed'] as const;

/**
 * What staff decided about a failed delivery. `pickup`: the guest collects it
 * from the restaurant. Sending it again puts the delivery back to `assigned`;
 * cancelling cancels the order (no resolution needed on the row).
 */
export const DELIVERY_RESOLUTIONS = ['pickup'] as const;
export type DeliveryResolution = (typeof DELIVERY_RESOLUTIONS)[number];

export function deliveryHoldsOrder(status: string | null | undefined, resolution?: string | null): boolean {
  if (!status) return false;
  if (status === 'failed' && resolution) return false;
  return (ORDER_HOLDING_DELIVERY_STATUSES as readonly string[]).includes(status);
}

/**
 * A failed delivery waiting for staff (the board's "Needs action"): cancel
 * and refund, send it again, or switch to pickup. Nothing to decide once the
 * order is cancelled or a resolution is recorded.
 */
export function deliveryNeedsAction(input: {
  readonly status: string;
  readonly resolution?: string | null;
  readonly orderStatus: string;
}): boolean {
  return input.status === 'failed' && !input.resolution && input.orderStatus !== 'cancelled';
}

/**
 * Why a delivery can't go out yet (QA-5 P1-1), or null: the restaurant hasn't
 * accepted the order (the kitchen never saw it), or the guest chose to pay
 * online and hasn't (a rider must never be told to collect it).
 */
export type DispatchBlock = 'not_accepted' | 'awaiting_online_payment';

export function deliveryDispatchBlock(order: {
  readonly status: string;
  readonly paymentMethod?: string | null;
  readonly balanceDue: number | string | null | undefined;
}): DispatchBlock | null {
  if (order.status === 'pending_approval') return 'not_accepted';
  const due = Number(order.balanceDue ?? 0);
  if (!isPayAtDoorMethod(order.paymentMethod) && Number.isFinite(due) && due > 0.004) {
    return 'awaiting_online_payment';
  }
  return null;
}

/** The amount a rider types matches the balance due (to the paisa). */
export function collectionMatches(amount: number, due: number): boolean {
  return Number.isFinite(amount) && Number.isFinite(due) && Math.abs(amount - due) < 0.005;
}
