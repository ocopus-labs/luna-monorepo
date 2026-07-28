import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { CustomerController } from './customer.controller';
import { CustomerService } from './customer.service';
import { SegmentController } from './segmentation/segment.controller';
import { SegmentService } from './segmentation/segment.service';
import { CampaignController } from './campaigns/campaign.controller';
import { CampaignService } from './campaigns/campaign.service';
import { CampaignProcessor } from './campaigns/campaign.processor';
import { PrismaModule } from '../prisma/prisma.module';

@Module({
  imports: [
    PrismaModule,
    BullModule.registerQueue({
      name: 'campaign-sends',
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    }),
  ],
  controllers: [CustomerController, SegmentController, CampaignController],
  providers: [
    CustomerService,
    SegmentService,
    CampaignService,
    CampaignProcessor,
  ],
  // CampaignService is exported so the MCP module can expose campaign tools.
  exports: [CustomerService, SegmentService, CampaignService],
})
export class CustomerModule {}
