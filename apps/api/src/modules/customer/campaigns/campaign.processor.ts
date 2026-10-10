import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import {
  CAMPAIGN_QUEUE,
  CampaignDispatchService,
  type CampaignRunJobData,
} from './campaign-dispatch.service';

/** Legacy job payload (pre phase C) carried the same two ids. */
export type CampaignSendJobData = CampaignRunJobData;

/**
 * Runs a campaign. Safe to run any number of times: recipients are claimed
 * one by one with a conditional update, so a duplicate job only helps send
 * what is still pending (BE-CUS-07, -42).
 */
@Processor(CAMPAIGN_QUEUE)
export class CampaignProcessor extends WorkerHost {
  private readonly logger = new Logger(CampaignProcessor.name);

  constructor(private readonly dispatch: CampaignDispatchService) {
    super();
  }

  async process(job: Job<CampaignRunJobData>): Promise<string> {
    const { campaignId, businessId } = job.data;
    if (!campaignId || !businessId) return 'invalid';
    const result = await this.dispatch.run(campaignId, businessId);
    this.logger.log(`Campaign ${campaignId} run: ${result}`);
    return result;
  }
}
