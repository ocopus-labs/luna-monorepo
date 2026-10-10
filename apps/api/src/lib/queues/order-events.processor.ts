import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';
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
  /** ISO time the event happened (the order's creation for `order.created`). */
  occurredAt?: string;
}

@Processor('order-events')
export class OrderEventsProcessor extends WorkerHost {
  private readonly logger = new Logger(OrderEventsProcessor.name);

  constructor(
    private readonly usageTrackingService: UsageTrackingService,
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

  private async handleOrderCreated(data: OrderEventJobData): Promise<void> {
    try {
      await this.usageTrackingService.incrementOrderUsage(
        data.businessId,
        parseOccurredAt(data.occurredAt),
      );
    } catch (err) {
      this.logger.warn(
        `Usage tracking failed for order ${data.orderId}: ${err}`,
      );
    }
  }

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

/** The event time, or undefined (= now) when missing or unparseable. */
function parseOccurredAt(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at;
}
