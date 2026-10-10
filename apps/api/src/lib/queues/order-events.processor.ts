import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { LoyaltyService } from 'src/modules/loyalty/loyalty.service';

export interface OrderEventJobData {
  type: 'order.created' | 'order.completed' | 'order.status_changed';
  businessId: string;
  orderId: string;
  orderNumber?: string;
  total?: number;
  customerId?: string | null;
  previousStatus?: string;
  newStatus?: string;
}

@Processor('order-events')
export class OrderEventsProcessor extends WorkerHost {
  private readonly logger = new Logger(OrderEventsProcessor.name);

  constructor(
    private readonly loyaltyService: LoyaltyService,
  ) {
    super();
  }

  async process(job: Job<OrderEventJobData>): Promise<void> {
    const { type, businessId, orderId, orderNumber } = job.data;
    this.logger.log(
      `Processing order-events job ${job.id}: ${type} for order ${orderId} (business ${businessId})`,
    );

    switch (type) {
      case 'order.created':
        await this.handleOrderCreated(job.data);
        break;
      case 'order.completed':
        await this.handleOrderCompleted(job.data);
        break;
      case 'order.status_changed':
        await this.handleOrderStatusChanged(job.data);
        break;
      default:
        this.logger.warn(`Unknown order-events job type: ${type}`);
    }

    this.logger.log(
      `Completed order-events job ${job.id}: ${type} for order ${orderNumber ?? orderId}`,
    );
  }

  /**
   * Nothing to do: the order is counted against the plan inside the order's
   * own transaction (consumeOrderQuota, BE-PA-20). Counting here too, as
   * this used to, double-counted and swallowed errors.
   */
  private async handleOrderCreated(_data: OrderEventJobData): Promise<void> {}

  private async handleOrderCompleted(data: OrderEventJobData): Promise<void> {
    // Award loyalty points if customer is linked
    if (data.customerId) {
      try {
        await this.loyaltyService.awardPointsForOrder(
          data.businessId,
          data.customerId,
          data.orderId,
        );
      } catch (err) {
        this.logger.warn(
          `Loyalty points failed for order ${data.orderId}: ${err}`,
        );
      }
    }

    // The daily analytics snapshot is no longer rebuilt here (BE-ANA-10):
    // every figure is read live from `src/lib/reporting`, so a refund or a
    // cancellation of a past day can never leave a stale snapshot behind.
  }

  private handleOrderStatusChanged(data: OrderEventJobData): Promise<void> {
    // Deliberately nothing for `completed`: every completion also emits
    // `order.completed`, whose job is the single loyalty path.
    // Re-running it here awarded points twice per
    // completion (INF-08 / CUS-11). Cancellation reversals are handled by
    // LoyaltyOrderListener / CouponOrderListener.
    this.logger.debug(
      `Status change ${data.previousStatus} -> ${data.newStatus} for order ${data.orderId}`,
    );
    return Promise.resolve();
  }
}
