/**
 * Arrival windows for guest trackers (consumer-pages-plan v2 §4.11, CX4).
 * An estimate is shown as a window ("8:10–8:25 pm"), never a countdown to
 * the minute: the start is the estimate rounded down to five minutes, the
 * end a fixed spread after it. Pure, so the API (which computes it) and any
 * client agree, and CX5's delivery bands reuse it.
 */

/** Minutes between the two ends of a delivery window. */
export const DELIVERY_ETA_SPREAD_MINUTES = 15;

const MINUTE = 60_000;
const STEP = 5 * MINUTE;

export interface EtaWindow {
  /** ISO start of the window (the estimate, rounded down to 5 minutes). */
  readonly from: string;
  /** ISO end of the window. */
  readonly to: string;
}

/**
 * The window around an estimate: `from` = the estimate rounded down to five
 * minutes, `to` = `from` + `spreadMinutes`. Never starts before `now` (a
 * late order's window slides forward instead of showing a time already
 * past). Null for an invalid estimate or spread.
 */
export function etaWindow(
  estimate: Date,
  spreadMinutes: number = DELIVERY_ETA_SPREAD_MINUTES,
  now?: Date,
): EtaWindow | null {
  const at = estimate.getTime();
  if (!Number.isFinite(at) || !(spreadMinutes > 0)) return null;
  let from = Math.floor(at / STEP) * STEP;
  if (now) {
    const floor = Math.ceil(now.getTime() / STEP) * STEP;
    if (from < floor) from = floor;
  }
  return {
    from: new Date(from).toISOString(),
    to: new Date(from + spreadMinutes * MINUTE).toISOString(),
  };
}

export interface DeliveryEtaInput {
  readonly status: string;
  /** When the order was placed. */
  readonly createdAt: Date;
  /** "Ready by" from the staff accept ETA (#236), else null. */
  readonly readyBy: Date | null;
  /** The business's usual preparation time in minutes, else null. */
  readonly prepMinutes: number | null;
  /** Minutes on the road from the delivery zone (or band), else null. */
  readonly travelMinutes: number | null;
  /** The delivery's own status (`pending`, `assigned`, `picked_up`, …), else null. */
  readonly deliveryStatus: string | null;
  /** When the rider picked it up, else null. */
  readonly pickedUpAt: Date | null;
}

/** Delivery states after which the order is no longer on its way. */
const DELIVERY_ENDED = ['delivered', 'failed', 'cancelled', 'returned'];
/** Order states with no arrival to estimate. */
const ORDER_ENDED = ['completed', 'cancelled', 'refunded'];

/**
 * When a delivery order should arrive (plan §4.11): ready time (the staff
 * accept ETA, else placed + usual prep) plus the zone's minutes on the road;
 * once the rider has it, picked up + those minutes. Null when there is no
 * road estimate (no zone minutes), or the order or delivery has ended.
 */
export function deliveryEta(input: DeliveryEtaInput, now: Date = new Date()): EtaWindow | null {
  if (ORDER_ENDED.includes(input.status)) return null;
  if (input.deliveryStatus && DELIVERY_ENDED.includes(input.deliveryStatus)) return null;
  const travel = input.travelMinutes;
  if (travel === null || !(travel > 0)) return null;
  const onTheRoad =
    input.pickedUpAt && (input.deliveryStatus === 'picked_up' || input.deliveryStatus === 'in_transit');
  const time = (d: Date | null | undefined) => (d instanceof Date ? d.getTime() : Number.NaN);
  const start = onTheRoad
    ? time(input.pickedUpAt)
    : input.readyBy instanceof Date
      ? time(input.readyBy)
      : time(input.createdAt) + Math.max(0, input.prepMinutes ?? 0) * MINUTE;
  if (!Number.isFinite(start)) return null;
  return etaWindow(new Date(start + travel * MINUTE), DELIVERY_ETA_SPREAD_MINUTES, now);
}
