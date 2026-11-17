import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma, type Subscription } from '@prisma/client';
import {
  featureGranted,
  getAvailableFeatures,
  getFeatureBySlug,
  getFeatureTypeConfig,
  FREE_PICK_SLUGS,
  PLAN_FEATURE_SLUGS,
  TIER_ORDER,
  tierRank,
  tierWithGrants,
  type FeatureTier,
} from '@ocopus/domain';
import { CronLock } from 'src/lib/locks';
import {
  bumpBusinessContextVersion,
  invalidateBusinessBilling,
  invalidateBusinessFeatureCache,
} from 'src/lib/common/utils/access-cache.util';
import {
  billingConfig,
  DAY_MS,
  LIVE_STATUSES,
  resolveEntitlement,
  type Entitlement,
  GATEWAY_BILLED_WHERE,
  isDodoRow,
  conversionKeepsTrial,
  loadLiveGrants,
} from 'src/lib/billing';
import { blindIndex } from 'src/lib/crypto/field-encryption';
import { PrismaService } from 'src/modules/prisma';
import { PlanService } from './plan.service';
import { BILLING_GATEWAY, type BillingGateway } from './billing-gateway';

type Tx = Prisma.TransactionClient;

/** Billing-detail columns carried from a closed row to the one replacing it. */
export const BILLING_DETAIL_FIELDS = [
  'taxId',
  'billingLegalName',
  'billingStateCode',
  'billingPincode',
  'billingAddressLine1',
  'billingCity',
] as const;

export function carryBillingDetails(
  row: Pick<Subscription, (typeof BILLING_DETAIL_FIELDS)[number]> | null,
) {
  return {
    taxId: row?.taxId ?? null,
    billingLegalName: row?.billingLegalName ?? null,
    billingStateCode: row?.billingStateCode ?? null,
    billingPincode: row?.billingPincode ?? null,
    billingAddressLine1: row?.billingAddressLine1 ?? null,
    billingCity: row?.billingCity ?? null,
  };
}

export type TrialIneligibleReason =
  'trial_used' | 'gstin_used' | 'unverified_new_account';

export interface TrialEligibility {
  eligible: boolean;
  reason?: TrialIneligibleReason;
}

/**
 * Plan-feature display keys (`plan.features` JSON, `PlanFeaturesDto`) to
 * registry slugs; the domain's one map, so a new key can't miss here.
 */
const LEGACY_PLAN_FEATURES: Readonly<Record<string, string>> =
  PLAN_FEATURE_SLUGS;

/**
 * Per-business subscription lifecycle (platform-admin brief §3–§4): the
 * state transitions that aren't driven by the owner's billing page — a new
 * business's first row (Free or the owner's one trial), trial/comp end,
 * a scheduled cancel reaching its end, feature grace and its expiry — and
 * the entitlement reads other modules use.
 *
 * Every transition replaces the live row inside one transaction
 * (`replaceLiveRow`), so the partial unique index keeps exactly one live row
 * per business, and every write is followed by `invalidateBusiness`.
 */
/**
 * Pricing v4: a full feature the trim drops (`inventory`) leaves its lite
 * half (`simple-stock`, which it covered) switched on when the new tier
 * still grants that, so a Growth business moving to Starter, or a retail
 * one to Free, keeps its stock screens instead of losing them with the
 * full feature. Only adds slugs the tier offers; never one already kept.
 */
function withLiteHalves(
  before: readonly string[],
  kept: string[],
  available: ReadonlySet<string>,
): string[] {
  const dropped = before.filter((s) => !kept.includes(s));
  if (!dropped.length) return kept;
  const out = [...kept];
  for (const slug of available) {
    if (out.includes(slug)) continue;
    const covers = getFeatureBySlug(slug)?.coveredBy ?? [];
    if (covers.some((c) => dropped.includes(c))) out.push(slug);
  }
  return out;
}

@Injectable()
export class SubscriptionService implements OnModuleInit {
  private readonly logger = new Logger(SubscriptionService.name);

