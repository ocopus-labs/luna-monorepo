import type { BookingEvent, GuestPushEvent } from '@ocopus/domain';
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
  | { kind: 'review_reply'; businessId: string; reviewId: string }
  | {
      /** CX11: an online booking moment (requested / confirmed / cancelled). */
      kind: 'booking';
      event: BookingEvent;
      businessId: string;
      reservationId: string;
    };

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
  /** CX11: a booking push; its tracker link is rebuilt from this id at send time. */
  reservationId?: string;
}

/**
 * The queue's job options, shared by the module's registration and the
 * outbox poller's (CX11 booking rows), so a job behaves the same whichever
 * path added it.
 */
export const GUEST_NOTIFY_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 2000 },
  // Kept a week: also the window in which a repeated event is a no-op.
  removeOnComplete: { age: 7 * 24 * 3600, count: 5000 },
  removeOnFail: { age: 7 * 24 * 3600, count: 1000 },
};

/** The outbox row type of a booking moment → its guest notification job (CX11). */
export function bookingJobFromOutbox(
  type: string,
  payload: unknown,
): { data: GuestNotifyEventJob; jobId: string } | null {
  const moment = type.startsWith('booking.') ? type.slice(8) : '';
  if (!['requested', 'confirmed', 'cancelled'].includes(moment)) return null;
  const p = (payload ?? {}) as Record<string, unknown>;
  if (typeof p.businessId !== 'string' || typeof p.reservationId !== 'string')
    return null;
  const event = `booking_${moment}` as BookingEvent;
  return {
    data: {
      kind: 'booking',
      event,
      businessId: p.businessId,
      reservationId: p.reservationId,
    },
    jobId: guestNotifyJobId(event, p.reservationId),
  };
}

/** BullMQ rejects `:` in a custom id; one id per moment keeps a repeat a no-op. */
export function guestNotifyJobId(
  ...parts: (string | number | undefined)[]
): string {
  return ['gn', ...parts.filter((p) => p !== undefined && p !== '')]
    .join('-')
    .replace(/:/g, '_');
}
