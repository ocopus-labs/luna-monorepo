import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { TIER_LABELS, getFeatureLabel, grantSlugTier } from '@ocopus/domain';
import { CronLock } from 'src/lib/locks';
import {
  DAY_MS,
  NOTICE_SOURCES,
  PLATFORM_TIME_ZONE,
  coveredByPlan,
  grantNoticeKey,
  grantNoticeStage,
  resolveEntitlement,
} from 'src/lib/billing';
import { primaryFrontendUrl } from 'src/lib/common/utils';
import { EMAIL_COPY, type GrantNoticeStage } from 'src/lib/i18n/email-copy';
import { dateLocaleOf, pick, type ServerLocale } from 'src/lib/i18n/locale';
import { loadStaffLocale } from 'src/lib/i18n/recipients';
import { PRODUCT_NAME } from 'src/lib/branding/brand';
import { PrismaService } from '../prisma/prisma.service';
import {
  BillingNoticeService,
  type NoticeResult,
} from './billing-notice.service';

/** Grants read per run (one run an hour). */
const BATCH = 2000;

/**
 * Pricing v3 P3: the emails about grandfather and comp grants
 * (`src/lib/billing/grant-notices.ts` decides the stage). One email per
 * business, source, end date and stage, to the business owner in their
 * language, through `BillingNoticeService.deliver`: the
 * `notice_deliveries` row is claimed first, so a retry, a second worker or
 * the next hourly run never sends it twice, and `MAIL_DELIVERY=off`
 * records it as suppressed (turning mail on later never resends history).
 * No notice when the business's own plan already gives what the grant did.
 */
@Injectable()
export class GrantNoticeService {
  private readonly logger = new Logger(GrantNoticeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: BillingNoticeService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  @CronLock('billing:grant-notices', { ttlMs: 30 * 60 * 1000 })
  async runGrantNotices(now = new Date()): Promise<number> {
    const grants = await this.prisma.businessFeatureGrant.findMany({
      where: {
        source: { in: [...NOTICE_SOURCES] },
        expiresAt: { gt: new Date(now.getTime() - 3 * DAY_MS) },
        OR: [
          { expiresAt: { lte: new Date(now.getTime() + 30 * DAY_MS) } },
          { createdAt: { gte: new Date(now.getTime() - 14 * DAY_MS) } },
        ],
      },
      select: {
        restaurantId: true,
        slug: true,
        source: true,
        createdAt: true,
        expiresAt: true,
        endedAt: true,
        endReason: true,
      },
      orderBy: { expiresAt: 'asc' },
      take: BATCH,
    });

    const groups = new Map<
      string,
      {
        restaurantId: string;
        source: string;
        expiresAt: Date;
        stage: GrantNoticeStage;
        slugs: string[];
      }
    >();
    for (const g of grants) {
      const stage = grantNoticeStage(g, now);
      if (!stage || !g.expiresAt) continue;
      const key = grantNoticeKey(stage, g.source, g.restaurantId, g.expiresAt);
      const group = groups.get(key) ?? {
        restaurantId: g.restaurantId,
        source: g.source,
        expiresAt: g.expiresAt,
        stage,
        slugs: [],
      };
      group.slugs.push(g.slug);
      groups.set(key, group);
    }

    let n = 0;
    for (const [key, group] of groups) {
      try {
        const result = await this.notifyGroup(key, group, now);
        if (result === 'sent' || result === 'suppressed') n++;
      } catch (err) {
        this.logger.warn(
          `Grant notice ${key} failed: ${err instanceof Error ? err.name : 'error'}`,
        );
      }
    }
    if (n > 0) this.logger.log(`Grant notices: ${n} delivered or suppressed`);
    return n;
  }

  private async notifyGroup(
    key: string,
    group: {
      restaurantId: string;
      source: string;
      expiresAt: Date;
      stage: GrantNoticeStage;
      slugs: string[];
    },
    now: Date,
  ): Promise<NoticeResult | 'skipped'> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: group.restaurantId },
      select: {
        id: true,
        name: true,
        type: true,
        slug: true,
        status: true,
        ownerId: true,
        enabledFeatures: true,
      },
    });
    if (!business || business.status === 'deleted') return 'skipped';
    // Upgraded since: the plan itself covers it, nothing ends.
    const own = await resolveEntitlement(
      {
        subscription: this.prisma.subscription,
        subscriptionPlan: this.prisma.subscriptionPlan,
      },
      business.id,
      now,
    );
    if (
      own.entitled !== 'trial' &&
      coveredByPlan(own.tier, business.enabledFeatures, group.slugs)
    ) {
      return 'skipped';
    }
    return this.notices.deliver(
      key,
      business.ownerId,
      business.id,
      async () => {
        const user = await this.prisma.user.findUnique({
          where: { id: business.ownerId },
          select: { email: true },
        });
        if (!user?.email) return null;
        const lang = await loadStaffLocale(
          this.prisma,
          business.ownerId,
          business.id,
        );
        const copy = pick(EMAIL_COPY, lang);
        const comp = group.source === 'comp';
        const what = copy.list([
          ...new Set(
            group.slugs.map((s) => grantLabel(s, comp, lang, business.type)),
          ),
        ]);
        const notice = copy.grantNotice({
          app: PRODUCT_NAME,
          business: business.name,
          stage: group.stage,
          what,
          tier: comp && group.slugs.every((s) => grantSlugTier(s) !== null),
          until: formatUntil(group.expiresAt, lang),
          url: `${primaryFrontendUrl()}/${business.type}/${business.slug}/settings/billing`,
        });
        return { email: user.email, data: { ...notice, lang } };
      },
      now,
    );
  }
}

/** A grant slug in words: a tier's name, or the feature in the language. */
export function grantLabel(
  slug: string,
  comp: boolean,
  lang: ServerLocale,
  businessType: string,
): string {
  const copy = pick(EMAIL_COPY, lang);
  const tier = grantSlugTier(slug);
  if (tier) return comp ? TIER_LABELS[tier] : copy.grantFeatures.devices;
  return copy.grantFeatures[slug] ?? getFeatureLabel(slug, businessType);
}

export function formatUntil(d: Date, lang: ServerLocale): string {
  return new Intl.DateTimeFormat(dateLocaleOf(lang), {
    timeZone: PLATFORM_TIME_ZONE,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(d);
}