  /** The one-trial-per-GSTIN defence needs the blind-index key (§3.5). */
  onModuleInit() {
    if (!process.env.BLIND_INDEX_KEY) {
      const msg =
        'BLIND_INDEX_KEY is not set: the one-trial-per-GSTIN check is off (trials are still once per account).';
      if (process.env.NODE_ENV === 'production') this.logger.error(msg);
      else this.logger.warn(msg);
    }
  }

  constructor(
    private prisma: PrismaService,
    private planService: PlanService,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
    @Optional()
    @Inject(BILLING_GATEWAY)
    private readonly gateway?: BillingGateway,
  ) {}

  /** The business's entitlement now (the one resolver). */
  getEntitlement(businessId: string, now = new Date()): Promise<Entitlement> {
    return resolveEntitlement(this.prisma, businessId, now);
  }

  /** Cache-only (never throws): tier, biz-ctx and the API-key plan answer. */
  async invalidateBusiness(businessId: string | null | undefined) {
    await invalidateBusinessBilling(this.cacheManager, this.prisma, businessId);
  }

  // ── Trials (§3.5) ──────────────────────────────────────────────────────

  /** HMAC of the normalised GSTIN; null when unknown or no key is set. */
  static gstinTrialKey(gstin: string | null | undefined): string | null {
    const normalised = (gstin ?? '').replace(/\s+/g, '').toUpperCase();
    if (!normalised) return null;
    return blindIndex(`gstin-trial:${normalised}`) || null;
  }

  /**
   * Whether `ownerId` may start the app-side trial. Server-side farming
   * defences: one trial per account ever (PK), one per GSTIN across accounts,
   * and no trial for an unverified account younger than 24 h.
   */
  async trialEligibility(
    db: Pick<Tx, 'trialGrant' | 'user'>,
    ownerId: string,
    opts: { gstin?: string | null; now?: Date } = {},
  ): Promise<TrialEligibility> {
    const now = opts.now ?? new Date();
    const grant = await db.trialGrant.findUnique({
      where: { ownerUserId: ownerId },
      select: { ownerUserId: true },
    });
    if (grant) return { eligible: false, reason: 'trial_used' };
    const user = await db.user.findUnique({
      where: { id: ownerId },
      select: { emailVerified: true, createdAt: true },
    });
    if (
      user &&
      !user.emailVerified &&
      now.getTime() - user.createdAt.getTime() < DAY_MS
    ) {
      return { eligible: false, reason: 'unverified_new_account' };
    }
    const gstinKey = SubscriptionService.gstinTrialKey(opts.gstin);
    if (gstinKey) {
      const used = await db.trialGrant.findUnique({
        where: { gstinKey },
        select: { ownerUserId: true },
      });
      if (used) return { eligible: false, reason: 'gstin_used' };
    }
    return { eligible: true };
  }

  /**
   * A new business's first row, inside the business-create transaction:
   * the owner's one trial when eligible, else Free. The grant is claimed with
   * INSERT … ON CONFLICT DO NOTHING (`createMany` + `skipDuplicates`), so two
   * businesses created at once can't both win the trial, and a conflict
   * never aborts the surrounding transaction.
   */
  async startBusinessPlan(
    tx: Tx,
    input: {
      businessId: string;
      ownerId: string;
      gstin?: string | null;
      now?: Date;
    },
  ): Promise<{
    kind: 'trial' | 'free';
    reason?: TrialIneligibleReason;
    trialEndsAt?: Date;
  }> {
    const now = input.now ?? new Date();
    const cfg = billingConfig();
    const eligibility = await this.trialEligibility(tx, input.ownerId, {
      gstin: input.gstin,
      now,
    });
    const trialPlan = eligibility.eligible
      ? await tx.subscriptionPlan.findUnique({
          where: { slug: cfg.trialPlanSlug },
        })
      : null;

    if (trialPlan) {
      const endsAt = new Date(now.getTime() + cfg.trialDays * DAY_MS);
      const claimed = await tx.trialGrant.createMany({
        data: [
          {
            ownerUserId: input.ownerId,
            businessId: input.businessId,
            planId: trialPlan.id,
            startedAt: now,
            endsAt,
            gstinKey: SubscriptionService.gstinTrialKey(input.gstin),
          },
        ],
        skipDuplicates: true,
      });
      if (claimed.count === 1) {
        await tx.subscription.create({
          data: {
            businessId: input.businessId,
            billingUserId: input.ownerId,
            planId: trialPlan.id,
            status: 'trialing',
            source: 'trial',
            trialStart: now,
            trialEnd: endsAt,
          },
        });
        return { kind: 'trial', trialEndsAt: endsAt };
      }
    }

    const reason =
      eligibility.reason ?? (trialPlan ? ('trial_used' as const) : undefined);
    await this.createFreeRow(
      tx,
      input.businessId,
      input.ownerId,
      null,
      reason ? { trialIneligibleReason: reason } : undefined,
    );
    return { kind: 'free', reason };
  }

