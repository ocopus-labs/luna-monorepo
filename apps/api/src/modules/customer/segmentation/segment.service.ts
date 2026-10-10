import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  SEGMENT_PREVIEW_ROWS,
  maskEmailAddress,
  maskPhoneLast4,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  decryptField,
  isCiphertextEnvelope,
} from 'src/lib/crypto/field-encryption';
import { CreateSegmentDto } from './dto';
import {
  normalizeSegmentRules,
  segmentMembersSql,
  type SegmentRules,
} from './segment-sql';

interface BusinessFacts {
  timezone: string;
  loyaltyOn: boolean;
}

/**
 * Customer segments (customers-brief §5.6; BE-CUS-11, -40, -45). Rules are
 * typed and evaluated in one SQL over the shared net-of-refunds aggregate;
 * the preview is name plus masked contact only, never ciphertext.
 */
@Injectable()
export class SegmentService {
  private readonly logger = new Logger(SegmentService.name);

  constructor(private readonly prisma: PrismaService) {}

  private async business(businessId: string): Promise<BusinessFacts> {
    const r = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { timezone: true, enabledFeatures: true },
    });
    return {
      timezone: r?.timezone || 'Asia/Kolkata',
      loyaltyOn: !!r?.enabledFeatures?.includes('loyalty'),
    };
  }

  /** Validated rules for this business (tier rules need loyalty on). */
  async rulesFor(
    businessId: string,
    rules: unknown,
  ): Promise<{ rules: SegmentRules; biz: BusinessFacts }> {
    const biz = await this.business(businessId);
    const normalized = normalizeSegmentRules(rules, {
      loyaltyOn: biz.loyaltyOn,
    });
    if (normalized.tierId) {
      // A tier from another business would match nobody; say so instead.
      const tier = await this.prisma.loyaltyTier.findFirst({
        where: { id: normalized.tierId, restaurantId: businessId },
        select: { id: true },
      });
      if (!tier) {
        throw new BadRequestException({
          code: 'SEGMENT_RULE_INVALID',
          message: 'Pick one of this business’s loyalty tiers.',
          details: { field: 'tierId' },
        });
      }
    }
    return { rules: normalized, biz };
  }

  /** The members SQL for these rules (used by the campaign audience too). */
  membersSql(
    businessId: string,
    rules: SegmentRules,
    biz: BusinessFacts,
    extra?: Prisma.Sql,
  ) {
    return segmentMembersSql(businessId, rules, {
      timeZone: biz.timezone,
      now: new Date(),
      extra,
    });
  }

  /** Members and the email-reachable subset (granted email consent + an email). */
  private async counts(
    businessId: string,
    rules: SegmentRules,
    biz: BusinessFacts,
  ) {
    const rows = await this.prisma.$queryRaw<
      Array<{ members: bigint; reachable: bigint }>
    >(Prisma.sql`
      SELECT COUNT(*) AS members,
             COUNT(*) FILTER (
               WHERE c.email IS NOT NULL AND c.email <> '' AND c.status = 'active'
                 AND cc.state = 'granted'
             ) AS reachable
      FROM (${this.membersSql(businessId, rules, biz)}) m
      JOIN customers c ON c.id = m.customer_id AND c.restaurant_id = ${businessId}
      LEFT JOIN customer_consents cc
        ON cc.restaurant_id = ${businessId} AND cc.customer_id = m.customer_id
       AND cc.channel = 'email' AND cc.purpose = 'marketing'`);
    return {
      count: Number(rows[0]?.members ?? 0),
      emailReachable: Number(rows[0]?.reachable ?? 0),
    };
  }

  /** Legacy shape kept for MCP callers: ids are not returned any more. */
  async evaluateRules(
    businessId: string,
    rules: unknown,
  ): Promise<{ count: number; emailReachable: number }> {
    const r = await this.rulesFor(businessId, rules);
    return this.counts(businessId, r.rules, r.biz);
  }

  async createSegment(businessId: string, dto: CreateSegmentDto) {
    const { rules, biz } = await this.rulesFor(businessId, dto.rules);
    const { count, emailReachable } = await this.counts(businessId, rules, biz);
    const segment = await this.prisma.customerSegment.create({
      data: {
        restaurantId: businessId,
        name: dto.name.trim(),
        rules: rules as object,
        autoRefresh: dto.autoRefresh ?? false,
        customerCount: count,
        emailReachableCount: emailReachable,
        refreshedAt: new Date(),
      },
    });
    this.logger.log(`Segment created: ${segment.id} with ${count} customers`);
    return { message: 'Segment created', segment: this.view(segment, 0) };
  }

  private view(
    s: {
      id: string;
      name: string;
      rules: Prisma.JsonValue;
      autoRefresh: boolean;
      customerCount: number;
      emailReachableCount: number;
      refreshedAt: Date | null;
      createdAt: Date;
      updatedAt: Date;
    },
    draftCampaigns: number,
  ) {
    return {
      id: s.id,
      name: s.name,
      rules: (s.rules ?? {}) as SegmentRules,
      autoRefresh: s.autoRefresh,
      customerCount: s.customerCount,
      emailReachableCount: s.emailReachableCount,
      refreshedAt: s.refreshedAt ?? s.updatedAt,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      draftCampaigns,
    };
  }

  private async draftCounts(businessId: string, segmentIds: string[]) {
    if (!segmentIds.length) return new Map<string, number>();
    const rows = await this.prisma.campaign.groupBy({
      by: ['segmentId'],
      where: {
        restaurantId: businessId,
        segmentId: { in: segmentIds },
        status: 'draft',
      },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.segmentId, r._count._all]));
  }

  async getSegments(businessId: string) {
    const segments = await this.prisma.customerSegment.findMany({
      where: { restaurantId: businessId },
      orderBy: { createdAt: 'desc' },
    });
    const drafts = await this.draftCounts(
      businessId,
      segments.map((s) => s.id),
    );
    return {
      segments: segments.map((s) => this.view(s, drafts.get(s.id) ?? 0)),
    };
  }

  private async load(businessId: string, segmentId: string) {
    const segment = await this.prisma.customerSegment.findFirst({
      where: { id: segmentId, restaurantId: businessId },
    });
    if (!segment) {
      throw new NotFoundException({
        code: 'SEGMENT_NOT_FOUND',
        message: 'Segment not found',
      });
    }
    return segment;
  }

  async getSegment(businessId: string, segmentId: string) {
    const segment = await this.load(businessId, segmentId);
    const drafts = await this.draftCounts(businessId, [segment.id]);
    return { segment: this.view(segment, drafts.get(segment.id) ?? 0) };
  }

  /**
   * The live count and up to 20 members as name + masked email/phone
   * (BE-CUS-11): emails are decrypted here only to be masked; a value that
   * still looks like ciphertext is dropped, never returned.
   */
  async previewSegment(businessId: string, rawRules: unknown) {
    const { rules, biz } = await this.rulesFor(businessId, rawRules);
    const [{ count, emailReachable }, sample] = await Promise.all([
      this.counts(businessId, rules, biz),
      this.prisma.$queryRaw<
        Array<{
          id: string;
          name: string;
          email: string | null;
          phone_last4: string | null;
          consent: string | null;
        }>
      >(Prisma.sql`
        SELECT c.id, c.name, c.email, c.phone_last4, cc.state AS consent
        FROM (${this.membersSql(businessId, rules, biz)}) m
        JOIN customers c ON c.id = m.customer_id AND c.restaurant_id = ${businessId}
        LEFT JOIN customer_consents cc
          ON cc.restaurant_id = ${businessId} AND cc.customer_id = c.id
         AND cc.channel = 'email' AND cc.purpose = 'marketing'
        ORDER BY c.name ASC, c.id ASC
        LIMIT ${SEGMENT_PREVIEW_ROWS}`),
    ]);
    return {
      count,
      emailReachable,
      customers: sample.map((c) => {
        const email = c.email ? decryptField(c.email) : null;
        const safe = email && !isCiphertextEnvelope(email) ? email : null;
        return {
          id: c.id,
          name: c.name,
          emailMasked: maskEmailAddress(safe),
          phoneMasked: maskPhoneLast4(c.phone_last4),
          emailConsent: c.consent ?? null,
        };
      }),
    };
  }

  async refreshSegment(businessId: string, segmentId: string) {
    const segment = await this.load(businessId, segmentId);
    const { rules, biz } = await this.rulesFor(businessId, segment.rules);
    const { count, emailReachable } = await this.counts(businessId, rules, biz);
    await this.prisma.customerSegment.updateMany({
      where: { id: segmentId, restaurantId: businessId },
      data: {
        customerCount: count,
        emailReachableCount: emailReachable,
        refreshedAt: new Date(),
      },
    });
    return this.getSegment(businessId, segmentId).then((r) => ({
      message: 'Segment refreshed',
      ...r,
    }));
  }

  /**
   * Refused while a scheduled, sending or paused campaign uses it; draft
   * campaigns keep their audience "segment" with no segment and can't send
   * until recreated (the web warns first).
   */
  async deleteSegment(businessId: string, segmentId: string) {
    await this.load(businessId, segmentId);
    const live = await this.prisma.campaign.count({
      where: {
        restaurantId: businessId,
        segmentId,
        status: { in: ['scheduled', 'sending', 'paused'] },
      },
    });
    if (live > 0) {
      throw new ConflictException({
        code: 'SEGMENT_IN_USE',
        message:
          'A scheduled or sending campaign uses this segment. Finish or cancel it first.',
        details: { campaigns: live },
      });
    }
    await this.prisma.customerSegment.deleteMany({
      where: { id: segmentId, restaurantId: businessId },
    });
    return { message: 'Segment deleted' };
  }
}
