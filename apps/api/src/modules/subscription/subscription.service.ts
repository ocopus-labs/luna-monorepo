import {
  Inject,
  Optional,
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import {
  bumpBusinessContextVersion,
  invalidateBusinessFeatureCache,
  invalidateOwnerBusinesses,
} from 'src/lib/common/utils/access-cache.util';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from '../prisma/prisma.service';
import { DodoService } from './dodo';
import { PlanService } from './plan.service';
import { UsageTrackingService } from './usage-tracking.service';
import { User, Subscription, SubscriptionPlan } from '@prisma/client';
import { getCoreFeatures } from '../business/config/feature-registry';
import { isFrontendUrl, primaryFrontendUrl } from 'src/lib/common/utils';

/** `url` with `key=value` set, keeping any query it already has. */
function withSearchParam(url: string, key: string, value: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set(key, value);
  return parsed.toString();
}

@Injectable()
export class SubscriptionService {
  private readonly logger = new Logger(SubscriptionService.name);
  private readonly appUrl: string;

  constructor(
    private prisma: PrismaService,
    private dodoService: DodoService,
    private planService: PlanService,
    private usageTracking: UsageTrackingService,
    private configService: ConfigService,
    @Optional()
    @Inject(CACHE_MANAGER)
    private readonly cacheManager?: Cache,
  ) {
    this.appUrl = primaryFrontendUrl();
  }

  /**
   * A subscription change for `userId` (the business owner) must reach every
   * business they own: `biz-ctx` embeds the subscription and API-key
   * validation caches the plan's `api` answer (M5). Cache-only; never throws.
   */
  async invalidateOwnerCaches(userId: string): Promise<void> {
    await invalidateOwnerBusinesses(this.cacheManager, this.prisma, userId);
  }

  /**
   * Get active subscription for a user
   */
  async getActiveSubscription(
    userId: string,
  ): Promise<(Subscription & { plan: SubscriptionPlan }) | null> {
    return this.prisma.subscription.findFirst({
      where: {
        userId,
        status: { in: ['active', 'trialing', 'past_due'] },
        currentPeriodEnd: { gt: new Date() },
      },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Get the subscription for a business by finding the owner's subscription
   */
  async getBusinessSubscription(
    businessId: string,
  ): Promise<(Subscription & { plan: SubscriptionPlan }) | null> {
    // Find the business owner
    const owner = await this.prisma.businessUser.findFirst({
      // Active only: a removed or suspended owner's row stays for history
      // (BE-TEAM-11) and must not decide this business's plan.
      where: {
        restaurantId: businessId,
        role: 'restaurant_owner',
        status: 'active',
      },
      orderBy: { joinedAt: 'asc' },
      select: { userId: true },
    });
    // The owner membership is the source (as the business context reads it);
    // a business created before memberships existed falls back to ownerId.
    const ownerId =
      owner?.userId ??
      (
        await this.prisma.restaurant.findFirst({
          where: { id: businessId },
          select: { ownerId: true },
        })
      )?.ownerId;

    if (!ownerId) {
      return null;
    }

    return this.getActiveSubscription(ownerId);
  }

  /**
   * Get subscription by Dodo subscription ID
   */
  async getByDodoSubscriptionId(dodoSubscriptionId: string) {
    return this.prisma.subscription.findUnique({
      where: { dodoSubscriptionId },
      include: { plan: true, user: true },
    });
  }

  /**
   * Create or get a subscription for a user
   * New users start on free plan
   */
  async ensureSubscription(
    userId: string,
  ): Promise<Subscription & { plan: SubscriptionPlan }> {
    const existing = await this.getActiveSubscription(userId);
    if (existing) {
      return existing;
    }

    // Create free subscription
    const freePlan = await this.planService.getFreePlan();
    const now = new Date();
    const periodEnd = new Date(
      now.getFullYear(),
      now.getMonth() + 1,
      now.getDate(),
    );

    const subscription = await this.prisma.subscription.create({
      data: {
        userId,
        planId: freePlan.id,
        status: 'active',
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
      },
      include: { plan: true },
    });

    this.logger.log(`Created free subscription for user ${userId}`);
    return subscription;
  }

  /**
   * Create checkout session for upgrading to a paid plan
   */
  async createCheckoutSession(
    user: User,
    planSlug: string,
    returnUrl?: string,
  ) {
    // BE-39: the return URL must be on our own frontend, or checkout becomes
    // an open redirect through the payment provider.
    if (returnUrl && !isFrontendUrl(returnUrl)) {
      throw new BadRequestException({
        code: 'RETURN_URL_NOT_ALLOWED',
        message: 'returnUrl must be on one of the frontend origins',
      });
    }

    const plan = await this.planService.getPlanBySlug(planSlug);

    if (!plan.dodoProductId) {
      throw new BadRequestException(
        `Plan '${planSlug}' is not available for purchase`,
      );
    }

    // Get or create subscription to store the dodo customer ID
    const subscription = await this.ensureSubscription(user.id);

    const checkout = await this.dodoService.createCheckoutSession({
      productId: plan.dodoProductId,
      customerEmail: user.email,
      customerName: user.name || user.email.split('@')[0],
      customerId: subscription.dodoCustomerId || undefined,
      returnUrl: withSearchParam(
        returnUrl || `${this.appUrl}/dashboard/subscriptions/result`,
        'from',
        'checkout',
      ),
      metadata: {
        user_id: user.id,
        plan_slug: planSlug,
      },
    });

    this.logger.log(
      `Created checkout session for user ${user.id}, plan ${planSlug}`,
    );

    return checkout;
  }

  /**
   * Handle subscription activation from webhook
   */
  async activateSubscription(
    dodoSubscriptionId: string,
    dodoCustomerId: string,
    dodoProductId: string,
    metadata: Record<string, string>,
    periodStart: Date,
    periodEnd: Date,
  ) {
    const userId = metadata.user_id;
    if (!userId) {
      throw new BadRequestException('Missing user_id in webhook metadata');
    }

    // Find the plan by Dodo product ID
    const plan = await this.planService.getPlanByDodoProductId(dodoProductId);
    if (!plan) {
      throw new NotFoundException(
        `Plan not found for Dodo product ${dodoProductId}`,
      );
    }

    // Get existing subscription
    const existing = await this.prisma.subscription.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });

    if (existing) {
      // Update existing subscription
      await this.prisma.subscription.update({
        where: { id: existing.id },
        data: {
          planId: plan.id,
          status: 'active',
          dodoSubscriptionId,
          dodoCustomerId,
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          cancelAtPeriodEnd: false,
          canceledAt: null,
        },
      });

      this.logger.log(
        `Upgraded subscription ${existing.id} to plan ${plan.slug}`,
      );
    } else {
      // Create new subscription
      await this.prisma.subscription.create({
        data: {
          userId,
          planId: plan.id,
          status: 'active',
          dodoSubscriptionId,
          dodoCustomerId,
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
        },
      });

      this.logger.log(
        `Created new subscription for user ${userId}, plan ${plan.slug}`,
      );
    }
    await this.invalidateOwnerCaches(userId);
  }

  /**
   * Cancel subscription
   */
  async cancelSubscription(userId: string, immediate = false) {
    const subscription = await this.getActiveSubscription(userId);
    if (!subscription) {
      throw new NotFoundException('No active subscription found');
    }

    if (subscription.plan.slug === 'free') {
      throw new BadRequestException('Cannot cancel free plan');
    }

    // IDT-06: the default is cancel at period end, at Dodo too. This used to
    // cancel immediately at Dodo while telling the owner they kept the plan
    // until the period ended, so they lost what they had paid for.
    if (subscription.dodoSubscriptionId) {
      await this.dodoService.cancelSubscription(
        subscription.dodoSubscriptionId,
        { immediate },
      );
    }

    if (immediate) {
      // Immediate cancellation - downgrade to free
      const freePlan = await this.planService.getFreePlan();
      await this.prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          status: 'canceled',
          canceledAt: new Date(),
          planId: freePlan.id,
        },
      });
      // Set grace period for feature extras
      await this.setFeatureGracePeriod(userId);
    } else {
      // Cancel at period end
      await this.prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          cancelAtPeriodEnd: true,
        },
      });
    }

    await this.invalidateOwnerCaches(userId);
    this.logger.log(
      `Cancelled subscription for user ${userId}, immediate: ${immediate}`,
    );

    return { success: true, cancelAtPeriodEnd: !immediate };
  }

  /**
   * Undo a cancel-at-period-end before the period ends (at Dodo and here).
   */
  async resumeSubscription(userId: string) {
    const subscription = await this.getActiveSubscription(userId);
    if (!subscription || !subscription.cancelAtPeriodEnd) {
      throw new BadRequestException(
        'There is no scheduled cancellation to undo',
      );
    }
    if (subscription.dodoSubscriptionId) {
      await this.dodoService.resumeSubscription(
        subscription.dodoSubscriptionId,
      );
    }
    await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: { cancelAtPeriodEnd: false },
    });
    await this.invalidateOwnerCaches(userId);
    return { success: true, cancelAtPeriodEnd: false };
  }

  /**
   * Handle subscription cancellation from webhook
   */
  async handleCancellation(dodoSubscriptionId: string) {
    const subscription = await this.getByDodoSubscriptionId(dodoSubscriptionId);
    if (!subscription) {
      this.logger.warn(
        `Subscription not found for Dodo ID: ${dodoSubscriptionId}`,
      );
      return;
    }

    // Downgrade to free plan
    const freePlan = await this.planService.getFreePlan();

    await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        status: 'canceled',
        canceledAt: new Date(),
        planId: freePlan.id,
        dodoSubscriptionId: null,
      },
    });

    // Set grace period for feature extras
    await this.setFeatureGracePeriod(subscription.userId);
    await this.invalidateOwnerCaches(subscription.userId);

    this.logger.log(
      `Subscription ${subscription.id} cancelled and downgraded to free`,
    );
  }

  /**
   * Handle payment failure from webhook
   */
  async handlePaymentFailure(dodoSubscriptionId: string) {
    const subscription = await this.getByDodoSubscriptionId(dodoSubscriptionId);
    if (!subscription) {
      return;
    }

    await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: { status: 'past_due' },
    });
    await this.invalidateOwnerCaches(subscription.userId);

    this.logger.warn(
      `Subscription ${subscription.id} marked as past_due due to payment failure`,
    );
  }

  /**
   * Update billing period after successful payment
   */
  async updateBillingPeriod(
    dodoSubscriptionId: string,
    periodStart: Date,
    periodEnd: Date,
  ) {
    const subscription = await this.getByDodoSubscriptionId(dodoSubscriptionId);
    if (!subscription) {
      return;
    }

    await this.prisma.subscription.update({
      where: { id: subscription.id },
      data: {
        status: 'active',
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
      },
    });

    // Reset usage for the new period
    await this.usageTracking.resetMonthlyUsage(subscription.id);
    await this.invalidateOwnerCaches(subscription.userId);

    this.logger.log(
      `Updated billing period for subscription ${subscription.id}`,
    );
  }

  /**
   * Plan-feature check for a *business*: the same `PlanService` test
   * `SubscriptionGuard` applies, but against the business owner's subscription
   * (`getBusinessSubscription`) rather than the caller's. A manager has no
   * subscription of their own, so checking the caller would refuse every
   * non-owner on an ENTERPRISE business.
   */
  async checkBusinessFeatureAccess(
    businessId: string,
    feature: string,
  ): Promise<boolean> {
    const subscription = await this.getBusinessSubscription(businessId);
    if (!subscription) return false;
    return this.planService.checkFeatureEnabled(subscription.plan, feature);
  }

  /**
   * Check if a user has access to a feature
   */
  async checkFeatureAccess(userId: string, feature: string): Promise<boolean> {
    const subscription = await this.getActiveSubscription(userId);
    if (!subscription) {
      return false;
    }

    return this.planService.checkFeatureEnabled(subscription.plan, feature);
  }

  /**
   * Whether the user's plan permits running more than one location, which is
   * the prerequisite for owning a franchise.
   *
   * Gated on `maxLocations` rather than a new `features.franchise` flag on
   * purpose: a new key would be absent from every SubscriptionPlan row already
   * in the database and would therefore read as false, silently blocking
   * existing paying customers until the seed was re-run. `maxLocations` is
   * already populated on every plan (free = 1, pro = 5, enterprise = -1).
   */
  async checkMultiLocationAccess(userId: string): Promise<{
    allowed: boolean;
    limit?: number;
    message?: string;
  }> {
    const subscription = await this.getActiveSubscription(userId);
    if (!subscription) {
      return {
        allowed: false,
        message:
          'An active subscription is required to create a franchise. Please choose a plan.',
      };
    }

    const limit = subscription.plan.maxLocations;
    // -1 is the unlimited sentinel used throughout the plan config.
    const allowed = limit === -1 || limit > 1;

    return {
      allowed,
      limit,
      message: allowed
        ? undefined
        : `Your ${subscription.plan.displayName} plan covers a single location. Upgrade to run a franchise with multiple locations.`,
    };
  }

  /**
   * Get customer portal URL
   */
  /**
   * Change plan for an existing subscriber.
   * Uses Dodo's changePlan API for active subscriptions, falls back to new checkout.
   */
  async changePlan(
    user: User,
    planSlug: string,
  ): Promise<{ changed: boolean; checkoutUrl?: string }> {
    const plan = await this.planService.getPlanBySlug(planSlug);

    if (!plan.dodoProductId) {
      throw new BadRequestException(
        `Plan '${planSlug}' is not available for purchase`,
      );
    }

    const subscription = await this.getActiveSubscription(user.id);

    // If user has an active Dodo subscription, use changePlan API directly
    if (subscription?.dodoSubscriptionId && subscription.status === 'active') {
      await this.dodoService.changePlan(
        subscription.dodoSubscriptionId,
        plan.dodoProductId,
      );

      await this.invalidateOwnerCaches(user.id);
      this.logger.log(
        `Changed plan for user ${user.id} to ${planSlug} via Dodo changePlan`,
      );

      return { changed: true };
    }

    // No active Dodo subscription - create a new checkout session
    const checkout = await this.createCheckoutSession(user, planSlug);

    return { changed: false, checkoutUrl: checkout.checkoutUrl };
  }

  async getCustomerPortalUrl(userId: string): Promise<string> {
    const subscription = await this.getActiveSubscription(userId);
    if (!subscription?.dodoCustomerId) {
      throw new BadRequestException(
        'No billing account found. Please upgrade to a paid plan first.',
      );
    }

    const portal = await this.dodoService.createPortalSession(
      subscription.dodoCustomerId,
    );
    return portal.link;
  }

  /**
   * Get current usage stats
   */
  async getCurrentUsage(userId: string) {
    return this.usageTracking.getCurrentUsage(userId);
  }

  /**
   * Check order limit for a restaurant
   */
  async checkOrderLimit(restaurantId: string) {
    return this.usageTracking.checkOrderLimit(restaurantId);
  }

  /**
   * Check location limit for a user
   */
  async checkLocationLimit(userId: string) {
    return this.usageTracking.checkLocationLimit(userId);
  }

  /**
   * Check team member limit for a restaurant
   */
  async checkTeamMemberLimit(restaurantId: string) {
    return this.usageTracking.checkTeamMemberLimit(restaurantId);
  }

  /**
   * Increment order usage after creating an order
   */
  /**
   * Cron: auto-disable extras after grace period expires (runs daily at 4 AM).
   * Trims features to core-only for businesses past their grace expiry.
   */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  @CronLock('subscription:expired-grace-periods')
  async handleExpiredGracePeriods() {
    const expired = await this.prisma.restaurant.findMany({
      where: {
        featureGraceExpiresAt: { lte: new Date() },
      },
      select: { id: true, type: true, enabledFeatures: true, slug: true },
    });

    for (const biz of expired) {
      const coreFeatures = getCoreFeatures(biz.type);
      await this.prisma.restaurant.update({
        where: { id: biz.id },
        data: {
          enabledFeatures: coreFeatures,
          featureGraceExpiresAt: null,
        },
      });
      // Without these the trimmed extras stayed enforceable for up to 5 min
      // (guard) and visible in the frontend context (M5 / IDT-28).
      await invalidateBusinessFeatureCache(this.cacheManager, biz.id);
      await bumpBusinessContextVersion(this.cacheManager, biz.slug);
    }

    if (expired.length > 0) {
      this.logger.log(
        `Auto-disabled extras for ${expired.length} businesses with expired grace period`,
      );
    }
  }

  /**
   * Cron: auto-downgrade subscriptions past their period end (runs daily at 5 AM).
   */
  @Cron('0 5 * * *')
  @CronLock('subscription:expired-subscriptions')
  async handleExpiredSubscriptions() {
    const now = new Date();

    const expired = await this.prisma.subscription.findMany({
      where: {
        cancelAtPeriodEnd: true,
        currentPeriodEnd: { lte: now },
        status: { in: ['active', 'trialing'] },
      },
      select: { id: true, userId: true },
    });

    if (expired.length === 0) return;

    const freePlan = await this.planService.getFreePlan();

    for (const sub of expired) {
      await this.prisma.subscription.update({
        where: { id: sub.id },
        data: {
          status: 'canceled',
          canceledAt: now,
          planId: freePlan.id,
          cancelAtPeriodEnd: false,
        },
      });
      await this.setFeatureGracePeriod(sub.userId);
      await this.invalidateOwnerCaches(sub.userId);
    }

    this.logger.log(
      `Auto-downgraded ${expired.length} subscriptions past period end`,
    );
  }

  async incrementOrderUsage(restaurantId: string) {
    return this.usageTracking.incrementOrderUsage(restaurantId);
  }

  /**
   * Set feature grace period on all businesses owned by a user.
   * Extras remain visible but read-only for 7 days after downgrade.
   */
  async setFeatureGracePeriod(userId: string) {
    const graceExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const businesses = await this.prisma.restaurant.findMany({
      where: { ownerId: userId },
      select: { id: true, type: true, enabledFeatures: true },
    });

    for (const biz of businesses) {
      const coreFeatures = getCoreFeatures(biz.type);
      const hasExtras = biz.enabledFeatures.some(
        (f) => !coreFeatures.includes(f),
      );
      if (hasExtras) {
        await this.prisma.restaurant.update({
          where: { id: biz.id },
          data: { featureGraceExpiresAt: graceExpiresAt },
        });
        // The guard enforces grace (read-only extras) from `biz-features`.
        await invalidateBusinessFeatureCache(this.cacheManager, biz.id);
      }
    }

    this.logger.log(
      `Set 7-day feature grace period for user ${userId} (${businesses.length} businesses)`,
    );
  }
}
