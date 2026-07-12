import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  OrderCreatedEvent,
  OrderCompletedEvent,
  OrderStatusChangedEvent,
} from './order.events';
import { SubscriptionPlanChangedEvent } from './subscription.events';
import { OrderGateway } from 'src/modules/order/order.gateway';

@Injectable()
export class OrderEventListener {
  private readonly logger = new Logger(OrderEventListener.name);

  constructor(
    private readonly orderGateway: OrderGateway,
    @InjectQueue('order-events') private readonly orderEventsQueue: Queue,
  ) {}

  @OnEvent('order.created')
  async handleOrderCreated(event: OrderCreatedEvent) {
    // Emit WebSocket notification synchronously (real-time requirement)
    try {
      this.orderGateway.emitOrderCreated(event.businessId, event.order);
    } catch (err) {
      this.logger.warn(`WebSocket emit failed for order.created: ${err}`);
    }

    // Queue async work (usage tracking, analytics)
    try {
      await this.orderEventsQueue.add(
        'order.created',
        {
          type: 'order.created',
          businessId: event.businessId,
          orderId: event.orderId,
          orderNumber: event.orderNumber,
          total: event.total,
        },
        { jobId: `order.created:${event.orderId}` },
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
