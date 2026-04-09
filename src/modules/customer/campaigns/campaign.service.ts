import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { SegmentService } from '../segmentation/segment.service';
import { CreateCampaignDto } from './dto';

@Injectable()
export class CampaignService {
  private readonly logger = new Logger(CampaignService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly segmentService: SegmentService,
    @InjectQueue('campaign-sends') private readonly campaignQueue: Queue,
  ) {}

  async createCampaign(
    businessId: string,
    dto: CreateCampaignDto,
    userId: string,
  ) {
    // Validate segment exists if provided
    if (dto.segmentId) {
      const segment = await this.prisma.customerSegment.findFirst({
        where: { id: dto.segmentId, restaurantId: businessId },
      });
      if (!segment) {
        throw new NotFoundException('Segment not found');
      }
    }

    const campaign = await this.prisma.campaign.create({
      data: {
        restaurantId: businessId,
        segmentId: dto.segmentId || null,
        name: dto.name,
        channel: dto.channel,
        subject: dto.subject || null,
        body: dto.body,
        status: dto.scheduledAt ? 'scheduled' : 'draft',
        scheduledAt: dto.scheduledAt ? new Date(dto.scheduledAt) : null,
        stats: { sent: 0, delivered: 0, opened: 0, failed: 0 },
        createdBy: userId,
      },
      include: {
        segment: { select: { id: true, name: true, customerCount: true } },
      },
    });

    this.logger.log(
      `Campaign created: ${campaign.id} (${campaign.name}) status=${campaign.status}`,
    );

    return { message: 'Campaign created successfully', campaign };
  }

  async getCampaigns(businessId: string) {
    const campaigns = await this.prisma.campaign.findMany({
      where: { restaurantId: businessId },
      orderBy: { createdAt: 'desc' },
      include: {
        segment: { select: { id: true, name: true, customerCount: true } },
        _count: { select: { recipients: true } },
      },
    });

    return { campaigns };
  }

  async getCampaign(businessId: string, campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, restaurantId: businessId },
      include: {
        segment: { select: { id: true, name: true, customerCount: true } },
        _count: { select: { recipients: true } },
      },
    });

    if (!campaign) {
      throw new NotFoundException('Campaign not found');
    }

    return { campaign };
  }

  async sendCampaign(businessId: string, campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, restaurantId: businessId },
      include: { segment: true },
    });

    if (!campaign) {
      throw new NotFoundException('Campaign not found');
    }

    if (campaign.status === 'sending' || campaign.status === 'sent') {
      throw new BadRequestException(
        `Campaign is already ${campaign.status}`,
      );
    }

    // Determine recipients: from segment or all business customers
    let customerIds: string[];

    if (campaign.segmentId && campaign.segment) {
      const result = await this.segmentService.evaluateRules(
        businessId,
        campaign.segment.rules as Record<string, any>,
      );
      customerIds = result.customerIds;
    } else {
      const customers = await this.prisma.customer.findMany({
        where: { restaurantId: businessId, status: 'active' },
        select: { id: true },
      });
      customerIds = customers.map((c) => c.id);
    }

    if (customerIds.length === 0) {
      throw new BadRequestException(
        'No customers match the campaign criteria',
      );
    }

    // Update campaign status to sending
    await this.prisma.campaign.update({
      where: { id: campaignId },
      data: {
        status: 'sending',
        stats: {
          sent: 0,
          delivered: 0,
          opened: 0,
          failed: 0,
        },
      },
    });

    // Create recipient records in batches
    const batchSize = 500;
    for (let i = 0; i < customerIds.length; i += batchSize) {
      const batch = customerIds.slice(i, i + batchSize);
      await this.prisma.campaignRecipient.createMany({
        data: batch.map((customerId) => ({
          campaignId,
          customerId,
          status: 'pending',
        })),
        skipDuplicates: true,
      });
    }

    // Queue the send job via BullMQ
    await this.campaignQueue.add(
      'send-campaign',
      {
        campaignId,
        businessId,
        channel: campaign.channel,
        subject: campaign.subject,
        body: campaign.body,
        totalRecipients: customerIds.length,
      },
      {
        attempts: 3,
        backoff: { type: 'exponential', delay: 10000 },
      },
    );

    this.logger.log(
      `Campaign ${campaignId} queued for sending to ${customerIds.length} recipients`,
    );

    return {
      message: `Campaign queued for sending to ${customerIds.length} recipients`,
      recipientCount: customerIds.length,
    };
  }

  async getCampaignStats(businessId: string, campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, restaurantId: businessId },
      select: {
        id: true,
        name: true,
        channel: true,
        status: true,
        stats: true,
        sentAt: true,
        createdAt: true,
      },
    });

    if (!campaign) {
      throw new NotFoundException('Campaign not found');
    }

    // Get delivery funnel from recipient records
    const statusCounts = await this.prisma.campaignRecipient.groupBy({
      by: ['status'],
      where: { campaignId },
      _count: { id: true },
    });

    const funnel: Record<string, number> = {};
    for (const row of statusCounts) {
      funnel[row.status] = row._count.id;
    }

    const totalRecipients = Object.values(funnel).reduce(
      (sum, count) => sum + count,
      0,
    );

    return {
      campaign: {
        id: campaign.id,
        name: campaign.name,
        channel: campaign.channel,
        status: campaign.status,
        sentAt: campaign.sentAt,
        createdAt: campaign.createdAt,
      },
      stats: campaign.stats,
      funnel: {
        total: totalRecipients,
        pending: funnel.pending || 0,
        sent: funnel.sent || 0,
        delivered: funnel.delivered || 0,
        opened: funnel.opened || 0,
        failed: funnel.failed || 0,
      },
    };
  }

  async deleteCampaign(businessId: string, campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, restaurantId: businessId },
    });

    if (!campaign) {
      throw new NotFoundException('Campaign not found');
    }

    if (campaign.status === 'sending') {
      throw new BadRequestException(
        'Cannot delete a campaign that is currently sending',
      );
    }

    await this.prisma.campaign.delete({
      where: { id: campaignId },
    });

    return { message: 'Campaign deleted successfully' };
  }
}
