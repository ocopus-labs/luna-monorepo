import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';

const MAX_RETRIES = 5;
// Exponential backoff: 1min, 4min, 16min, 64min, 256min
const RETRY_DELAY_MINUTES = [1, 4, 16, 64, 256];

@Injectable()
export class DodoWebhookRetryService {
  private readonly logger = new Logger(DodoWebhookRetryService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Retry failed webhook events with exponential backoff.
   * Runs every 2 minutes; only picks up events whose retry delay has elapsed.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  @CronLock('dodo:webhook-retry', { ttlMs: 60 * 1000 })
  async retryFailedWebhooks(): Promise<void> {
    const failedEvents = await this.prisma.webhookEvent.findMany({
      where: {
        status: 'failed',
        retryCount: { lt: MAX_RETRIES },
      },
      orderBy: { createdAt: 'asc' },
      take: 10,
    });

    if (failedEvents.length === 0) return;

    for (const event of failedEvents) {
      // Check if enough time has passed since last attempt (exponential backoff)
      const delayMinutes =
        RETRY_DELAY_MINUTES[
          Math.min(event.retryCount, RETRY_DELAY_MINUTES.length - 1)
        ];
      const updatedAt = event.updatedAt || event.createdAt;
      const nextRetryAt = new Date(
        updatedAt.getTime() + delayMinutes * 60 * 1000,
      );

      if (new Date() < nextRetryAt) {
        continue; // Not time to retry yet
      }

      this.logger.log(
        `Retrying webhook ${event.eventId} (attempt ${event.retryCount + 1}/${MAX_RETRIES})`,
      );

      // Mark as pending for reprocessing
      await this.prisma.webhookEvent.update({
        where: { id: event.id },
        data: {
          status: 'pending_retry',
          retryCount: { increment: 1 },
        },
      });
    }

    // Log events that have exhausted retries
    const exhaustedCount = await this.prisma.webhookEvent.count({
      where: {
        status: 'failed',
        retryCount: { gte: MAX_RETRIES },
      },
    });

    if (exhaustedCount > 0) {
      this.logger.error(
        `${exhaustedCount} webhook event(s) have exhausted all ${MAX_RETRIES} retries and need manual intervention`,
      );
    }
  }
}
