import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { FirebasePushProvider } from 'src/modules/notification/providers/firebase-push.provider';
import { PrismaService } from 'src/modules/prisma/prisma.service';

export interface PushJobData {
  businessId: string;
  /** @deprecated Same value as `businessId`; read `businessId`. TODO(FND-3): remove. */
  restaurantId?: string;
  recipientId?: string;
  token: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  notificationLogId?: string;
}

@Processor('push')
export class PushProcessor extends WorkerHost {
  private readonly logger = new Logger(PushProcessor.name);

  constructor(
    private readonly pushProvider: FirebasePushProvider,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  async process(job: Job<PushJobData>): Promise<void> {
    const { token, title, body, data, notificationLogId } = job.data;
    this.logger.log(`Processing push job ${job.id}`);

    const result = await this.pushProvider.send({ token, title, body, data });

    if (notificationLogId) {
      await this.prisma.notificationLog.update({
        where: { id: notificationLogId },
        data: {
          status: result.success ? 'sent' : 'failed',
          error: result.error,
          sentAt: result.success ? new Date() : undefined,
        },
      });
    }
  }
}
