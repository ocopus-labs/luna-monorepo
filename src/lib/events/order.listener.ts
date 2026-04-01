import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  OrderCreatedEvent,
  OrderCompletedEvent,
  OrderStatusChangedEvent,
} from './order.events';
import { SubscriptionPlanChangedEvent } from './subscription.events';
import { OrderGateway } from 'src/modules/order/order.gateway';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';

@Injectable()
export class OrderEventListener {
  private readonly logger = new Logger(OrderEventListener.name);

  constructor(
    private readonly orderGateway: OrderGateway,
    private readonly usageTrackingService: UsageTrackingService,
  ) {}

  @OnEvent('order.created')
  async handleOrderCreated(event: OrderCreatedEvent) {
    // Emit WebSocket notification (non-blocking)
    try {
      this.orderGateway.emitOrderCreated(event.businessId, event.order);
    } catch (err) {
      this.logger.warn(`WebSocket emit failed for order.created: ${err}`);
    }

    // Increment usage tracking (non-blocking)
    try {
      await this.usageTrackingService.incrementOrderUsage(event.businessId);
    } catch (err) {
      this.logger.warn(
        `Usage tracking failed for order ${event.orderId}: ${err}`,
      );
    }
  }

  @OnEvent('order.completed')
  async handleOrderCompleted(event: OrderCompletedEvent) {
    this.logger.log(
      `Order completed: ${event.orderNumber} (${event.businessId})`,
    );
  }

  @OnEvent('order.status_changed')
  async handleOrderStatusChanged(event: OrderStatusChangedEvent) {
    try {
      if (event.newStatus === 'completed') {
        this.orderGateway.emitOrderCompleted(event.businessId, event.orderId);
      } else {
        this.orderGateway.emitOrderUpdated(event.businessId, event.order);
      }
    } catch (err) {
      this.logger.warn(`WebSocket emit failed for order status change: ${err}`);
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
