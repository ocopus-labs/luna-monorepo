import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';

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
        await tx.customer.updateMany({
          where: { restaurantId: { in: businessIds } },
          data: {
            name: 'REDACTED',
            phone: `REDACTED-${idHash}`,
            email: null,
            taxId: null,
            address: Prisma.JsonNull,
            notes: null,
            phoneIndex: null,
            emailIndex: null,
          },
        });
      }

      // 4. Delete auth artifacts
      await tx.session.deleteMany({ where: { userId } });
      await tx.account.deleteMany({ where: { userId } });

      // 5. Redact PII from audit logs (preserve action history)
      await tx.auditLog.updateMany({
        where: { userId },
        data: { userId: `REDACTED-${idHash}` },
      });

      this.logger.log(`Anonymized user ${userId} (hash: ${idHash})`);
    });
  }

  /**
   * Request account deletion with 30-day grace period.
   * Sets deletionRequestedAt — a cron job processes expired requests.
   */
  async requestDeletion(userId: string): Promise<{ message: string }> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { deletionRequestedAt: new Date() },
    });

    // Log the request
    const businesses = await this.prisma.restaurant.findMany({
      where: { ownerId: userId },
      select: { id: true },
    });
    for (const biz of businesses) {
      await this.prisma.auditLog.create({
        data: {
          restaurantId: biz.id,
          userId,
          action: 'user.deletion_requested',
          resource: 'user',
          resourceId: userId,
          details: { gracePeriodDays: 30 } as object,
        },
      });
    }

    return {
      message:
        'Account deletion requested. Your data will be anonymized after 30 days. Contact support to cancel.',
    };
  }

  /**
   * Cancel a pending deletion request.
   */
  async cancelDeletion(userId: string): Promise<{ message: string }> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { deletionRequestedAt: null },
    });
    return { message: 'Deletion request cancelled.' };
  }
}
