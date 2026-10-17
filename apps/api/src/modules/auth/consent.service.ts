import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  CONSENT_POLICY_VERSION,
  NOTICE_ACK_CONSENT,
  OPTIONAL_STAFF_CONSENTS,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CONSENT_TYPES, type ConsentType } from './dto/consent.dto';

/**
 * Current privacy-notice version consents and acknowledgements are recorded
 * against. It comes from `@ocopus/domain` only (no env override since
 * compliance PR-5): the published notice, the web app and the API must agree,
 * and an old `CONSENT_POLICY_VERSION=1.0` in someone's env would otherwise
 * silently cancel a re-acknowledgement.
 */
export const CURRENT_CONSENT_VERSION = CONSENT_POLICY_VERSION;

/** `GET /users/me/consents/notice`. */
export interface NoticeStatus {
  /** The notice version in force. */
  currentVersion: string;
  /** The latest version this user acknowledged, or null. */
  acknowledgedVersion: string | null;
  acknowledgedAt: string | null;
  /** True until the current version is acknowledged: the app holds on /consent. */
  required: boolean;
  /** Effective state of the optional, withdrawable consents. */
  optional: Record<(typeof OPTIONAL_STAFF_CONSENTS)[number], boolean>;
}

/** One business where the user acknowledged the assistant disclosure. */
export interface AssistantConsentEntry {
  businessId: string;
  businessName: string;
  version: string;
  acknowledgedAt: string;
}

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
    for (const c of params.consents) {
      this.assertValidType(c.type);
      if (c.type !== NOTICE_ACK_CONSENT) continue;
      // An acknowledgement is of a specific text: the one shown. A stale
      // version means the notice changed under the screen; re-read it.
      if (!params.userId || !c.granted) {
        throw new BadRequestException(
          'A notice acknowledgement needs a signed-in user and granted: true',
        );
      }
      if (version !== CURRENT_CONSENT_VERSION) {
        throw new ConflictException({
          code: 'NOTICE_VERSION_STALE',
          message:
            'The privacy notice changed since it was shown. Read it again before acknowledging.',
        });
      }
    }
    const records = [];
    for (const c of params.consents) {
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
    if (consentType === NOTICE_ACK_CONSENT || consentType === 'essential') {
      throw new BadRequestException(
        `'${consentType}' is not a consent that can be withdrawn`,
      );
    }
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

  /**
   * Where the user stands with the privacy notice (compliance PR-5): the
   * acknowledgement counts only for the current version, so bumping
   * `CONSENT_POLICY_VERSION` asks everyone again.
   */
  async noticeStatus(userId: string): Promise<NoticeStatus> {
    const [ack, effective] = await Promise.all([
      this.prisma.consentRecord.findFirst({
        where: { userId, consentType: NOTICE_ACK_CONSENT, granted: true },
        orderBy: { createdAt: 'desc' },
        select: { version: true, createdAt: true },
      }),
      this.getEffective(userId),
    ]);
    const optional = Object.fromEntries(
      OPTIONAL_STAFF_CONSENTS.map((t) => [t, effective[t] === true]),
    ) as NoticeStatus['optional'];
    return {
      currentVersion: CURRENT_CONSENT_VERSION,
      acknowledgedVersion: ack?.version ?? null,
      acknowledgedAt: ack?.createdAt.toISOString() ?? null,
      required: ack?.version !== CURRENT_CONSENT_VERSION,
      optional,
    };
  }

  /**
   * The businesses where this user acknowledged the assistant's data
   * disclosure (the optional AI consent), newest first. Scoped to the user;
   * names only of businesses they still belong to or once did.
   */
  async assistantConsents(userId: string): Promise<AssistantConsentEntry[]> {
    const rows = await this.prisma.agentConsent.findMany({
      where: { userId },
      orderBy: { acknowledgedAt: 'desc' },
      select: {
        restaurantId: true,
        version: true,
        acknowledgedAt: true,
        restaurant: { select: { name: true } },
      },
    });
    return rows.map((r) => ({
      businessId: r.restaurantId,
      businessName: r.restaurant.name,
      version: r.version,
      acknowledgedAt: r.acknowledgedAt.toISOString(),
    }));
  }

  /**
   * Withdraw the assistant consent for one business. The next question asks
   * again (the chat endpoint refuses with CONSENT_REQUIRED until then). The
   * withdrawal is recorded in that business's append-only audit log.
   */
  async withdrawAssistantConsent(
    userId: string,
    businessId: string,
    context?: ConsentContext,
  ): Promise<{ withdrawn: number }> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.agentConsent.deleteMany({
        where: { userId, restaurantId: businessId },
      });
      if (count === 0) {
        throw new NotFoundException('No assistant consent for this business');
      }
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'assistant.consent_withdrawn',
          resource: 'agent_consent',
          // No IP/UA: the business may be one the user has left, and the
          // consent ledger is where request context belongs.
          details: { withdrawn: count },
        },
      });
      this.logger.log(
        `Withdrew assistant consent for ${userId} in ${businessId}`,
      );
      return { withdrawn: count };
    });
  }
}
