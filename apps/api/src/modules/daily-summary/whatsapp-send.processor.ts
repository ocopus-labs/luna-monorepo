import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  DailySummarySenderService,
  RetryableSendError,
  WHATSAPP_SEND_QUEUE,
  type DailySummaryJobData,
  type PausedNoticeJobData,
} from './daily-summary-sender.service';
import { withJobBusinessId } from 'src/lib/queues/job-business-id';

/**
 * The `whatsapp-send` queue (WA-06): one job per recipient per day
 * (`ds:<recipientId>:<day>`), at most 50 a second across the worker (Meta
 * allows 80/s per number). 3 tries with backoff; the last failure falls back
 * to email inside `deliver`, so a job only fails for real when even that did.
 */
@Processor(WHATSAPP_SEND_QUEUE, { limiter: { max: 50, duration: 1000 } })
export class WhatsappSendProcessor extends WorkerHost {
  private readonly logger = new Logger(WhatsappSendProcessor.name);

  constructor(private readonly sender: DailySummarySenderService) {
    super();
  }

  async process(job: Job): Promise<string> {
    try {
      if (job.name === 'daily-summary') {
        // FND-2: a job queued before the deploy has `restaurantId` only.
        const data = withJobBusinessId<DailySummaryJobData>(job.data);
        if (!data) {
          this.logger.warn(`whatsapp-send ${job.id} has no business; dropped`);
          return 'ignored';
        }
        const outcome = await this.sender.deliver(data, {
          made: job.attemptsMade,
          max: job.opts.attempts ?? 1,
        });
        return outcome.status;
      }
      if (job.name === 'paused-notice') {
        const data = withJobBusinessId<PausedNoticeJobData>(job.data);
        if (!data) {
          this.logger.warn(`whatsapp-send ${job.id} has no business; dropped`);
          return 'ignored';
        }
        await this.sender.sendPausedNotice(data);
        return 'sent';
      }
      this.logger.warn(`Unknown whatsapp-send job ${job.name}`);
      return 'ignored';
    } catch (err) {
      if (err instanceof RetryableSendError) {
        this.logger.log(`whatsapp-send ${job.id}: ${err.reason}, retrying`);
      }
      throw err;
    }
  }
}