  // ── Row replacement ────────────────────────────────────────────────────

  async createFreeRow(
    tx: Tx,
    businessId: string,
    billingUserId: string,
    carryFrom: Pick<
      Subscription,
      (typeof BILLING_DETAIL_FIELDS)[number]
    > | null,
    metadata?: Prisma.InputJsonValue,
  ): Promise<Subscription> {
    const free = await tx.subscriptionPlan.findUnique({
      where: { slug: 'free' },
    });
    if (!free) throw new NotFoundException("Plan 'free' not found");
    return tx.subscription.create({
      data: {
        businessId,
        billingUserId,
        planId: free.id,
        status: 'active',
        source: 'free',
        ...carryBillingDetails(carryFrom),
        ...(metadata ? { metadata } : {}),
      },
    });
  }

  /**
   * End the business's live row (if any) as `closeAs` and open a Free row in
   * its place. Returns the closed row. The old row is closed first so the
   * partial unique index never sees two live rows.
   */
  async lapseToFree(
    tx: Tx,
    businessId: string,
    closeAs: 'expired' | 'canceled',
    now: Date,
  ): Promise<Subscription | null> {
    const live = await tx.subscription.findFirst({
      where: { businessId, status: { in: [...LIVE_STATUSES] } },
    });
    if (live) {
      await tx.subscription.update({
        where: { id: live.id },
        data: {
          status: closeAs,
          endedAt: now,
          cancelAtPeriodEnd: false,
          ...(closeAs === 'canceled' ? { canceledAt: now } : {}),
        },
      });
    }
    // The Free row belongs to the business's current owner. Billing details
    // carry over only when the payer hasn't changed: a GSTIN and legal name
    // don't move with a new proprietor (ownership transfer, §3.6).
    const business = await tx.business.findUnique({
      where: { id: businessId },
      select: { ownerId: true },
    });
    const payer = business?.ownerId ?? live?.billingUserId;
    if (payer) {
      await this.createFreeRow(
        tx,
        businessId,
        payer,
        live && live.billingUserId === payer ? live : null,
      );
    }
    await this.setFeatureGraceInTx(tx, businessId, 'FREE', now);
    return live;
  }

  /**
   * After a subscription row ended (Dodo cancelled/expired/failed it), make
   * sure the business has a live row: a Free one when nothing else is live.
   * Never closes another row — a late event for an old subscription must
   * not end the one that replaced it (BE-PA-07).
   */
  async ensureLiveRow(tx: Tx, businessId: string, now: Date): Promise<void> {
    const live = await tx.subscription.findFirst({
      where: { businessId, status: { in: [...LIVE_STATUSES] } },
      select: { id: true },
    });
    if (live) return;
    const business = await tx.business.findUnique({
      where: { id: businessId },
      select: { ownerId: true },
    });
    if (!business) return;
    const last = await tx.subscription.findFirst({
      where: { businessId, billingUserId: business.ownerId },
      orderBy: { createdAt: 'desc' },
    });
    await this.createFreeRow(tx, businessId, business.ownerId, last);
    await this.setFeatureGraceInTx(tx, businessId, 'FREE', now);
  }

  // ── Feature grace (§3.2, §3.4) ─────────────────────────────────────────

