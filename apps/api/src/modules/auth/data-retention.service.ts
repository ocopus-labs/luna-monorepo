import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { RETENTION } from '@ocopus/domain';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma';
import {
  AnonymizationService,
  DELETION_GRACE_PERIOD_DAYS,
  ErasureError,
} from './anonymization.service';

/** What the daily sweep did with due account deletions. */
export interface ErasureSweepResult {
  due: number;
  anonymized: number;
  /** Skipped: the account owns a business or franchise again. */
  blocked: number;
  failed: number;
  /** Anonymised, but the avatar asset is not deleted yet. */
  avatarsPending: number;
}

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

    // 2. Purge webhook events past `RETENTION.webhookEventDays` (90; the
    // `webhook-events` row of RETENTION_POLICY, compliance PR-3)
    const webhookCutoff = new Date(
      now.getTime() - RETENTION.webhookEventDays * 24 * 60 * 60 * 1000,
    );
    const webhookResult = await this.prisma.webhookEvent.deleteMany({
      where: { createdAt: { lt: webhookCutoff } },
    });
    if (webhookResult.count > 0) {
      this.logger.log(
        `Purged ${webhookResult.count} webhook events (>${RETENTION.webhookEventDays} days)`,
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

    // 2d. Franchise HQ invites (RX-34) keep a join-code hash or an email
    // for 90 days after they can no longer be accepted, as team invitations.
    const franchiseInviteResult = await this.prisma.franchiseInvite.deleteMany({
      where: {
        OR: [
          {
            status: { in: ['revoked', 'expired', 'accepted'] },
            updatedAt: { lt: inviteCutoff },
          },
          { status: 'pending', expiresAt: { lt: inviteCutoff } },
        ],
      },
    });
    if (franchiseInviteResult.count > 0) {
      this.logger.log(
        `Purged ${franchiseInviteResult.count} closed or expired franchise invites`,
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
        anonymizedAt: null,
        NOT: { email: { endsWith: '@redacted.local' } },
      },
      select: { id: true },
    });

    const erasure: ErasureSweepResult = {
      due: pendingDeletions.length,
      anonymized: 0,
      blocked: 0,
      failed: 0,
      avatarsPending: 0,
    };
    for (const user of pendingDeletions) {
      try {
        // The request was checked for owned businesses, but ownership can be
        // gained during the grace period (an ownership transfer, an admin
        // action). Anonymising an owner would orphan the tenant, so wait,
        // and say so on the account (an admin must resolve it).
        const blockers = await this.anonymizationService.findDeletionBlockers(
          user.id,
        );
        if (blockers.businesses.length > 0 || blockers.franchises.length > 0) {
          erasure.blocked++;
          await this.anonymizationService.flagFailure(
            user.id,
            new ErasureError(
              'ACCOUNT_OWNS_BUSINESSES',
              'The account owns a business or franchise',
            ),
          );
          this.logger.warn(
            `Skipped anonymising user ${user.id}: owns ${blockers.businesses.length} business(es), ${blockers.franchises.length} franchise(s)`,
          );
          continue;
        }
        await this.anonymizationService.anonymizeUser(user.id);
        erasure.anonymized++;
        this.logger.log(
          `Anonymized user ${user.id} (deletion grace period expired)`,
        );
      } catch (err) {
        // Never only a log line (compliance PR-1): the account carries the
        // failure code (admin user detail) and a platform audit row. An
        // avatar failure is flagged by the service itself; the account is
        // anonymised and the cron retries the asset below.
        const code =
          err instanceof ErasureError && err.code.startsWith('AVATAR_')
            ? err.code
            : await this.anonymizationService.flagFailure(user.id, err);
        if (code.startsWith('AVATAR_')) {
          erasure.anonymized++;
          erasure.avatarsPending++;
        } else {
          erasure.failed++;
        }
        this.logger.error(
          `Failed to complete the erasure of user ${user.id}: ${code}`,
        );
      }
    }

    // Avatars still on Cloudinary from an earlier run (an outage, missing
    // credentials) are retried every day until they are gone.
    const avatars = await this.anonymizationService.retryPendingAvatars();
    erasure.avatarsPending = avatars.pending;

    if (
      erasure.failed > 0 ||
      erasure.blocked > 0 ||
      erasure.avatarsPending > 0
    ) {
      this.logger.error(
        `Account erasure incomplete: ${erasure.failed} failed, ${erasure.blocked} blocked by ownership, ${erasure.avatarsPending} avatar(s) pending of ${erasure.due} due. See users.deletion_failure and the platform audit log (user.erasure_failed).`,
      );
    }

    this.logger.log('Data retention sweep complete');
    return { erasure };
  }
}
