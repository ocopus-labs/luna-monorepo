import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import type { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import { CouponService } from './coupon.service';

/**
 * Releases a cancelled order's coupon redemption so it no longer counts
 * against the coupon's total / per-customer limits (CUS-12). Idempotent, so a
 * duplicated status event is harmless.
 */
@Injectable()
export class CouponOrderListener {
  private readonly logger = new Logger(CouponOrderListener.name);

  constructor(private readonly couponService: CouponService) {}

  @OnEvent('order.status_changed')
  async handleOrderStatusChanged(event: OrderStatusChangedEvent) {
    if (event.newStatus !== 'cancelled') return;
    try {
      await this.couponService.releaseRedemptionForOrder(
        event.businessId,
        event.orderId,
      );
    } catch (err) {
      this.logger.error(
        `Coupon release failed for order ${event.orderId}: ${(err as Error).message}`,
      );
    }
  }
}
