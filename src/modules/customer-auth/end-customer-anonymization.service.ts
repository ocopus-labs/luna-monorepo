import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../../lib/tenant';

/**
 * GDPR erasure (Article 17) for end-customer accounts. Mirrors the staff-side
 * AnonymizationService: a 30-day grace period (deletionRequestedAt) enforced by
 * a retention cron, then in-place anonymization that preserves relational
 * integrity — the account row and its order history stay, but every piece of
 * PII is redacted.
 *
 * An end-customer spans multiple businesses (one Customer profile each), so the
 * anonymization is legitimately cross-tenant and runs inside the sanctioned
 * TenantContext.runCrossTenant escape hatch.
 */
@Injectable()
export class EndCustomerAnonymizationService {
  private readonly logger = new Logger(EndCustomerAnonymizationService.name);

  constructor(private readonly prisma: PrismaService) {}

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 16);
  }

  /**
   * Request erasure with a 30-day grace period. The retention cron performs the
   * irreversible anonymization once the grace period lapses.
   */
  async requestDeletion(endCustomerId: string): Promise<{ message: string }> {
    await this.prisma.endCustomer.update({
      where: { id: endCustomerId },
      data: { deletionRequestedAt: new Date() },
    });
    this.logger.log(`End-customer ${endCustomerId} requested deletion`);
    return {
      message:
        'Account deletion requested. Your data will be anonymized after 30 days. Sign in again before then to cancel.',
    };
  }

  /** Cancel a pending erasure request. */
  async cancelDeletion(endCustomerId: string): Promise<{ message: string }> {
    await this.prisma.endCustomer.update({
      where: { id: endCustomerId },
      data: { deletionRequestedAt: null },
    });
    return { message: 'Deletion request cancelled.' };
  }

  /**
   * Irreversibly anonymize an end-customer and all their PII across every
   * business they transacted with. Preserves relational structure (accounts,
   * order history) but strips identifying data. Idempotent-safe: a missing
   * account is a no-op.
   */
  async anonymizeEndCustomer(endCustomerId: string): Promise<void> {
    await TenantContext.runCrossTenant(() =>
      this.prisma.$transaction(async (tx) => {
        const ec = await tx.endCustomer.findUnique({
          where: { id: endCustomerId },
        });
        if (!ec) return;

        const idHash = this.hash(endCustomerId);

        // 1. Redact the end-customer identity. email/phoneNumber are unique, so
        // use the id hash to keep the redacted values distinct.
        await tx.endCustomer.update({
          where: { id: endCustomerId },
          data: {
            name: 'Deleted User',
            email: `deleted-${idHash}@redacted.local`,
            phoneNumber: `REDACTED-${idHash}`,
            image: null,
            emailVerified: false,
            phoneNumberVerified: false,
            phoneNumberVerifiedAt: null,
            marketingOptIn: false,
          },
        });

        // 2. Redact the per-business Customer profiles that reference this
        // account (name/contact/tax/address + the searchable blind indexes).
        await tx.customer.updateMany({
          where: { endCustomerId },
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

        // 3. Delete auth artifacts (sessions, OAuth/password accounts). Both
        // cascade on account delete, but the account row is retained, so remove
        // them explicitly.
        await tx.endCustomerSession.deleteMany({ where: { endCustomerId } });
        await tx.endCustomerAccount.deleteMany({ where: { endCustomerId } });

        // 4. Purge verification tokens keyed by the (now redacted) identifiers.
        const identifiers = [ec.email, ec.phoneNumber].filter(
          (v): v is string => !!v,
        );
        if (identifiers.length > 0) {
          await tx.endCustomerVerification.deleteMany({
            where: { identifier: { in: identifiers } },
          });
        }

        this.logger.log(
          `Anonymized end-customer ${endCustomerId} (hash: ${idHash})`,
        );
      }),
    );
  }
}
