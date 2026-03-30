import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';

export interface WebhookRetryJobData {
  webhookEventId: string;
  eventId: string;
  retryCount: number;
}

@Processor('webhook-retry')
export class WebhookRetryProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhookRetryProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(job: Job<WebhookRetryJobData>): Promise<void> {
    const { webhookEventId, eventId, retryCount } = job.data;
    this.logger.log(
      `Retrying webhook ${eventId} (attempt ${retryCount + 1})`,
    );

    // Mark as pending for reprocessing
    await this.prisma.webhookEvent.update({
      where: { id: webhookEventId },
      data: {
        status: 'pending_retry',
        retryCount: retryCount + 1,
      },
    });
  }
}