  /**
   * Open the read-only grace window when the business has features on that
   * `tier` doesn't grant, or more FREE extras than its slots. Idempotent:
   * an already-open window is not extended.
   */
  async setFeatureGraceInTx(
    tx: Tx,
    businessId: string,
    tier: FeatureTier,
    now: Date,
  ): Promise<boolean> {
    const biz = await tx.business.findUnique({
      where: { id: businessId },
      select: {
        type: true,
        enabledFeatures: true,
        featureGraceExpiresAt: true,
      },
    });
    if (!biz) return false;
    // A live grant keeps what it grants: a `tier:` grant raises the tier,
    // a feature grant keeps its slug (pricing v3 §2.2).
    const grants = (await loadLiveGrants(tx, businessId, now)).slugs;
    const effective = tierWithGrants(tier, grants);
    if (!SubscriptionService.exceedsTier(biz, effective, grants)) return false;
    if (biz.featureGraceExpiresAt && biz.featureGraceExpiresAt > now) {
      return false;
    }
    await tx.business.update({
      where: { id: businessId },
      data: {
        featureGraceExpiresAt: new Date(
          now.getTime() + billingConfig().featureGraceDays * DAY_MS,
        ),
      },
    });
    return true;
  }

  /**
   * The features `tier` keeps for this business, in their current order.
   *
   * Pricing v3: a `planDecides` toggle (online ordering, online bookings,
   * reviews) the type offers is kept even when `tier` doesn't grant it. It is
   * default-on for food types and the gate checks the plan at request time,
   * so neither grace nor the trim fires for it, and an upgrade turns it back
   * on by itself. A `planOnly` feature is never in `enabledFeatures`, so the
   * trim never sees one.
   */
  static featuresWithinTier(
    biz: { type: string; enabledFeatures: string[] },
    tierIn: FeatureTier,
    grants: readonly string[] = [],
  ): string[] {
    // Pricing v3 §2.2: a `tier:` grant raises the tier, a feature grant keeps
    // its slug (and is never a slot-limited pick).
    const tier = tierWithGrants(tierIn, grants);
    const config = getFeatureTypeConfig(biz.type);
    const core = new Set(config.coreFeatures);
    const offered = new Set(config.availableFeatures);
    const available = new Set(
      getAvailableFeatures(tier, biz.type, grants).map((f) => f.slug),
    );
    for (const slug of offered) {
      if (getFeatureBySlug(slug)?.planDecides) available.add(slug);
    }
    // Plans v2: only the Free picks are slot-limited, and only on FREE; the
    // oldest picks (enabledFeatures order) are the ones kept.
    const slots = tierRank(tier) === 0 ? config.freeExtraSlots : Infinity;
    let picks = 0;
    const kept: string[] = [];
    for (const slug of biz.enabledFeatures) {
      if (core.has(slug)) {
        kept.push(slug);
        continue;
      }
      if (!available.has(slug)) continue;
      if (FREE_PICK_SLUGS.includes(slug) && !grants.includes(slug)) {
        if (picks >= slots) continue;
        picks++;
      }
      kept.push(slug);
    }
    return withLiteHalves(biz.enabledFeatures, kept, available);
  }

  static exceedsTier(
    biz: { type: string; enabledFeatures: string[] },
    tier: FeatureTier,
    grants: readonly string[] = [],
  ): boolean {
    // Pricing v4 L2: compare sets, not lengths. The trim may add a lite half
    // (`simple-stock` for a dropped `inventory`), so the same count can hide
    // a dropped feature.
    const kept = new Set(
      SubscriptionService.featuresWithinTier(biz, tier, grants),
    );
    return biz.enabledFeatures.some((slug) => !kept.has(slug));
  }

  // ── Jobs ───────────────────────────────────────────────────────────────

