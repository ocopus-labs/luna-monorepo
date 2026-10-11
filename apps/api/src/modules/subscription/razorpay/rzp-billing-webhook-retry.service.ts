import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  RZP_BILLING_PROVIDER,
  RzpBillingWebhookService,
} from './rzp-billing-webhook.service';

/** A stored event the in-process run hasn't finished within this is picked up. */
const PENDING_GRACE_MS = 30 * 1000;
const STALE_CLAIM_MS = 5 * 60 * 1000;

/**
 * `billing:rzp-webhook-retry` (§6.2 step 4): every minute, process the
 * Razorpay billing events the request path didn't finish — stored but never
 * run (the process restarted), `failed` with a due backoff, or a claim that
 * died. Same claim and handler as the first run, so it applies once.
 */
@Injectable()
export class RzpBillingWebhookRetryService {
  private readonly logger = new Logger(RzpBillingWebhookRetryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooks: RzpBillingWebhookService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  @CronLock('billing:rzp-webhook-retry', { ttlMs: 60 * 1000 })
  async retryDue(now = new Date()): Promise<number> {
    const due = await this.prisma.webhookEvent.findMany({
      where: {
        provider: RZP_BILLING_PROVIDER,
        OR: [
          {
            status: 'pending',
            createdAt: { lt: new Date(now.getTime() - PENDING_GRACE_MS) },
          },
          {
            status: 'failed',
            OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
          },
          {
            status: 'processing',
            updatedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) },
          },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: 20,
      select: { id: true, eventId: true },
    });
    let ran = 0;
    for (const event of due) {
      if (!(await this.webhooks.claim(event.id, now))) continue;
      try {
        const status = await this.webhooks.process(event.id, now);
        this.logger.log(`Razorpay billing event ${event.eventId}: ${status}`);
      } catch (err) {
        this.logger.warn(
          `Razorpay billing event ${event.eventId} failed again: ${err instanceof Error ? err.message.split('\n')[0] : err}`,
        );
      }
      ran++;
    }
    return ran;
  }
}
