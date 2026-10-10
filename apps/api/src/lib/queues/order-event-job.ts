/**
 * The BullMQ job id for an `order-events` job about one order.
 *
 * Shared by `OrderEventListener` (the fast path, right after the order
 * commits) and `OutboxPollerService` (the at-least-once path, a few seconds
 * later from `outbox_events`). Both must build the SAME id for the same
 * event: BullMQ ignores an `add` whose job id already exists, so the second
 * enqueue is a no-op instead of a second usage increment.
 *
 * BullMQ 6 rejects a custom id containing `:` ("Custom Id cannot contain :"),
 * which is what silently killed order-usage metering when this was
 * `order.created:<orderId>`. The separator is `-`, and any `:` that ever
 * reached a component is replaced, so the id is always accepted. The type
 * prefix also keeps it from ever being a bare integer (also rejected).
 *
 * Dedupe only holds while the first job is still in Redis: waiting, active,
 * delayed, or retained after it finished (`removeOnComplete` /
 * `removeOnFail` on the `order-events` queue in `queues.module.ts`).
 */
export function orderEventJobId(type: string, orderId: string): string {
  return `${type}-${orderId}`.replace(/:/g, '_');
}

/**
 * Retention for finished `order-events` jobs, which is also the dedupe window
 * of `orderEventJobId`: a job is kept for 24 hours or until 20,000 newer jobs
 * have finished, whichever comes first.
 */
export const ORDER_EVENTS_KEEP_COMPLETED = { age: 24 * 60 * 60, count: 20_000 };
export const ORDER_EVENTS_KEEP_FAILED = { age: 7 * 24 * 60 * 60, count: 5_000 };
