import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CONSENT_TYPES, type ConsentType } from './dto/consent.dto';

/** Current privacy-policy version consents are recorded against. */
export const CURRENT_CONSENT_VERSION =
  process.env.CONSENT_POLICY_VERSION || '1.0';

interface ConsentContext {
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Consent management (GDPR Art. 7 / ePrivacy). Consent is stored as an
 * append-only log of ConsentRecord rows so the full history — including the
 * policy version and the IP/UA at the time — is auditable. The "effective"
 * state for a user is the latest, non-revoked record per consent type.
 */
@Injectable()
export class ConsentService {
  private readonly logger = new Logger(ConsentService.name);

  constructor(private readonly prisma: PrismaService) {}

  private assertValidType(type: string): asserts type is ConsentType {
    if (!CONSENT_TYPES.includes(type as ConsentType)) {
      throw new BadRequestException(`Unknown consent type: ${type}`);
    }
  }

  /** Append consent choices, stamping the policy version and request context. */
  async record(params: {
    userId?: string | null;
    sessionId?: string | null;
    consents: { type: string; granted: boolean }[];
    version?: string;
    context?: ConsentContext;
  }) {
    const version = params.version || CURRENT_CONSENT_VERSION;
    const records = [];
    for (const c of params.consents) {
      this.assertValidType(c.type);
      records.push(
        await this.prisma.consentRecord.create({
          data: {
            userId: params.userId ?? null,
            sessionId: params.sessionId ?? null,
            consentType: c.type,
            granted: c.granted,
            version,
            ipAddress: params.context?.ipAddress,
            userAgent: params.context?.userAgent,
          },
        }),
      );
    }
    this.logger.log(
      `Recorded ${records.length} consent choice(s) for ${params.userId ?? 'anonymous'} (v${version})`,
    );
    return records;
  }

  /** Full consent history for a user, newest first. */
  async getHistory(userId: string) {
    return this.prisma.consentRecord.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * The current effective consent per type: the most recent record wins, and a
   * record only counts as granted if it was granted AND not later revoked.
   */
  async getEffective(userId: string): Promise<Record<string, boolean>> {
    const records = await this.prisma.consentRecord.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    const effective: Record<string, boolean> = {};
    for (const r of records) {
      if (r.consentType in effective) continue; // latest per type already seen
      effective[r.consentType] = r.granted && r.revokedAt == null;
    }
    return effective;
  }

  /**
   * Withdraw consent for a type (GDPR Art. 7(3)). Stamps `revokedAt` on the
   * prior active grants so the column reflects the withdrawal, and appends an
   * explicit `granted: false` event so the effective state flips.
   */
  async revoke(userId: string, consentType: string, context?: ConsentContext) {
    this.assertValidType(consentType);
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      await tx.consentRecord.updateMany({
        where: { userId, consentType, granted: true, revokedAt: null },
        data: { revokedAt: now },
      });
      const record = await tx.consentRecord.create({
        data: {
          userId,
          consentType,
          granted: false,
          version: CURRENT_CONSENT_VERSION,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
          revokedAt: now,
        },
      });
      this.logger.log(`Revoked '${consentType}' consent for ${userId}`);
      return record;
    });
  }
}
