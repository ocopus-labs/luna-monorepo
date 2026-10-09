import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from '../prisma/prisma.service';
import { EndCustomerAnonymizationService } from './end-customer-anonymization.service';

const GRACE_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

/** The email domain EndCustomerAnonymizationService writes on anonymisation. */
const ANONYMISED_EMAIL_SUFFIX = '@redacted.local';

/**
 * Retention sweep for the end-customer identity system (GDPR Article 5(1)(e),
 * storage limitation). Complements the staff-side DataRetentionService, which
 * does not touch end-customer tables:
 *  - purges expired end-customer sessions and verification tokens
 *  - enforces the 30-day erasure grace period by anonymizing accounts whose
 *    deletionRequestedAt has lapsed
 */
@Injectable()
export class EndCustomerRetentionService {
  private readonly logger = new Logger(EndCustomerRetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly anonymization: EndCustomerAnonymizationService,
  ) {}

  // 03:45, staggered from the other 3 AM jobs so they don't contend for the DB.
  @Cron('45 3 * * *')
  @CronLock('end-customer:retention', { ttlMs: 15 * 60 * 1000 })
  async executeRetentionPolicies() {
    const now = new Date();
    this.logger.log('Starting end-customer retention sweep...');

    // 1. Purge expired sessions.
    const sessions = await this.prisma.endCustomerSession.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    if (sessions.count > 0) {
      this.logger.log(`Purged ${sessions.count} expired end-customer sessions`);
    }

    // 2. Purge expired verification tokens.
    const tokens = await this.prisma.endCustomerVerification.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    if (tokens.count > 0) {
      this.logger.log(
        `Purged ${tokens.count} expired end-customer verification tokens`,
      );
    }

    // 3. Anonymize accounts past the 30-day erasure grace period.
    const cutoff = new Date(now.getTime() - GRACE_PERIOD_MS);
    const pending = await this.prisma.endCustomer.findMany({
      where: {
        deletionRequestedAt: { lt: cutoff },
        // Skip accounts anonymised on an earlier run (BE-CUS-52): anonymisation
        // keeps deletionRequestedAt and rewrites email to
        // `deleted-<hash>@redacted.local`. email is nullable (phone-only
        // sign-ups) and a bare NOT would drop NULL rows in SQL, so a NULL email
        // counts as not yet anonymised.
        OR: [
          { email: null },
          { NOT: { email: { endsWith: ANONYMISED_EMAIL_SUFFIX } } },
        ],
      },
      select: { id: true },
    });

    for (const ec of pending) {
      try {
        await this.anonymization.anonymizeEndCustomer(ec.id);
        this.logger.log(
          `Anonymized end-customer ${ec.id} (deletion grace period expired)`,
        );
      } catch (err) {
        this.logger.error(`Failed to anonymize end-customer ${ec.id}: ${err}`);
      }
    }

    this.logger.log('End-customer retention sweep complete');
  }
}
