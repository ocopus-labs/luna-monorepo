import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import { LoyaltyService } from './loyalty.service';

/**
 * Claws back points when an order is cancelled (or marked refunded).
 *
 * Awarding is not done here: the `order.completed` queue job is the award
 * path, and the ledger's unique `earn:<orderId>` key makes every other caller
 * a no-op. Reversal is keyed `reverse:<orderId>:full`, so a duplicated
 * `order.status_changed` event reverses once.
 */
@Injectable()
export class LoyaltyOrderListener {
  private readonly logger = new Logger(LoyaltyOrderListener.name);

  constructor(private readonly loyaltyService: LoyaltyService) {}

  @OnEvent('order.status_changed')
  async handleOrderStatusChanged(event: OrderStatusChangedEvent) {
    if (event.newStatus !== 'cancelled' && event.newStatus !== 'refunded') {
      return;
    }
    try {
      await this.loyaltyService.reversePointsForOrder(
        event.businessId,
        event.orderId,
        event.newStatus,
      );
    } catch (err) {
      this.logger.error(
        `Loyalty reversal failed for order ${event.orderId}: ${(err as Error).message}`,
      );
    }
  }
}
