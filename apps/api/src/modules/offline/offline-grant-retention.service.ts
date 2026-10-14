import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OFFLINE_GRANT_RETENTION_DAYS } from '@ocopus/domain';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';

const DAY_MS = 86_400_000;

/**
 * Issued offline grants are kept {@link OFFLINE_GRANT_RETENTION_DAYS} past
 * their expiry (replay checks a command's grantId against them, and synced
 * commands are kept as long), then deleted nightly. Platform-wide by design:
 * retention is not a tenant request and touches only expired rows.
 */
@Injectable()
export class OfflineGrantRetentionService {
  private readonly logger = new Logger(OfflineGrantRetentionService.name);

  constructor(private readonly prisma: PrismaService) {}

  // 03:35, staggered from the other 3 AM sweeps.
  @Cron('35 3 * * *')
  @CronLock('offline:grant-retention', { ttlMs: 10 * 60 * 1000 })
  async sweep(now: Date = new Date()): Promise<number> {
    const before = new Date(
      now.getTime() - OFFLINE_GRANT_RETENTION_DAYS * DAY_MS,
    );
    const { count } = await this.prisma.offlineGrant.deleteMany({
      where: { expiresAt: { lt: before } },
    });
    if (count) this.logger.log(`Offline grant retention: ${count} grant(s)`);
    return count;
  }
}
