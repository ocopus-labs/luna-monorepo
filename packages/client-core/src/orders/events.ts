/**
 * What an orders-room event can have changed (perf-plan §2.3, §2.4), so a
 * screen refetches only the views the event can move.
 */

export interface OrderEventLike {
  readonly name: string;
  readonly payload: unknown;
}

/** The order status an event carries (`order:*` sends the order, `item:status` nests it). */
export function eventOrderStatus(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const order = (p.order && typeof p.order === 'object' ? p.order : p) as Record<string, unknown>;
  return typeof order.status === 'string' ? order.status : null;
}

/**
 * Could this event change the number of orders waiting for approval?
 *
 * - `item:status` and `order:completed` never do: an order waiting for
 *   approval has no kitchen work and can't be completed.
 * - `order:created` only when the new order waits (QR, online).
 * - `order:updated` when the order waits, or when anything was waiting
 *   (`waiting` > 0, or unknown): an accept or reject arrives as an update
 *   with the new status, so with orders waiting any update may be one. With
 *   none waiting there is nothing to accept, and a new waiting order
 *   announces itself with `order:created`.
 */
export function affectsApprovals(event: OrderEventLike, waiting: number | null): boolean {
  switch (event.name) {
    case 'item:status':
    case 'order:completed':
      return false;
    case 'order:created':
      return eventOrderStatus(event.payload) === 'pending_approval';
    case 'order:updated':
      return (
        eventOrderStatus(event.payload) === 'pending_approval' || waiting === null || waiting > 0
      );
    default:
      return true;
  }
}

/** A batch of coalesced events, or a reconnect (which may have missed any of them). */
export interface OrderEventBatch {
  /** When the first event of the batch arrived (or the room came back), epoch ms. */
  readonly since: number;
  readonly events: readonly OrderEventLike[];
  /** The room came back after a drop (or joined after the screen loaded). */
  readonly reconnect: boolean;
}

/** True when any event in the batch (or a reconnect) could change the approval count. */
export function batchAffectsApprovals(
  batch: OrderEventBatch | undefined,
  waiting: number | null,
): boolean {
  if (!batch || batch.reconnect) return true;
  return batch.events.some((e) => affectsApprovals(e, waiting));
}
