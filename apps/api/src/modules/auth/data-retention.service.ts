import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  AnonymizationService,
  DELETION_GRACE_PERIOD_DAYS,
} from './anonymization.service';

@Injectable()
export class DataRetentionService {
  private readonly logger = new Logger(DataRetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly anonymizationService: AnonymizationService,
  ) {}

  /**
   * Daily retention sweep at 3 AM UTC.
   */
  // 03:30, staggered from the other 3 AM jobs so they don't contend for the DB.
  @Cron('30 3 * * *')
  @CronLock('auth:data-retention', { ttlMs: 15 * 60 * 1000 })
  async executeRetentionPolicies() {
    const now = new Date();
    this.logger.log('Starting data retention sweep...');

    // 1. Purge expired verification tokens
    const tokenResult = await this.prisma.verification.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    if (tokenResult.count > 0) {
      this.logger.log(
        `Purged ${tokenResult.count} expired verification tokens`,
      );
    }

    // 2. Purge webhook events older than 90 days
    const webhookCutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    const webhookResult = await this.prisma.webhookEvent.deleteMany({
      where: { createdAt: { lt: webhookCutoff } },
    });
    if (webhookResult.count > 0) {
      this.logger.log(
        `Purged ${webhookResult.count} webhook events (>90 days)`,
      );
    }

    // 2b. Purge expired QR spam blocks (BE-OO-29): the device and phone
    // hashes are kept for the 30-day block only.
    const qrBlockResult = await this.prisma.qrBlock.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    if (qrBlockResult.count > 0) {
      this.logger.log(`Purged ${qrBlockResult.count} expired QR blocks`);
    }

    // 2c. Team invitations that can no longer be accepted keep the invitee's
    // email for 90 days only (BE-TEAM-06): expired or cancelled ones go.
    const inviteCutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
    const inviteResult = await this.prisma.teamInvitation.deleteMany({
      where: {
        OR: [
          {
            status: { in: ['cancelled', 'expired'] },
            updatedAt: { lt: inviteCutoff },
          },
          { status: 'pending', expiresAt: { lt: inviteCutoff } },
        ],
      },
    });
    if (inviteResult.count > 0) {
      this.logger.log(
        `Purged ${inviteResult.count} expired or cancelled team invitations`,
      );
    }

    // 3. Process account deletion requests past 30-day grace period
    const deletionCutoff = new Date(
      now.getTime() - DELETION_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000,
    );
    const pendingDeletions = await this.prisma.user.findMany({
      where: {
        deletionRequestedAt: { lt: deletionCutoff },
        // Already anonymised on an earlier run.
        NOT: { email: { endsWith: '@redacted.local' } },
      },
      select: { id: true },
    });

    for (const user of pendingDeletions) {
      try {
        // The request was checked for owned businesses, but ownership can be
        // gained during the grace period (an ownership transfer, an admin
        // action). Anonymising an owner would orphan the tenant, so wait.
        const blockers = await this.anonymizationService.findDeletionBlockers(
          user.id,
        );
        if (blockers.businesses.length > 0 || blockers.franchises.length > 0) {
          this.logger.warn(
            `Skipped anonymising user ${user.id}: owns ${blockers.businesses.length} business(es), ${blockers.franchises.length} franchise(s)`,
          );
          continue;
        }
        await this.anonymizationService.anonymizeUser(user.id);
        this.logger.log(
          `Anonymized user ${user.id} (deletion grace period expired)`,
        );
      } catch (err) {
        this.logger.error(`Failed to anonymize user ${user.id}: ${err}`);
      }
    }

    this.logger.log('Data retention sweep complete');
  }
}
