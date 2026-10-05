import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AnonymizationService } from './anonymization.service';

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

    // 3. Process account deletion requests past 30-day grace period
    const deletionCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const pendingDeletions = await this.prisma.user.findMany({
      where: {
        deletionRequestedAt: { lt: deletionCutoff },
      },
      select: { id: true, email: true },
    });

    for (const user of pendingDeletions) {
      try {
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
