import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';

const DAY_MS = 86_400_000;

/** `sync_commands` kept 30 days (offline-write-brief §14: the outbox keeps synced ones 7). */
export const SYNC_COMMAND_RETENTION_DAYS = 30;

/**
 * Finished offline commands are kept {@link SYNC_COMMAND_RETENTION_DAYS}
 * days (a device that comes back within that window gets `replayed`, never a
 * second effect), then deleted nightly, with stale failure counters.
 * Platform-wide by design: retention is not a tenant request and touches only
 * old rows.
 */
@Injectable()
export class SyncRetentionService {
  private readonly logger = new Logger(SyncRetentionService.name);

  constructor(private readonly prisma: PrismaService) {}

  // 03:40, staggered from the other 3 AM sweeps.
  @Cron('40 3 * * *')
  @CronLock('offline:sync-retention', { ttlMs: 10 * 60 * 1000 })
  async sweep(now: Date = new Date()): Promise<number> {
    const before = new Date(
      now.getTime() - SYNC_COMMAND_RETENTION_DAYS * DAY_MS,
    );
    const [commands, failures] = await Promise.all([
      this.prisma.syncCommand.deleteMany({
        where: { appliedAt: { lt: before } },
      }),
      this.prisma.syncCommandFailure.deleteMany({
        where: { lastAt: { lt: before } },
      }),
    ]);
    const count = commands.count + failures.count;
    if (count) this.logger.log(`Offline sync retention: ${count} row(s)`);
    return count;
  }
}
