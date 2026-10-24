import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { TwilioSmsProvider } from 'src/modules/notification/providers/twilio-sms.provider';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { maskPhone } from 'src/lib/common/utils/pii-mask';
import { jobBusinessId } from './job-business-id';
import {
  SmsComposerRegistry,
  isLegacySmsJob,
  type LegacySmsJobData,
  type SmsJobData,
} from 'src/modules/notification/sms-job';

export type { SmsJobData } from 'src/modules/notification/sms-job';

/**
 * The `sms` worker. A job carries ids and a template key
 * (`modules/notification/sms-job.ts`); the number and the words, links
 * included, are rebuilt here by the template's composer and live only in
 * memory for the send. A job the composer declines (the order lost its
 * phone, the guest turned texts off, the rider link was rotated) marks its
 * history row `skipped`. Logs carry the job id, the masked number and the
 * template only.
 */
@Processor('sms')
export class SmsProcessor extends WorkerHost {
  private readonly logger = new Logger(SmsProcessor.name);

  constructor(
    private readonly smsProvider: TwilioSmsProvider,
    private readonly prisma: PrismaService,
    private readonly composers: SmsComposerRegistry,
  ) {
    super();
  }

  async process(job: Job<SmsJobData | LegacySmsJobData>): Promise<void> {
    // FND-2: jobs carry `businessId` (and `restaurantId` for one release);
    // one queued before the deploy has `restaurantId` only.
    const businessId = jobBusinessId(job.data);
    if (!businessId) {
      // never update a history row without its tenant
      this.logger.warn(`SMS job ${job.id} has no business; dropped`);
      return;
    }
    // The composers read `businessId`.
    const data = { ...job.data, businessId };
    let to: string;
    let body: string;
    if (isLegacySmsJob(data)) {
      ({ to, body } = data);
    } else {
      const composed = await this.composers.compose(data);
      if ('skip' in composed) {
        this.logger.log(
          `SMS job ${job.id} (${data.template}) not sent: ${composed.skip}`,
        );
        await this.prisma.notificationLog.updateMany({
          where: { id: data.notificationLogId, businessId },
          data: { status: 'skipped', error: composed.skip },
        });
        return;
      }
      ({ to, body } = composed);
    }
    this.logger.log(`Processing SMS job ${job.id} → ${maskPhone(to)}`);

    const result = await this.smsProvider.send({ to, body });

    if (data.notificationLogId) {
      await this.prisma.notificationLog.updateMany({
        where: { id: data.notificationLogId, businessId },
        data: {
          status: result.success ? 'sent' : 'failed',
          error: result.error,
          sentAt: result.success ? new Date() : undefined,
          metadata: result.providerMessageId
            ? { providerMessageId: result.providerMessageId }
            : undefined,
        },
      });
    }
  }
}
