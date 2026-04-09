import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';

export interface CampaignSendJobData {
  campaignId: string;
  businessId: string;
  channel: string;
  subject: string | null;
  body: string;
  totalRecipients: number;
}

@Processor('campaign-sends')
export class CampaignProcessor extends WorkerHost {
  private readonly logger = new Logger(CampaignProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(job: Job<CampaignSendJobData>): Promise<void> {
    const { campaignId, channel, totalRecipients } = job.data;
    this.logger.log(
      `Processing campaign ${campaignId}: ${totalRecipients} recipients via ${channel}`,
    );

    let sentCount = 0;
    let failedCount = 0;

    // Process recipients in batches
    const batchSize = 100;
    let skip = 0;
    let hasMore = true;

    while (hasMore) {
      const recipients = await this.prisma.campaignRecipient.findMany({
        where: { campaignId, status: 'pending' },
        include: {
          customer: {
            select: { id: true, name: true, phone: true, email: true },
          },
        },
        take: batchSize,
        skip,
      });

      if (recipients.length === 0) {
        hasMore = false;
        break;
      }

      for (const recipient of recipients) {
        try {
          // In production, this would dispatch to the appropriate notification
          // channel (email queue, SMS provider, etc.). For now we mark as sent.
          const canSend = this.validateRecipient(
            recipient.customer,
            channel,
          );

          if (canSend) {
            await this.prisma.campaignRecipient.update({
              where: { id: recipient.id },
              data: { status: 'sent', sentAt: new Date() },
            });
            sentCount++;
          } else {
            await this.prisma.campaignRecipient.update({
              where: { id: recipient.id },
              data: { status: 'failed' },
            });
            failedCount++;
          }
        } catch (error) {
          this.logger.error(
            `Failed to send to recipient ${recipient.id}: ${error.message}`,
          );
          await this.prisma.campaignRecipient.update({
            where: { id: recipient.id },
            data: { status: 'failed' },
          });
          failedCount++;
        }
      }

      // Update progress
      await job.updateProgress(
        Math.round(((sentCount + failedCount) / totalRecipients) * 100),
      );
    }

    // Finalize campaign
    await this.prisma.campaign.update({
      where: { id: campaignId },
      data: {
        status: failedCount === totalRecipients ? 'failed' : 'sent',
        sentAt: new Date(),
        stats: {
          sent: sentCount,
          delivered: sentCount,
          opened: 0,
          failed: failedCount,
        },
      },
    });

    this.logger.log(
      `Campaign ${campaignId} complete: ${sentCount} sent, ${failedCount} failed`,
    );
  }

  /**
   * Validates that the recipient has the required contact info for the channel.
   */
  private validateRecipient(
    customer: { phone: string; email: string | null },
    channel: string,
  ): boolean {
    if (channel === 'email') return !!customer.email;
    if (channel === 'sms') return !!customer.phone;
    if (channel === 'both') return !!customer.email || !!customer.phone;
    return false;
  }
}
