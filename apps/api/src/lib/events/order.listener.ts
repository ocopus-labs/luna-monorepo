import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  OrderCreatedEvent,
  OrderCompletedEvent,
  OrderStatusChangedEvent,
  ORDER_MONEY_CHANGED_EVENT,
  OrderMoneyChangedEvent,
} from './order.events';
import { SubscriptionPlanChangedEvent } from './subscription.events';
import { OrderGateway } from 'src/modules/order/order.gateway';
import { PrismaService } from 'src/modules/prisma/prisma.service';
// The file, not the `src/lib/queues` barrel, which also loads the queue
// processors and their module graph.
import { orderEventJobId } from 'src/lib/queues/order-event-job';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';

@Injectable()
export class OrderEventListener {
  private readonly logger = new Logger(OrderEventListener.name);

  constructor(
    private readonly orderGateway: OrderGateway,
    @InjectQueue('order-events') private readonly orderEventsQueue: Queue,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * BE-ORD-03: a payment, refund, self-report, settlement or void committed.
   * Re-read the order (tenant-scoped; resolving it from the payment when the
   * writer only had the payment id) and push the same `order:updated` the
   * order writers send, so every open screen refetches its money state.
   */
  @OnEvent(ORDER_MONEY_CHANGED_EVENT)
  async handleOrderMoneyChanged(event: OrderMoneyChangedEvent) {
    try {
      let orderId = event.orderId;
      if (!orderId && event.paymentId) {
        const payment = await this.prisma.payment.findFirst({
          where: { id: event.paymentId, restaurantId: event.businessId },
          select: { orderId: true },
        });
        orderId = payment?.orderId ?? null;
      }
      if (!orderId) return;
      const order = await this.prisma.order.findFirst({
        where: { id: orderId, restaurantId: event.businessId },
        include: ORDER_TABLE_INCLUDE,
      });
      if (!order) return;
      this.orderGateway.emitOrderUpdated(event.businessId, order);
    } catch (err) {
      this.logger.warn(
        `WebSocket emit failed for ${event.cause} change on order ${event.orderId ?? event.paymentId}: ${err}`,
      );
    }
  }

  @OnEvent('order.created')
  async handleOrderCreated(event: OrderCreatedEvent) {
    // Emit WebSocket notification synchronously (real-time requirement)
    try {
      this.orderGateway.emitOrderCreated(event.businessId, event.order);
    } catch (err) {
      this.logger.warn(`WebSocket emit failed for order.created: ${err}`);
    }

    // Queue async work (usage tracking, analytics). The outbox poller
    // enqueues the same event again a few seconds later; the shared job id
    // makes that second add a no-op.
    try {
      await this.orderEventsQueue.add(
        'order.created',
        {
          type: 'order.created',
          businessId: event.businessId,
          orderId: event.orderId,
          orderNumber: event.orderNumber,
          total: event.total,
          occurredAt: occurredAt(event.order),
        },
        { jobId: orderEventJobId('order.created', event.orderId) },
      );
    } catch (err) {
      this.logger.warn(
        `Failed to enqueue order-events job for order ${event.orderId}: ${err}`,
      );
    }
  }

  @OnEvent('order.completed')
  async handleOrderCompleted(event: OrderCompletedEvent) {
    this.logger.log(
      `Order completed: ${event.orderNumber} (${event.businessId})`,
    );

    // Queue async analytics work
    try {
      await this.orderEventsQueue.add('order.completed', {
        type: 'order.completed',
        businessId: event.businessId,
        orderId: event.orderId,
        orderNumber: event.orderNumber,
        total: event.total,
        customerId: event.customerId,
      });
    } catch (err) {
      this.logger.warn(
        `Failed to enqueue order-events job for completed order ${event.orderId}: ${err}`,
      );
    }
  }

  @OnEvent('order.status_changed')
  async handleOrderStatusChanged(event: OrderStatusChangedEvent) {
    // Emit WebSocket notification synchronously (real-time requirement)
    try {
      if (event.newStatus === 'completed') {
        this.orderGateway.emitOrderCompleted(event.businessId, event.orderId);
      } else {
        this.orderGateway.emitOrderUpdated(event.businessId, event.order);
      }
    } catch (err) {
      this.logger.warn(`WebSocket emit failed for order status change: ${err}`);
    }

    // Queue async analytics tracking
    try {
      await this.orderEventsQueue.add('order.status_changed', {
        type: 'order.status_changed',
        businessId: event.businessId,
        orderId: event.orderId,
        previousStatus: event.previousStatus,
        newStatus: event.newStatus,
      });
    } catch (err) {
      this.logger.warn(
        `Failed to enqueue order-events job for status change on order ${event.orderId}: ${err}`,
      );
    }
  }

  @OnEvent('subscription.plan_changed')
  async handleSubscriptionPlanChanged(event: SubscriptionPlanChangedEvent) {
    try {
      this.orderGateway.server
        .to(`business:${event.businessId}`)
        .emit('subscription:plan_changed', {
          businessId: event.businessId,
          userId: event.userId,
          previousPlan: event.previousPlan,
          newPlan: event.newPlan,
          isUpgrade: event.isUpgrade,
        });
      this.logger.log(
        `Emitted subscription:plan_changed for business ${event.businessId}`,
      );
    } catch (err) {
      this.logger.warn(
        `WebSocket emit failed for subscription.plan_changed: ${err}`,
      );
    }
  }
}

/** When the order was created (ISO), carried on the job for consumers; now if unknown. */
function occurredAt(order: unknown): string {
  const raw = (order as { createdAt?: unknown } | null)?.createdAt;
  const at =
    raw instanceof Date || typeof raw === 'string' ? new Date(raw) : null;
  return at && !Number.isNaN(at.getTime())
    ? at.toISOString()
    : new Date().toISOString();
}
