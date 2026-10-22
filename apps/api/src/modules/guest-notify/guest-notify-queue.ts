import type { GuestPushEvent } from '@ocopus/domain';
import type { PushContent } from 'src/modules/push/push-payload';

/**
 * The guest notification queue (CX10). Jobs carry ids, never contact data:
 * the worker re-reads the order (tenant-scoped) and opens the sealed
 * contact only to send.
 *
 * - `event`: one per moment (order placed, accepted, …, review reply). Sends
 *   the email (Resend idempotency key = job id) and fans the push out.
 * - `push`: one per browser, with the rendered content (business name and
 *   call number only) and the subscription id, never the endpoint or the
 *   tracking link (rebuilt from the order id when sent).
 */
export const GUEST_NOTIFY_QUEUE = 'guest-notify';

export type GuestOrderEvent =
  | 'order_placed'
  | 'order_accepted'
  | 'order_ready'
  | 'order_out_for_delivery'
  | 'order_delivered'
  | 'order_cancelled'
  | 'refund_started';

export type GuestNotifyEventJob =
  | {
      kind: 'order';
      event: GuestOrderEvent;
      businessId: string;
      orderId: string;
      /** refund_started: the refund row (one message per refund). */
      refundId?: string;
    }
  | { kind: 'review_reply'; businessId: string; reviewId: string };

export interface GuestPushSendJob {
  subscriptionId: string;
  /** The tenant the fan-out resolved; the send re-checks the row against it. */
  businessId: string;
  event: GuestPushEvent;
  /**
   * The rendered words. For an order the link is left empty here and
   * rebuilt from `orderId` at send time (the tracker link is a credential).
   */
  content: PushContent;
  orderId?: string;
}

/** BullMQ rejects `:` in a custom id; one id per moment keeps a repeat a no-op. */
export function guestNotifyJobId(
  ...parts: (string | number | undefined)[]
): string {
  return ['gn', ...parts.filter((p) => p !== undefined && p !== '')]
    .join('-')
    .replace(/:/g, '_');
}
