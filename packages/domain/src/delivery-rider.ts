/**
 * The rider link's rules (consumer-pages-plan v2 §4.9, §4.10, §6.2, CX7):
 * which moves a rider may make from `/r/<token>`, when a retried move is
 * already done, when a location ping is accepted, and the delivery steps a
 * guest sees. Pure, so the API (which decides), the rider page (which
 * queues and retries) and the tracker (which explains) agree.
 */

import { canMoveDelivery } from './delivery';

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
