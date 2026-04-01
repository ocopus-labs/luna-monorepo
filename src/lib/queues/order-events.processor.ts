import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';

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
      // Do not rethrow — usage tracking failure should not fail the job
    }
  }

  private async handleOrderCompleted(data: OrderEventJobData): Promise<void> {
    this.logger.log(
      `Order completed analytics: ${data.orderNumber} total=${data.total} business=${data.businessId}`,
    );
    // Placeholder for daily analytics aggregation when implemented
  }

  private async handleOrderStatusChanged(
    data: OrderEventJobData,
  ): Promise<void> {
    this.logger.log(
      `Order status changed analytics: ${data.orderId} ${data.previousStatus} → ${data.newStatus}`,
    );
    // Placeholder for analytics tracking on status transitions
  }
}
