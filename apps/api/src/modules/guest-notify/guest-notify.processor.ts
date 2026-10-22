import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  GuestNotifyService,
  RetryableGuestPushError,
} from './guest-notify.service';
import {
  GUEST_NOTIFY_QUEUE,
  type GuestNotifyEventJob,
  type GuestPushSendJob,
} from './guest-notify-queue';

/**
 * The `guest-notify` worker (CX10): `event` jobs (email + push fan-out) and
 * `push` jobs (one browser). At most 50 jobs a second per worker. Logs carry
 * job and subscription ids and counts only.
 */
@Processor(GUEST_NOTIFY_QUEUE, { limiter: { max: 50, duration: 1000 } })
export class GuestNotifyProcessor extends WorkerHost {
  private readonly logger = new Logger(GuestNotifyProcessor.name);

  constructor(private readonly notify: GuestNotifyService) {
    super();
  }

  async process(
    job: Job<GuestNotifyEventJob | GuestPushSendJob>,
  ): Promise<string> {
    if (job.name === 'push') {
      try {
        return await this.notify.deliver(job.data as GuestPushSendJob, {
          made: job.attemptsMade,
          max: job.opts.attempts ?? 1,
        });
      } catch (err) {
        if (err instanceof RetryableGuestPushError) {
          this.logger.log(`guest push ${job.id}: ${err.reason}, retrying`);
        }
        throw err;
      }
    }
    const data = job.data as GuestNotifyEventJob;
    const r = await this.notify.handle(
      data,
      job.id ?? `${data.kind}-${Date.now()}`,
    );
    const what = data.kind === 'order' ? data.event : data.kind;
    this.logger.log(
      `guest ${what}: email ${r.email}${r.emailReason ? ` (${r.emailReason})` : ''}, push ${r.push}${r.pushReason ? ` (${r.pushReason})` : ''}`,
    );
    return r.email;
  }
}
