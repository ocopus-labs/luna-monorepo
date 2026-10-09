import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { MailService } from 'src/modules/mail/mail.service';
import { maskEmail } from 'src/lib/common/utils/pii-mask';

export interface OrderConfirmationJobData {
  type: 'order.confirmation';
  email: string;
  orderNumber: string;
  total: number;
  businessId: string;
}

export interface DailySummaryJobData {
  type: 'daily.summary';
  email: string;
  businessId: string;
  date: string;
  totalOrders: number;
  totalRevenue: number;
}

export type NotificationJobData =
  OrderConfirmationJobData | DailySummaryJobData;

@Processor('notifications')
export class NotificationsProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationsProcessor.name);

  constructor(private readonly mailService: MailService) {
    super();
  }

  async process(job: Job<NotificationJobData>): Promise<void> {
    const { type } = job.data;
    this.logger.log(`Processing notifications job ${job.id}: ${type}`);

    switch (type) {
      case 'order.confirmation':
        await this.handleOrderConfirmation(job.data);
        break;
      case 'daily.summary':
        await this.handleDailySummary(job.data);
        break;
      default:
        this.logger.warn(`Unknown notifications job type: ${type}`);
    }

    this.logger.log(`Completed notifications job ${job.id}: ${type}`);
  }

  private async handleOrderConfirmation(
    data: OrderConfirmationJobData,
  ): Promise<void> {
    try {
      await this.mailService.send({
        to: data.email,
        subject: `Order Confirmation #${data.orderNumber}`,
        html: `<p>Your order <strong>#${data.orderNumber}</strong> has been received. Total: <strong>$${data.total.toFixed(2)}</strong>.</p>`,
        text: `Your order #${data.orderNumber} has been received. Total: $${data.total.toFixed(2)}.`,
      });
    } catch (err) {
      this.logger.warn(
        `Order confirmation email failed for ${maskEmail(data.email)} (order ${data.orderNumber}): ${err}`,
      );
      throw err; // Rethrow so BullMQ can retry via backoff
    }
  }

  private async handleDailySummary(data: DailySummaryJobData): Promise<void> {
    try {
      await this.mailService.send({
        to: data.email,
        subject: `Daily Summary — ${data.date}`,
        html: `<p>Business <strong>${data.businessId}</strong> summary for ${data.date}: ${data.totalOrders} orders, total revenue $${data.totalRevenue.toFixed(2)}.</p>`,
        text: `Business ${data.businessId} summary for ${data.date}: ${data.totalOrders} orders, total revenue $${data.totalRevenue.toFixed(2)}.`,
      });
    } catch (err) {
      this.logger.warn(
        `Daily summary email failed for ${maskEmail(data.email)} (business ${data.businessId}): ${err}`,
      );
      throw err; // Rethrow so BullMQ can retry via backoff
    }
  }
}
