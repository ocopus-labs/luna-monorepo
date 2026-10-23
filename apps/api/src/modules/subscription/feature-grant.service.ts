import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  FEATURE_GRANT_SOURCES,
  isValidGrantSlug,
  type FeatureGrantSource,
} from '@ocopus/domain';
import type { BusinessFeatureGrant } from '@prisma/client';
import { DAY_MS, writePlatformAudit } from 'src/lib/billing';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionService } from './subscription.service';
import type { AdminBillingActor } from './business-billing.service';

/** A grant can run at most this long (the 6-month comp fits with room). */
export const MAX_GRANT_DAYS = 2 * 366;

export interface FeatureGrantInput {
  slug: string;
  source: string;
  /** null = no end (only for `addon`, which ends with its billing). */
  expiresAt: Date | null;
  reason: string;
}

export type FeatureGrantView = Pick<
  BusinessFeatureGrant,
  | 'id'
  | 'slug'
  | 'source'
  | 'expiresAt'
  | 'createdBy'
  | 'createdAt'
  | 'endedAt'
  | 'endReason'
> & { live: boolean };

/**
 * Per-business feature grants (pricing v3 §2.2): what the platform admin
 * (and, in P3, the grandfather job) gives a business on top of its plan.
 * Every query is scoped by `restaurantId`; every write runs under the
 * business's billing lock, writes a tenant audit row and a platform audit
 * row in the same transaction, and drops the business's cached access
 * state after commit (`invalidateBusinessBilling`), so the guard, the
 * capability set and the business context see it on the next request.
 */
