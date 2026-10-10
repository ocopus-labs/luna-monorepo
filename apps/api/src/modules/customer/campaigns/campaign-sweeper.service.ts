import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  AUTO_RESUME_REASONS,
  CampaignDispatchService,
} from './campaign-dispatch.service';

/** A recipient claimed this long ago with no outcome is presumed lost. */
const STUCK_CLAIM_MS = 30 * 60_000;
/** A sending campaign with no recipient change this long is re-kicked. */
const STALLED_MS = 5 * 60_000;

/**
 * Backstop for the queue (BE-CUS-08, -42): due scheduled campaigns and due
 * automatic resumes are enqueued even if their delayed job was lost (Redis
 * flushed, enqueue failed after commit); stalled sends are re-kicked; and a
 * recipient stuck in `sending` for 30 minutes is closed as failed
 * (`SEND_STATE_UNKNOWN`) rather than retried, because it may have been sent.
 */
@Injectable()
export class CampaignSweeperService {
  private readonly logger = new Logger(CampaignSweeperService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatch: CampaignDispatchService,
  ) {}

  @Cron('0 * * * * *')
  @CronLock('campaigns:sweep', { ttlMs: 55_000 })
  async sweep(): Promise<void> {
    const now = new Date();
    const minute = Math.floor(now.getTime() / 60_000) * 60_000;
    const kick = (id: string, restaurantId: string) =>
      this.dispatch
        .enqueueRun(id, restaurantId, new Date(minute), 'sweep')
        .catch((e: unknown) =>
          this.logger.warn(
            `Campaign ${id}: sweep enqueue failed (${e instanceof Error ? e.message : 'unknown'})`,
          ),
        );

    const due = await this.prisma.campaign.findMany({
      where: {
        OR: [
          { status: 'scheduled', scheduledAt: { lte: now } },
          {
            status: 'paused',
            pausedReason: { in: [...AUTO_RESUME_REASONS] },
            resumeAt: { lte: now },
          },
        ],
      },
      select: { id: true, restaurantId: true },
      take: 100,
    });
    for (const c of due) await kick(c.id, c.restaurantId);

    const stuck = await this.prisma.campaignRecipient.updateMany({
      where: {
        status: 'sending',
        claimedAt: { lt: new Date(now.getTime() - STUCK_CLAIM_MS) },
      },
      data: { status: 'failed', errorCode: 'SEND_STATE_UNKNOWN' },
    });
    if (stuck.count > 0)
      this.logger.warn(
        `Closed ${stuck.count} campaign recipients stuck in sending`,
      );

    const sending = await this.prisma.campaign.findMany({
      where: { status: 'sending' },
      select: { id: true, restaurantId: true },
      take: 100,
    });
    for (const c of sending) {
      const latest = await this.prisma.campaignRecipient.findFirst({
        where: { campaignId: c.id, restaurantId: c.restaurantId },
        orderBy: { updatedAt: 'desc' },
        select: { updatedAt: true },
      });
      if (!latest || now.getTime() - latest.updatedAt.getTime() > STALLED_MS) {
        await kick(c.id, c.restaurantId);
      }
    }
  }
}
