import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  PushDispatchService,
  RetryablePushError,
} from './push-dispatch.service';
import {
  PUSH_FANOUT_QUEUE,
  PUSH_SEND_QUEUE,
  type PushFanoutJob,
  type PushSendJob,
} from './push-queues';

/** `push-fanout`: one job per domain event; recipients, caps, one send per device. */
@Processor(PUSH_FANOUT_QUEUE)
export class PushFanoutProcessor extends WorkerHost {
  private readonly logger = new Logger(PushFanoutProcessor.name);

  constructor(private readonly dispatch: PushDispatchService) {
    super();
  }

  async process(job: Job<PushFanoutJob>): Promise<string> {
    const result = await this.dispatch.fanOut(
      job.data,
      job.id ?? `${job.data.event}-${Date.now()}`,
    );
    this.logger.log(
      `push ${job.data.event} for ${job.data.businessId}: ${result.status}${result.reason ? ` (${result.reason})` : ''}, ${result.queued} devices`,
    );
    return result.status;
  }
}

/**
 * `push-send`: one device. 3 attempts, exponential backoff from 2 s, at most
 * 50 a second per worker (pwa-brief §6.1). Only transient failures throw.
 */
@Processor(PUSH_SEND_QUEUE, { limiter: { max: 50, duration: 1000 } })
export class PushSendProcessor extends WorkerHost {
  private readonly logger = new Logger(PushSendProcessor.name);

  constructor(private readonly dispatch: PushDispatchService) {
    super();
  }

  async process(job: Job<PushSendJob>): Promise<string> {
    try {
      return await this.dispatch.deliver(job.data, {
        made: job.attemptsMade,
        max: job.opts.attempts ?? 1,
      });
    } catch (err) {
      if (err instanceof RetryablePushError) {
        this.logger.log(`push-send ${job.id}: ${err.reason}, retrying`);
      }
      throw err;
    }
  }
}