@Injectable()
export class FeatureGrantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptions: SubscriptionService,
  ) {}

  static viewOf(g: BusinessFeatureGrant, now: Date): FeatureGrantView {
    return {
      id: g.id,
      slug: g.slug,
      source: g.source,
      expiresAt: g.expiresAt,
      createdBy: g.createdBy,
      createdAt: g.createdAt,
      endedAt: g.endedAt,
      endReason: g.endReason,
      live: !g.endedAt && (!g.expiresAt || g.expiresAt > now),
    };
  }

  /** Validate the input; throws `FEATURE_GRANT_INVALID` with the field. */
  static validate(input: FeatureGrantInput, now: Date): void {
    const invalid = (field: string, message: string) =>
      new BadRequestException({
        code: 'FEATURE_GRANT_INVALID',
        message,
        details: { field },
      });
    if (!isValidGrantSlug(input.slug)) {
      throw invalid(
        'slug',
        'Choose a feature from the registry or a paid tier (tier:STARTER … tier:ENTERPRISE).',
      );
    }
    if (!(FEATURE_GRANT_SOURCES as readonly string[]).includes(input.source)) {
      throw invalid('source', 'The source must be grandfather, comp or addon.');
    }
    if (input.expiresAt === null) {
      if (input.source !== 'addon') {
        throw invalid('expiresAt', 'A grandfather or comp grant needs an end date.');
      }
      return;
    }
    const t = input.expiresAt.getTime();
    if (
      Number.isNaN(t) ||
      t <= now.getTime() ||
      t - now.getTime() > MAX_GRANT_DAYS * DAY_MS
    ) {
      throw invalid(
        'expiresAt',
        'Choose an end date in the future, at most two years away.',
      );
    }
  }

  private async assertBusiness(restaurantId: string) {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { id: true },
    });
    if (!business) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found',
      });
    }
  }

  /** Every grant of one business, live first, newest first. */
  async list(
    restaurantId: string,
    now = new Date(),
  ): Promise<FeatureGrantView[]> {
    await this.assertBusiness(restaurantId);
    const rows = await this.prisma.businessFeatureGrant.findMany({
      where: { restaurantId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows
      .map((g) => FeatureGrantService.viewOf(g, now))
      .sort((a, b) => Number(b.live) - Number(a.live));
  }

  /**
   * Grant (or renew) a feature or a tier. One row per (business, slug,
   * source): granting again revives an ended row with the new end date.
   */
  async grant(
    restaurantId: string,
    input: FeatureGrantInput,
    admin: AdminBillingActor,
    now = new Date(),
  ): Promise<FeatureGrantView> {
    const reason = (input.reason ?? '').trim();
    if (reason.length < 3) {
      throw new BadRequestException({
        code: 'REASON_REQUIRED',
        message: 'Give a reason (at least 3 characters).',
      });
    }
    FeatureGrantService.validate(input, now);
    await this.assertBusiness(restaurantId);
    const source = input.source as FeatureGrantSource;
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${restaurantId}`}))`;
      const before = await tx.businessFeatureGrant.findUnique({
        where: {
          restaurantId_slug_source: { restaurantId, slug: input.slug, source },
        },
      });
      const saved = await tx.businessFeatureGrant.upsert({
        where: {
          restaurantId_slug_source: { restaurantId, slug: input.slug, source },
        },
        create: {
          restaurantId,
          slug: input.slug,
          source,
          expiresAt: input.expiresAt,
          createdBy: admin.adminId,
        },
        update: {
          expiresAt: input.expiresAt,
          createdBy: admin.adminId,
          endedAt: null,
          endReason: null,
          endedBy: null,
        },
      });
      const details = {
        grantId: saved.id,
        slug: saved.slug,
        source: saved.source,
        expiresAt: saved.expiresAt?.toISOString() ?? null,
        renewed: !!before,
      };
      await tx.auditLog.create({
        data: {
          restaurantId,
          userId: admin.adminId,
          action: 'billing.feature_grant',
          resource: 'subscription',
          resourceId: saved.id,
          details: { ...details, byPlatformAdmin: true },
        },
      });
      await writePlatformAudit(tx, {
        actorUserId: admin.adminId,
        action: 'admin.billing.feature_grant',
        targetType: 'business',
        targetId: restaurantId,
        restaurantId,
        reason,
        before: before
          ? {
              expiresAt: before.expiresAt?.toISOString() ?? null,
              endedAt: before.endedAt?.toISOString() ?? null,
            }
          : null,
        after: details,
        ip: admin.ipAddress ?? null,
        userAgent: admin.userAgent ?? null,
      });
      return saved;
    });
    await this.subscriptions.invalidateBusiness(restaurantId);
    return FeatureGrantService.viewOf(row, now);
  }

  /**
   * End a live grant now. What it granted turns read-only for the usual
   * grace window when the plan doesn't grant it (`reopenGraceForGrantsInTx`).
   */
  async revoke(
    restaurantId: string,
    grantId: string,
    reasonIn: string,
    admin: AdminBillingActor,
    now = new Date(),
  ): Promise<FeatureGrantView> {
    const reason = (reasonIn ?? '').trim();
    if (reason.length < 3) {
      throw new BadRequestException({
        code: 'REASON_REQUIRED',
        message: 'Give a reason (at least 3 characters).',
      });
    }
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${restaurantId}`}))`;
      // Scoped by business: a grant id from another business is a 404.
      const grant = await tx.businessFeatureGrant.findFirst({
        where: { id: grantId, restaurantId },
      });
      if (!grant) {
        throw new NotFoundException({
          code: 'FEATURE_GRANT_NOT_FOUND',
          message: 'Grant not found',
        });
      }
      if (grant.endedAt || (grant.expiresAt && grant.expiresAt <= now)) {
        throw new ConflictException({
          code: 'FEATURE_GRANT_ENDED',
          message: 'This grant has already ended.',
        });
      }
      const ended = await tx.businessFeatureGrant.update({
        where: { id: grant.id },
        data: { endedAt: now, endReason: 'revoked', endedBy: admin.adminId },
      });
      const graceOpened = await this.subscriptions.reopenGraceForGrantsInTx(
        tx,
        restaurantId,
        now,
      );
      const details = {
        grantId: grant.id,
        slug: grant.slug,
        source: grant.source,
        graceOpened,
      };
      await tx.auditLog.create({
        data: {
          restaurantId,
          userId: admin.adminId,
          action: 'billing.feature_grant_revoke',
          resource: 'subscription',
          resourceId: grant.id,
          details: { ...details, byPlatformAdmin: true },
        },
      });
      await writePlatformAudit(tx, {
        actorUserId: admin.adminId,
        action: 'admin.billing.feature_grant_revoke',
        targetType: 'business',
        targetId: restaurantId,
        restaurantId,
        reason,
        before: { expiresAt: grant.expiresAt?.toISOString() ?? null },
        after: details,
        ip: admin.ipAddress ?? null,
        userAgent: admin.userAgent ?? null,
      });
      return ended;
    });
    await this.subscriptions.invalidateBusiness(restaurantId);
    return FeatureGrantService.viewOf(row, now);
  }
}
