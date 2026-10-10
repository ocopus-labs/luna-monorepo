import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { CustomerController } from './customer.controller';
import { CustomerService } from './customer.service';
import { CustomerConsentService } from './customer-consent.service';
import { CustomerMergeService } from './customer-merge.service';
import { CustomerDsrService } from './customer-dsr.service';
import { SegmentController } from './segmentation/segment.controller';
import { SegmentService } from './segmentation/segment.service';
import { CampaignController } from './campaigns/campaign.controller';
import { CampaignService } from './campaigns/campaign.service';
import { CampaignProcessor } from './campaigns/campaign.processor';
import { CampaignDispatchService } from './campaigns/campaign-dispatch.service';
import { CampaignSweeperService } from './campaigns/campaign-sweeper.service';
import { UnsubscribeController } from './campaigns/unsubscribe.controller';
import { UnsubscribeService } from './campaigns/unsubscribe.service';
import { PrismaModule } from '../prisma/prisma.module';
import { MailModule } from '../mail/mail.module';

@Module({
  imports: [
    PrismaModule,
    MailModule,
    BullModule.registerQueue({
      name: 'campaign-sends',
      // A run is idempotent per recipient (claimed before sending), so a
      // retry after a crash only sends what is still pending (BE-CUS-07).
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 10000 },
        removeOnComplete: 100,
        removeOnFail: 500,
      },
    }),
  ],
  // SegmentController before CustomerController: `customers/segments` must
  // never be read as `customers/:customerId` (BE-CUS-11).
  controllers: [
    SegmentController,
    CampaignController,
    UnsubscribeController,
    CustomerController,
  ],
  providers: [
    CustomerService,
    CustomerConsentService,
    CustomerMergeService,
    CustomerDsrService,
    SegmentService,
    CampaignService,
    CampaignDispatchService,
    CampaignSweeperService,
    CampaignProcessor,
    UnsubscribeService,
  ],
  // CampaignService is exported so the MCP module can expose campaign tools.
  exports: [
    CustomerService,
    CustomerConsentService,
    CustomerDsrService,
    SegmentService,
    CampaignService,
  ],
})
export class CustomerModule {}
