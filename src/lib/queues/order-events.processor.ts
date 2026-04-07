import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';
import { LoyaltyService } from 'src/modules/loyalty/loyalty.service';
import { AnalyticsService } from 'src/modules/analytics/analytics.service';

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
    private readonly usageTrackingService: UsageTrackingService,
    private readonly loyaltyService: LoyaltyService,
    private readonly analyticsService: AnalyticsService,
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
      await this.usageTrackingService.incrementOrderUsage(data.businessId);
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

    // Trigger daily analytics regeneration for today
    try {
      await this.analyticsService.generateDailyAnalytics(
        data.businessId,
        new Date(),
      );
    } catch (err) {
      this.logger.warn(
        `Analytics update failed for order ${data.orderId}: ${err}`,
      );
    }
  }

  private async handleOrderStatusChanged(
    data: OrderEventJobData,
  ): Promise<void> {
    // When an order transitions to completed, treat it like order.completed
    if (data.newStatus === 'completed') {
      await this.handleOrderCompleted(data);
    }
  }
}
