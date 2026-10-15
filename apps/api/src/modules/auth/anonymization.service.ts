import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import {
  eraseCustomerPii,
  redactCustomerCopies,
  withdrawAndZeroForErase,
} from 'src/lib/crypto';
import { USER_ROLES } from 'src/lib/auth/roles.constants';

/** Days between a deletion request and anonymisation. */
export const DELETION_GRACE_PERIOD_DAYS = 30;

/** When a deletion requested at `requestedAt` will be carried out. */
export function deletionScheduledFor(requestedAt: Date): Date {
  return new Date(
    requestedAt.getTime() + DELETION_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000,
  );
}

export interface DeletionBlocker {
  id: string;
  name: string;
  slug: string;
}

export interface DeletionBlockers {
  businesses: DeletionBlocker[];
  franchises: DeletionBlocker[];
}

export interface DeletionStatus {
  message: string;
  deletionRequestedAt: Date | null;
  deletionScheduledFor: Date | null;
}

@Injectable()
export class AnonymizationService {
  private readonly logger = new Logger(AnonymizationService.name);

  constructor(private readonly prisma: PrismaService) {}

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 16);
  }

  /**
   * Anonymize a user and all their PII across the platform.
   * Preserves relational integrity — orders, payments, audit logs keep
   * their structure but PII is redacted.
   */
  async anonymizeUser(userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // 1. Get user record
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) return;

      const idHash = this.hash(userId);

      // 1b. Team invitations to this address (BE-TEAM-06): the email is PII
      // of its own, so it goes before the user's own email is overwritten.
      // A pending one is cancelled, since nobody can accept it any more.
      const invitedEmail = user.email.trim().toLowerCase();
      const redactedEmail = `deleted-${idHash}@redacted.local`;
      await tx.teamInvitation.updateMany({
        where: { email: invitedEmail, status: 'pending' },
        data: { status: 'cancelled', cancelledAt: new Date() },
      });
      await tx.teamInvitation.updateMany({
        where: {
          OR: [{ email: invitedEmail }, { acceptedByUserId: userId }],
        },
        data: { email: redactedEmail, message: null },
      });

      // 2. Anonymize user record
      await tx.user.update({
        where: { id: userId },
        data: {
          name: 'Deleted User',
          email: `deleted-${idHash}@redacted.local`,
          image: null,
          emailVerified: false,
          twoFactorEnabled: false,
        },
      });

      // 3. Anonymize customer records linked to this user's businesses
      const businesses = await tx.restaurant.findMany({
        where: { ownerId: userId },
        select: { id: true },
      });
      const businessIds = businesses.map((b) => b.id);

      if (businessIds.length > 0) {
        // One statement with a per-row placeholder: the old updateMany wrote
        // the same `REDACTED-<hash>` phone into every row, which violated the
        // (now dropped) phone unique and rolled the whole erasure back once a
        // business had two customers (BE-CUS-13). The order/payment/delivery
        // copies of their contact details go too (BE-CUS-15).
        await redactCustomerCopies(tx, { restaurantIds: businessIds });
        await withdrawAndZeroForErase(tx, { restaurantIds: businessIds });
        await eraseCustomerPii(tx, { restaurantIds: businessIds }, null);
      }

      // 3b. Daily summary recipients (their phone or email, R7): deleted, so
      // nothing more is sent (deliveries cascade).
      await tx.notificationRecipient.deleteMany({ where: { userId } });

      // 3c. Offline (OFF-02b): their device PIN registrations go, and their
      // display name leaves the issued-grant copies kept for replay checks
      // (the signed copy on a device expires on its own, ≤ 5 days).
      await tx.devicePinUser.deleteMany({ where: { userId } });
      await tx.$executeRaw`
        UPDATE "offline_grants"
        SET "claims" = jsonb_set(
          "claims", '{staff}',
          (SELECT COALESCE(jsonb_agg(
             CASE WHEN s->>'uid' = ${userId}
                  THEN jsonb_set(s, '{name}', '"Deleted User"'::jsonb)
                  ELSE s END), '[]'::jsonb)
           FROM jsonb_array_elements("claims"->'staff') s))
        WHERE "claims"->'staff' @> ${JSON.stringify([{ uid: userId }])}::jsonb
      `;

      // 4. Delete auth artifacts
      await tx.session.deleteMany({ where: { userId } });
      await tx.account.deleteMany({ where: { userId } });

      // 5. Redact PII from audit logs (preserve action history)
      await tx.auditLog.updateMany({
        where: { userId },
        data: { userId: `REDACTED-${idHash}` },
      });
      // OFF-03a: the actor of synced offline commands (kept 30 days).
      await tx.syncCommand.updateMany({
        where: { actorUserId: userId },
        data: { actorUserId: `REDACTED-${idHash}` },
      });

      this.logger.log(`Anonymized user ${userId} (hash: ${idHash})`);
    });
  }

  /**
   * Businesses and franchises that block account deletion (BE-12, Q69).
   *
   * - A business blocks when the user is its owner of record (`ownerId`) or an
   *   active `restaurant_owner` member, and it is not deleted. Suspended
   *   businesses block too: anonymising their owner would orphan the tenant
   *   just the same.
   * - A franchise blocks when the user is its founding owner
   *   (`Franchise.ownerId`) and it is active.
   */
  async findDeletionBlockers(
    userId: string,
    db: Pick<Prisma.TransactionClient, 'restaurant' | 'franchise'> = this
      .prisma,
  ): Promise<DeletionBlockers> {
    const [businesses, franchises] = await Promise.all([
      db.restaurant.findMany({
        where: {
          status: { not: 'deleted' },
          OR: [
            { ownerId: userId },
            {
              businessUsers: {
                some: {
                  userId,
                  role: USER_ROLES.RESTAURANT_OWNER,
                  status: 'active',
                },
              },
            },
          ],
        },
        select: { id: true, name: true, slug: true },
        orderBy: { name: 'asc' },
      }),
      db.franchise.findMany({
        where: { ownerId: userId, status: 'active' },
        select: { id: true, name: true, slug: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    return { businesses, franchises };
  }

  /**
   * Request account deletion with a 30-day grace period. Sets
   * `deletionRequestedAt`; the retention cron anonymises the account once the
   * grace period has passed. Sign-in keeps working, so the user can cancel.
   *
   * Refused with `ACCOUNT_OWNS_BUSINESSES` while the user owns a business or
   * founded an active franchise. A repeat request keeps the original date
   * rather than restarting the grace period.
   */
  async requestDeletion(userId: string): Promise<DeletionStatus> {
    const blockers = await this.findDeletionBlockers(userId);
    if (blockers.businesses.length > 0 || blockers.franchises.length > 0) {
      throw new ConflictException({
        code: 'ACCOUNT_OWNS_BUSINESSES',
        message:
          'Transfer or delete the businesses and franchises you own before deleting your account.',
        details: blockers,
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { deletionRequestedAt: true },
    });
    if (!user) throw new NotFoundException('User not found');

    let requestedAt = user.deletionRequestedAt;
    if (!requestedAt) {
      requestedAt = new Date();
      await this.prisma.user.update({
        where: { id: userId },
        data: { deletionRequestedAt: requestedAt },
      });
      this.logger.log(`User ${userId} requested account deletion`);
    }

    const scheduledFor = deletionScheduledFor(requestedAt);
    return {
      message: `Account deletion requested. Your account will be anonymised on ${scheduledFor.toISOString().slice(0, 10)}, after a ${DELETION_GRACE_PERIOD_DAYS}-day grace period. You can still sign in and cancel until then.`,
      deletionRequestedAt: requestedAt,
      deletionScheduledFor: scheduledFor,
    };
  }

  /**
   * Cancel a pending deletion request. A no-op when none is pending.
   */
  async cancelDeletion(userId: string): Promise<DeletionStatus> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { deletionRequestedAt: null },
    });
    return {
      message: 'Deletion request cancelled. Your account stays active.',
      deletionRequestedAt: null,
      deletionScheduledFor: null,
    };
  }
}