  /**
   * Hourly: app-side states that end with time and no Dodo event —
   * trials (§4 step 2), comps (step 14) and a cancelled Dodo row whose paid
   * period is over (step 9). Each lapses to Free with grace on extras.
   * `resolveEntitlement` already answers Free the moment they end; this
   * makes the rows (and the banner) agree.
   */
  @Cron(CronExpression.EVERY_HOUR)
  @CronLock('billing:lapses', { ttlMs: 10 * 60 * 1000 })
  async handleLapses(now = new Date()): Promise<number> {
    const due = await this.prisma.subscription.findMany({
      where: {
        OR: [
          { status: 'trialing', trialEnd: { lte: now } },
          {
            status: 'active',
            source: { in: ['comp', 'admin'] },
            compUntil: { lte: now },
          },
        ],
      },
      select: { id: true, businessId: true, status: true },
      take: 500,
    });

    // Cancelled gateway-billed rows past their period, with no live row yet.
    const cancelled = await this.prisma.subscription.findMany({
      where: {
        status: 'canceled',
        source: GATEWAY_BILLED_WHERE,
        currentPeriodEnd: { lte: now },
        endedAt: null,
      },
      select: { id: true, businessId: true },
      take: 500,
    });

    let lapsed = 0;
    // One bad row must not stop the batch; each runs under the business's
    // billing lock (the webhook and checkout take the same one).
    const lockBusiness = (tx: Tx, id: string) =>
      tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${id}`}))`;
    for (const row of due) {
      try {
        await this.prisma.$transaction(async (tx) => {
          await lockBusiness(tx, row.businessId!);
          // Re-read under the transaction: a checkout may have replaced it.
          const fresh = await tx.subscription.findUnique({
            where: { id: row.id },
          });
          if (!fresh || fresh.status !== row.status) return;
          // An approved AutoPay conversion starts at the trial end: keep the
          // trial until Razorpay's first debit lands (bounded), so the
          // business never drops to Free and can't start a second mandate.
          if (fresh.status === 'trialing' && conversionKeepsTrial(fresh, now)) {
            return;
          }
          await this.lapseToFree(tx, row.businessId!, 'expired', now);
          if (row.status === 'trialing') {
            await tx.trialGrant.updateMany({
              where: { businessId: row.businessId, endedAt: null },
              data: { endedAt: now, endReason: 'ended' },
            });
          }
        });
        await this.invalidateBusiness(row.businessId);
        lapsed++;
      } catch (err) {
        this.logger.error(
          `Lapse of subscription ${row.id} failed: ${err instanceof Error ? err.name : 'error'}`,
        );
      }
    }
    for (const row of cancelled) {
      try {
        await this.prisma.$transaction(async (tx) => {
          await lockBusiness(tx, row.businessId!);
          await tx.subscription.update({
            where: { id: row.id },
            data: { endedAt: now },
          });
          const live = await tx.subscription.findFirst({
            where: {
              businessId: row.businessId,
              status: { in: [...LIVE_STATUSES] },
            },
            select: { id: true },
          });
          if (!live)
            await this.lapseToFree(tx, row.businessId!, 'expired', now);
        });
        await this.invalidateBusiness(row.businessId);
        lapsed++;
      } catch (err) {
        this.logger.error(
          `Period end of subscription ${row.id} failed: ${err instanceof Error ? err.name : 'error'}`,
        );
      }
    }
    if (lapsed > 0) this.logger.log(`Lapsed ${lapsed} subscriptions to Free`);
    return lapsed;
  }

  /**
   * Hourly: a grace window that has ended switches off what the business's
   * plan no longer grants (and FREE extras over the slot count), keeping the
   * rest. Used to trim to core only, which also dropped extras Free allows.
   */
  @Cron(CronExpression.EVERY_HOUR)
  @CronLock('subscription:expired-grace-periods')
  async handleExpiredGracePeriods(now = new Date()): Promise<number> {
    const expired = await this.prisma.business.findMany({
      where: { featureGraceExpiresAt: { lte: now } },
      select: { id: true, type: true, enabledFeatures: true, slug: true },
      take: 500,
    });

    for (const biz of expired) {
      const { tier, grants } = await resolveEntitlement(
        this.prisma,
        biz.id,
        now,
      );
      const kept = SubscriptionService.featuresWithinTier(biz, tier, grants);
      await this.prisma.business.update({
        where: { id: biz.id },
        data: { enabledFeatures: kept, featureGraceExpiresAt: null },
      });
      // Pricing v3 §3.8: no plan for the outlet hub any more: the hub flag
      // goes (tills already stopped following it: `devices/keys`), so they
      // run on the cloud and their own offline outbox.
      if (!featureGranted(tier, 'lan-hub', kept, grants)) {
        await this.prisma.device.updateMany({
          where: { businessId: biz.id, isHub: true },
          data: {
            isHub: false,
            hubDesignatedAt: null,
            hubDesignatedBy: null,
            hubStatus: Prisma.DbNull,
            hubStatusAt: null,
          },
        });
      }
      // Without these the trimmed extras stayed enforceable for up to 5 min
      // (guard) and visible in the frontend context (M5 / IDT-28).
      await invalidateBusinessFeatureCache(this.cacheManager, biz.id);
      await bumpBusinessContextVersion(this.cacheManager, biz.slug);
    }

    if (expired.length > 0) {
      this.logger.log(
        `Trimmed features for ${expired.length} businesses with expired grace`,
      );
    }
    return expired.length;
  }

