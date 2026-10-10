import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { BillingWebhookService } from '../billing-webhook.service';

/**
 * Our own retry for `failed` webhook events (§5 step 6). It re-runs the
 * **handler** from the stored payload (`BillingWebhookService.process`) once
 * `next_attempt_at` has passed — it used to flip the status to
 * `pending_retry`, which nothing read (BE-PA-14). Dodo retries too; the
 * atomic claim makes whichever comes first run it once.
 */
@Injectable()
export class DodoWebhookRetryService {
  private readonly logger = new Logger(DodoWebhookRetryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: BillingWebhookService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  @CronLock('dodo:webhook-retry', { ttlMs: 60 * 1000 })
  async retryFailedWebhooks(now = new Date()): Promise<number> {
    const due = await this.prisma.webhookEvent.findMany({
      where: {
        provider: 'dodo',
        status: 'failed',
        OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      },
      orderBy: { createdAt: 'asc' },
      take: 10,
      select: { id: true, eventId: true },
    });

    let ran = 0;
    for (const event of due) {
      if (!(await this.webhooks.reclaim(event.id, { now }))) continue;
      try {
        const status = await this.webhooks.process(event.id, now);
        this.logger.log(`Retried webhook ${event.eventId}: ${status}`);
      } catch (err) {
        this.logger.warn(
          `Retry of webhook ${event.eventId} failed again: ${err instanceof Error ? err.message : err}`,
        );
      }
      ran++;
    }
    return ran;
  }
}
