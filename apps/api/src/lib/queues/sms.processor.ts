import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { TwilioSmsProvider } from 'src/modules/notification/providers/twilio-sms.provider';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { maskPhone } from 'src/lib/common/utils/pii-mask';

export interface SmsJobData {
  restaurantId: string;
  recipientId?: string;
  to: string;
  body: string;
  notificationLogId?: string;
  /**
   * CX10: the DLT template id of a flagged guest text (rider link, bookings).
   * Carried for the Indian gateway that needs it; Twilio ignores it.
   */
  dltTemplateId?: string;
}

@Processor('sms')
export class SmsProcessor extends WorkerHost {
  private readonly logger = new Logger(SmsProcessor.name);

  constructor(
    private readonly smsProvider: TwilioSmsProvider,
    private readonly prisma: PrismaService,
  ) {
    super();
  }

  async process(job: Job<SmsJobData>): Promise<void> {
    const { to, body, notificationLogId } = job.data;
    this.logger.log(`Processing SMS job ${job.id} → ${maskPhone(to)}`);

    const result = await this.smsProvider.send({ to, body });

    if (notificationLogId) {
      await this.prisma.notificationLog.update({
        where: { id: notificationLogId },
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