  /**
   * Every 10 minutes (pricing v3 §2.2): a feature grant that has reached its
   * end stops counting the moment it ends (`resolveEntitlement` filters on
   * `expiresAt`); this marks it ended and, when the business now has
   * features on that its plan doesn't grant, opens the usual read-only
   * grace, after which `handleExpiredGracePeriods` switches them off. The
   * short interval keeps the gap between the end and the grace (when those
   * features answer FEATURE_NOT_IN_PLAN) small; the query is one indexed
   * scan of unended, due rows.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  @CronLock('billing:feature-grant-expiry')
  async handleExpiredGrants(now = new Date()): Promise<number> {
    const due = await this.prisma.businessFeatureGrant.findMany({
      where: { endedAt: null, expiresAt: { lte: now } },
      select: { id: true, businessId: true },
      orderBy: { expiresAt: 'asc' },
      take: 500,
    });
    const businesses = [...new Set(due.map((g) => g.businessId))];
    let ended = 0;
    for (const businessId of businesses) {
      try {
        await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing:${businessId}`}))`;
          const res = await tx.businessFeatureGrant.updateMany({
            where: { businessId, endedAt: null, expiresAt: { lte: now } },
            data: { endedAt: now, endReason: 'expired' },
          });
          ended += res.count;
          await this.reopenGraceForGrantsInTx(tx, businessId, now);
        });
        await this.invalidateBusiness(businessId);
      } catch (err) {
        this.logger.error(
          `Grant expiry for business ${businessId} failed: ${err instanceof Error ? err.name : 'error'}`,
        );
      }
    }
    if (ended > 0) this.logger.log(`Ended ${ended} expired feature grants`);
    return ended;
  }

  /**
   * After a grant ended (expired or revoked): open the read-only grace when
   * the business has features on that what's left no longer grants. Uses the
   * subscription's own tier; `setFeatureGraceInTx` adds the remaining grants.
   */
  async reopenGraceForGrantsInTx(
    tx: Tx,
    businessId: string,
    now: Date,
  ): Promise<boolean> {
    const { tier } = await resolveEntitlement(
      {
        subscription: tx.subscription,
        subscriptionPlan: tx.subscriptionPlan,
      },
      businessId,
      now,
    );
    return this.setFeatureGraceInTx(tx, businessId, tier, now);
  }

  // ── Ownership and GSTIN (§3.5, §3.6) ───────────────────────────────────

  /**
   * After a business changes owner (D3): the trial was the old owner's, so a
   * trialing business drops to Free; a Dodo subscription paid by the old
   * owner is set to cancel at period end (Dodo first), and the new owner is
   * asked to subscribe before then (banner: cancel scheduled).
   */
  async handleOwnershipTransfer(
    businessId: string,
    newOwnerId: string,
    now = new Date(),
  ): Promise<void> {
    const live = await this.prisma.subscription.findFirst({
      where: { businessId, status: { in: [...LIVE_STATUSES] } },
    });
    if (!live) return;
    if (live.status === 'trialing' || live.source === 'trial') {
      await this.prisma.$transaction(async (tx) => {
        await this.lapseToFree(tx, businessId, 'expired', now);
        await tx.trialGrant.updateMany({
          where: { businessId, endedAt: null },
          data: { endedAt: now, endReason: 'ownership_transfer' },
        });
      });
    } else if (
      isDodoRow(live) &&
      live.billingUserId !== newOwnerId &&
      !live.cancelAtPeriodEnd &&
      this.gateway
    ) {
      await this.gateway.setCancelAtPeriodEnd(live.dodoSubscriptionId, true);
      await this.prisma.subscription.update({
        where: { id: live.id },
        data: { cancelAtPeriodEnd: true },
      });
    }
    await this.invalidateBusiness(businessId);
  }

