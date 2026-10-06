import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import { DeliveryService } from './delivery.service';

/**
 * Closes a cancelled order's delivery (BE-DLV-01) so it leaves the board and
 * frees its driver. Idempotent: a repeated event finds nothing open.
 */
@Injectable()
export class DeliveryOrderListener {
  private readonly logger = new Logger(DeliveryOrderListener.name);

  constructor(private readonly deliveryService: DeliveryService) {}

  @OnEvent('order.status_changed')
  async handleOrderStatusChanged(event: OrderStatusChangedEvent) {
    if (event.newStatus !== 'cancelled') return;
    try {
      await this.deliveryService.closeForCancelledOrder(
        event.businessId,
        event.orderId,
      );
    } catch (err) {
      this.logger.error(
        `Closing the delivery of cancelled order ${event.orderId} failed: ${(err as Error).message}`,
      );
    }
  }
}
