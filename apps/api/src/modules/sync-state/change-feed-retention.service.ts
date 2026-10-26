import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  CHANGE_LOG_RETENTION_DAYS,
  PRICE_BOOK_RETENTION_DAYS,
} from '@ocopus/domain';
import { CronLock } from 'src/lib/locks';
import { pruneChangeLog } from 'src/lib/sync';
import { PrismaService } from 'src/modules/prisma/prisma.service';

const DAY_MS = 86_400_000;

/** change_log rows deleted per statement, so no sweep holds a long lock. */
const BATCH = 10_000;

/** Upper bound on batches per sweep; the rest waits for tomorrow. */
const MAX_BATCHES = 200;

/**
 * OFF-02a retention (offline-write-brief §5.2, §4.1), on the same pattern as
 * the other nightly sweeps (`@Cron` + the Redis `CronLock`, so one instance
 * runs it):
 *
 * - `change_log`: rows older than {@link CHANGE_LOG_RETENTION_DAYS} go, in
 *   batches; each batch moves the watermark that makes older cursors 410.
 * - `menu_revisions` / `tax_settings_history`: a version goes once its
 *   successor has been in force for {@link PRICE_BOOK_RETENTION_DAYS} (so the
 *   current one, and anything superseded inside the window, always stays),
 *   and a full book stays while a kept v3 delta row is based on it (RX-17b).
 *
 * Platform-wide by design: retention is not a tenant request, and each
 * statement touches only expired rows, compared within one business.
 */
@Injectable()
export class ChangeFeedRetentionService {
  private readonly logger = new Logger(ChangeFeedRetentionService.name);

  constructor(private readonly prisma: PrismaService) {}

  // 03:20, staggered from the other 3 AM sweeps.
  @Cron('20 3 * * *')
  @CronLock('sync:change-feed-retention', { ttlMs: 15 * 60 * 1000 })
  async sweep(now: Date = new Date()): Promise<{
    changes: number;
    menuRevisions: number;
    taxHistory: number;
  }> {
    const changesBefore = new Date(
      now.getTime() - CHANGE_LOG_RETENTION_DAYS * DAY_MS,
    );
    const versionsBefore = new Date(
      now.getTime() - PRICE_BOOK_RETENTION_DAYS * DAY_MS,
    );

    let changes = 0;
    for (let i = 0; i < MAX_BATCHES; i++) {
      const n = await pruneChangeLog(this.prisma, changesBefore, BATCH);
      changes += n;
      if (n < BATCH) break;
    }

    // RX-17b: a full book stays while a kept row is a delta against it
    // (`base_revision`), whatever its age; it goes on a later sweep, once
    // every delta on it has gone.
    const menuRevisions = await this.prisma.$executeRaw`
      DELETE FROM "menu_revisions" m
      WHERE EXISTS (
        SELECT 1 FROM "menu_revisions" n
        WHERE n."business_id" = m."business_id"
          AND n."revision" > m."revision"
          AND n."published_at" < ${versionsBefore}
      )
      AND NOT EXISTS (
        SELECT 1 FROM "menu_revisions" k
        WHERE k."business_id" = m."business_id"
          AND k."base_revision" = m."revision"
          AND NOT EXISTS (
            SELECT 1 FROM "menu_revisions" n
            WHERE n."business_id" = k."business_id"
              AND n."revision" > k."revision"
              AND n."published_at" < ${versionsBefore}
          )
      )
    `;
    const taxHistory = await this.prisma.$executeRaw`
      DELETE FROM "tax_settings_history" h
      WHERE EXISTS (
        SELECT 1 FROM "tax_settings_history" n
        WHERE n."business_id" = h."business_id"
          AND (n."effective_at", n."id") > (h."effective_at", h."id")
          AND n."effective_at" < ${versionsBefore}
      )
    `;

    if (changes || menuRevisions || taxHistory) {
      this.logger.log(
        `Change feed retention: ${changes} change(s), ${menuRevisions} menu revision(s), ${taxHistory} tax version(s)`,
      );
    }
    return { changes, menuRevisions, taxHistory };
  }
}