  /**
   * A GSTIN saved during a trial (§3.5): bind it to the owner's grant; if
   * another account already trialled with it, the trial ends now.
   */
  async bindTrialGstin(
    businessId: string,
    ownerId: string,
    gstin: string,
    now = new Date(),
  ): Promise<'bound' | 'ended' | 'noop'> {
    const key = SubscriptionService.gstinTrialKey(gstin);
    if (!key) return 'noop';
    const other = await this.prisma.trialGrant.findUnique({
      where: { gstinKey: key },
      select: { ownerUserId: true },
    });
    if (other && other.ownerUserId !== ownerId) {
      const live = await this.prisma.subscription.findFirst({
        where: { businessId, status: 'trialing' },
        select: { id: true },
      });
      if (!live) return 'noop';
      await this.prisma.$transaction(async (tx) => {
        await this.lapseToFree(tx, businessId, 'expired', now);
        await tx.trialGrant.updateMany({
          where: { ownerUserId: ownerId, endedAt: null },
          data: { endedAt: now, endReason: 'gstin_used' },
        });
      });
      await this.invalidateBusiness(businessId);
      return 'ended';
    }
    if (!other) {
      const bound = await this.prisma.trialGrant.updateMany({
        where: { ownerUserId: ownerId, gstinKey: null },
        data: { gstinKey: key },
      });
      return bound.count ? 'bound' : 'noop';
    }
    return 'noop';
  }

  // ── Reads for other modules ────────────────────────────────────────────

  /**
   * Brand gate (D13, FRN-FR-04/08): founding a brand needs a business the
   * owner owns whose plan grants the company tools. Pricing v4 (DECISIONS
   * #7): a new brand is a same-owner company (only the founder's own
   * outlets join it as company outlets), so GROWTH or above qualifies
   * (`company`); franchisees only join through join codes, which need
   * Enterprise coverage (`FranchiseService.assertHqWritable` with
   * `network`). Phase A has no founding-business field on the create
   * request, so any active business the owner owns qualifies.
   */
  async checkMultiLocationAccess(ownerId: string): Promise<{
    allowed: boolean;
    message?: string;
  }> {
    const owned = await this.prisma.business.findMany({
      where: { ownerId, status: 'active' },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    for (const b of owned) {
      // A Growth+ plan or a `tier:GROWTH`+ grant (the tier already folds
      // it in). RX-36: a bare `franchise` or `company` grant (the
      // grandfather and design-partner coverage grants) keeps an outlet
      // covered in its brand but never lets its owner found new brands.
      const { tier } = await this.getEntitlement(b.id);
      if (TIER_ORDER[tier] >= TIER_ORDER.GROWTH) return { allowed: true };
    }
    return {
      allowed: false,
      message:
        'Grouping your locations needs a business on the Growth plan or above. Franchise networks need Enterprise.',
    };
  }

  /**
   * Whether the business's plan grants a registry feature (or a legacy plan
   * key: `api`, `kitchenDisplay`, `whiteLabel`, … `PLAN_FEATURE_SLUGS`). The registry's
   * `minimumTier` is the source of truth (D7); `plan.features` is display.
   */
  async checkBusinessFeatureAccess(
    businessId: string,
    feature: string,
  ): Promise<boolean> {
    const slug = LEGACY_PLAN_FEATURES[feature] ?? feature;
    if (!getFeatureBySlug(slug)) return false;
    const { tier, grants } = await this.getEntitlement(businessId);
    // No `enabledFeatures`: a Free pick is not a plan feature here.
    return featureGranted(tier, slug, undefined, grants);
  }

  /** Free plan row (throws when the plans haven't been seeded). */
  getFreePlan() {
    return this.planService.getFreePlan();
  }
}
