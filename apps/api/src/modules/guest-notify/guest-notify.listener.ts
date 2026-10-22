import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { OnEvent } from '@nestjs/event-emitter';
import type { Queue } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  DELIVERY_UPDATED_EVENT,
  GUEST_BOOKING_EVENT,
  GUEST_ORDER_PLACED_EVENT,
  GUEST_REVIEW_REPLIED_EVENT,
  ORDER_MONEY_CHANGED_EVENT,
  type DeliveryUpdatedEvent,
  type GuestBookingEvent,
  type GuestOrderPlacedEvent,
  type GuestReviewRepliedEvent,
  type OrderMoneyChangedEvent,
  type OrderStatusChangedEvent,
} from 'src/lib/events';
import {
  GUEST_NOTIFY_QUEUE,
  bookingJobFromOutbox,
  guestNotifyJobId,
  type GuestNotifyEventJob,
  type GuestOrderEvent,
} from './guest-notify-queue';

/**
 * Which guest moment an order status change is (plan §10), or null. Accepted
 * is the move out of waiting; ready matters only to a guest collecting it
 * (delivery has its own moments from the delivery row); a table order's
 * kitchen "ready" is served by staff, so it isn't sent.
 */
export function orderMomentOf(
  previous: string,
  next: string,
  order:
    { orderType?: string | null; orderChannel?: string | null } | undefined,
): GuestOrderEvent | null {
  if (next === 'cancelled') return 'order_cancelled';
  if (
    next === 'active' &&
    (previous === 'pending_approval' || previous === 'pending')
  ) {
    return 'order_accepted';
  }
  if (
    next === 'ready' &&
    order?.orderChannel === 'online' &&
    order.orderType !== 'delivery'
  ) {
    return 'order_ready';
  }
  return null;
}

/** A delivery's status → the guest moment (picked up and in transit are one). */
export function deliveryMomentOf(
  status: string | null,
): GuestOrderEvent | null {
  if (status === 'picked_up' || status === 'in_transit')
    return 'order_out_for_delivery';
  if (status === 'delivered') return 'order_delivered';
  return null;
}

/**
 * Turns committed domain events into guest notification jobs (CX10). Never
 * throws and never blocks the request that emitted: a lost job costs a
 * notification, never an order. One job id per moment, so a repeated event
 * is a no-op while the job is retained (about a week).
 */
@Injectable()
export class GuestNotifyListener {
  private readonly logger = new Logger(GuestNotifyListener.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @InjectQueue(GUEST_NOTIFY_QUEUE)
    private readonly queue?: Queue,
  ) {}

  private async enqueue(
    job: GuestNotifyEventJob,
    jobId: string,
  ): Promise<void> {
    if (!this.queue) return;
    try {
      await this.queue.add('event', job, { jobId });
    } catch (err) {
      this.logger.warn(
        `Guest notification not queued (${job.kind}): ${(err as Error).message}`,
      );
    }
  }

  @OnEvent(GUEST_ORDER_PLACED_EVENT, { async: true })
  async onPlaced(e: GuestOrderPlacedEvent): Promise<void> {
    await this.enqueue(
      {
        kind: 'order',
        event: 'order_placed',
        businessId: e.businessId,
        orderId: e.orderId,
      },
      guestNotifyJobId('order_placed', e.orderId),
    );
  }

  @OnEvent('order.status_changed', { async: true })
  async onStatus(e: OrderStatusChangedEvent): Promise<void> {
    const order = e.order as
      | {
          orderType?: string | null;
          orderChannel?: string | null;
          trackingToken?: string | null;
        }
      | undefined;
    const moment = orderMomentOf(e.previousStatus, e.newStatus, order);
    if (!moment) return;
    await this.enqueue(
      {
        kind: 'order',
        event: moment,
        businessId: e.businessId,
        orderId: e.orderId,
      },
      guestNotifyJobId(moment, e.orderId),
    );
  }

  @OnEvent(DELIVERY_UPDATED_EVENT, { async: true })
  async onDelivery(e: DeliveryUpdatedEvent): Promise<void> {
    if (e.reason !== 'status') return;
    const moment = deliveryMomentOf(e.status);
    if (!moment) return;
    await this.enqueue(
      {
        kind: 'order',
        event: moment,
        businessId: e.businessId,
        orderId: e.orderId,
      },
      guestNotifyJobId(moment, e.orderId),
    );
  }

  /** A refund was recorded: one message per refund row (pending or completed). */
  @OnEvent(ORDER_MONEY_CHANGED_EVENT, { async: true })
  async onMoney(e: OrderMoneyChangedEvent): Promise<void> {
    if (e.cause !== 'refund') return;
    try {
      const refund = await this.prisma.refund.findFirst({
        where: {
          restaurantId: e.businessId,
          status: { in: ['pending', 'completed'] },
          payment: {
            restaurantId: e.businessId,
            deletedAt: null,
            ...(e.orderId
              ? { orderId: e.orderId }
              : e.paymentId
                ? { id: e.paymentId }
                : {}),
          },
        },
        select: { id: true, payment: { select: { orderId: true } } },
        orderBy: { refundedAt: 'desc' },
      });
      const orderId = refund?.payment?.orderId;
      if (!refund || !orderId) return;
      await this.enqueue(
        {
          kind: 'order',
          event: 'refund_started',
          businessId: e.businessId,
          orderId,
          refundId: refund.id,
        },
        guestNotifyJobId('refund_started', orderId, refund.id),
      );
    } catch (err) {
      this.logger.warn(
        `Refund notification skipped: ${(err as Error).message}`,
      );
    }
  }

  /**
   * CX11: an online booking moment, right after its commit. The outbox row
   * written in the same transaction is the safety net; both build the job
   * from the same helper, so the second add is a no-op.
   */
  @OnEvent(GUEST_BOOKING_EVENT, { async: true })
  async onBooking(e: GuestBookingEvent): Promise<void> {
    const job = bookingJobFromOutbox(`booking.${e.moment}`, {
      businessId: e.businessId,
      reservationId: e.reservationId,
    });
    if (job) await this.enqueue(job.data, job.jobId);
  }

  @OnEvent(GUEST_REVIEW_REPLIED_EVENT, { async: true })
  async onReply(e: GuestReviewRepliedEvent): Promise<void> {
    await this.enqueue(
      { kind: 'review_reply', businessId: e.businessId, reviewId: e.reviewId },
      guestNotifyJobId('review_reply', e.reviewId),
    );
  }
}
