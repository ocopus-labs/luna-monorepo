import { TEAM_MEMBER_REMOVED } from '@ocopus/domain';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LimitCheckResult, UsageStats } from './interfaces';

const FREE_PLAN_DEFAULTS = {
  maxOrdersPerMonth: 100,
  maxLocations: 1,
  maxTeamMembers: 2,
} as const;

@Injectable()
export class UsageTrackingService {
  private readonly logger = new Logger(UsageTrackingService.name);

  constructor(private prisma: PrismaService) {}

  /**
   * Current usage-counting window: the CALENDAR month.
   *
   * NOTE: this is deliberately *not* the billing period. `Subscription.
   * currentPeriodStart/End` follow the payment provider's anniversary date, so
   * a customer who subscribes on the 15th has usage that resets on the 1st
   * while their invoice runs 15th-to-15th. Anything user-facing must label
   * these two windows separately rather than conflating them.
   */
  private getCurrentPeriod(at: Date = new Date()): { start: Date; end: Date } {
    const start = new Date(at.getFullYear(), at.getMonth(), 1);
    const end = new Date(at.getFullYear(), at.getMonth() + 1, 0, 23, 59, 59);
    return { start, end };
  }

  /**
   * Get or create the usage record for the period containing `at` (default:
   * now, the current period).
   */
  async getOrCreateUsageRecord(
    subscriptionId: string,
    restaurantId: string,
    at?: Date,
  ) {
    const { start, end } = this.getCurrentPeriod(at);

    let usageRecord = await this.prisma.usageRecord.findFirst({
      where: {
        subscriptionId,
        restaurantId,
        periodStart: start,
      },
    });

    if (!usageRecord) {
      usageRecord = await this.prisma.usageRecord.create({
        data: {
          subscriptionId,
          restaurantId,
          periodStart: start,
          periodEnd: end,
          ordersCount: 0,
        },
      });
    }

    return usageRecord;
  }

  /**
   * Get the applicable subscription for a restaurant.
   * Checks franchise-level subscription first, then falls back to owner's subscription.
   */
  private async getSubscriptionForRestaurant(restaurantId: string) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { franchiseId: true, ownerId: true },
    });

    if (!restaurant) return null;

    // Check franchise subscription first
    if (restaurant.franchiseId) {
      const franchiseSub = await this.prisma.subscription.findFirst({
        where: {
          franchiseId: restaurant.franchiseId,
          status: { in: ['active', 'trialing'] },
          currentPeriodEnd: { gt: new Date() },
        },
        include: { plan: true },
      });
      if (franchiseSub) return franchiseSub;
    }

    // Fall back to owner's subscription
    const ownerSub = await this.prisma.subscription.findFirst({
      where: {
        userId: restaurant.ownerId,
        status: { in: ['active', 'trialing'] },
      },
      include: { plan: true },
    });

    return ownerSub;
  }

  /**
   * Increment order usage for a restaurant, in the calendar month the order
   * was placed (`at`, default now). An order delivered late (the outbox
   * backlog, a retried job) counts toward its own month, never the current
   * one, so a backlog can't eat into this month's plan limit.
   */
  async incrementOrderUsage(restaurantId: string, at?: Date): Promise<void> {
    const subscription = await this.getSubscriptionForRestaurant(restaurantId);

    if (!subscription) {
      this.logger.debug(
        `No active subscription found for restaurant ${restaurantId}`,
      );
      return;
    }

    const usageRecord = await this.getOrCreateUsageRecord(
      subscription.id,
      restaurantId,
      at,
    );

    await this.prisma.usageRecord.update({
      where: { id: usageRecord.id },
      data: { ordersCount: { increment: 1 } },
    });

    this.logger.debug(
      `Incremented order usage for restaurant ${restaurantId}, new count: ${usageRecord.ordersCount + 1}`,
    );
  }

  /**
   * Check if a restaurant can create more orders this month
   */
  async checkOrderLimit(restaurantId: string): Promise<LimitCheckResult> {
    const subscription = await this.getSubscriptionForRestaurant(restaurantId);

    if (!subscription) {
      // No subscription = use free plan defaults
      return {
        allowed: true,
        current: 0,
        limit: FREE_PLAN_DEFAULTS.maxOrdersPerMonth,
        message: 'No subscription found, using free plan limits',
      };
    }

    const plan = subscription.plan;

    // Unlimited orders
    if (plan.maxOrdersPerMonth === -1) {
      return { allowed: true, current: 0, limit: -1 };
    }

    const usageRecord = await this.getOrCreateUsageRecord(
      subscription.id,
      restaurantId,
    );

    const allowed = usageRecord.ordersCount < plan.maxOrdersPerMonth;

    return {
      allowed,
      current: usageRecord.ordersCount,
      limit: plan.maxOrdersPerMonth,
      message: allowed
        ? undefined
        : `Monthly order limit reached (${usageRecord.ordersCount}/${plan.maxOrdersPerMonth}). Please upgrade your plan.`,
    };
  }

  /**
   * Check if a user can add more locations.
   * Accepts optional franchiseId — when provided, checks franchise subscription and counts franchise locations.
   */
  async checkLocationLimit(
    userId: string,
    franchiseId?: string,
  ): Promise<LimitCheckResult> {
    // If franchise-scoped, check franchise subscription
    if (franchiseId) {
      const franchiseSub = await this.prisma.subscription.findFirst({
        where: {
          franchiseId,
          status: { in: ['active', 'trialing'] },
          currentPeriodEnd: { gt: new Date() },
        },
        include: { plan: true },
      });

      const currentCount = await this.prisma.restaurant.count({
        where: { franchiseId, status: { not: 'deleted' } },
      });

      if (!franchiseSub) {
        // Fall through to user-level check below
      } else {
        const plan = franchiseSub.plan;
        if (plan.maxLocations === -1) {
          return { allowed: true, current: currentCount, limit: -1 };
        }
        const allowed = currentCount < plan.maxLocations;
        return {
          allowed,
          current: currentCount,
          limit: plan.maxLocations,
          message: allowed
            ? undefined
            : `Franchise location limit reached (${currentCount}/${plan.maxLocations}). Please upgrade your plan.`,
        };
      }
    }

    // User-level subscription check
    const subscription = await this.prisma.subscription.findFirst({
      where: {
        userId,
        status: { in: ['active', 'trialing'] },
      },
      include: { plan: true },
    });

    if (!subscription) {
      const currentCount = await this.prisma.restaurant.count({
        where: { ownerId: userId },
      });
      return {
        allowed: currentCount < FREE_PLAN_DEFAULTS.maxLocations,
        current: currentCount,
        limit: FREE_PLAN_DEFAULTS.maxLocations,
      };
    }

    const plan = subscription.plan;

    if (plan.maxLocations === -1) {
      return { allowed: true, current: 0, limit: -1 };
    }

    const currentCount = await this.prisma.restaurant.count({
      where: { ownerId: userId },
    });

    const allowed = currentCount < plan.maxLocations;

    return {
      allowed,
      current: currentCount,
      limit: plan.maxLocations,
      message: allowed
        ? undefined
        : `Location limit reached (${currentCount}/${plan.maxLocations}). Please upgrade your plan.`,
    };
  }

  /**
   * Check if a business can add more team members
   */
  async checkTeamMemberLimit(restaurantId: string): Promise<LimitCheckResult> {
    const subscription = await this.getSubscriptionForRestaurant(restaurantId);

    if (!subscription) {
      const currentCount = await this.prisma.businessUser.count({
        where: { restaurantId, status: { not: TEAM_MEMBER_REMOVED } },
      });
      return {
        allowed: currentCount < FREE_PLAN_DEFAULTS.maxTeamMembers,
        current: currentCount,
        limit: FREE_PLAN_DEFAULTS.maxTeamMembers,
      };
    }

    const plan = subscription.plan;

    if (plan.maxTeamMembers === -1) {
      return { allowed: true, current: 0, limit: -1 };
    }

    // Removed members keep their row for history (BE-TEAM-11) but hold no seat.
    const currentCount = await this.prisma.businessUser.count({
      where: { restaurantId, status: { not: TEAM_MEMBER_REMOVED } },
    });

    const allowed = currentCount < plan.maxTeamMembers;

    return {
      allowed,
      current: currentCount,
      limit: plan.maxTeamMembers,
      message: allowed
        ? undefined
        : `Team member limit reached (${currentCount}/${plan.maxTeamMembers}). Please upgrade your plan.`,
    };
  }

  /**
   * Get current usage stats for a user
   */
  async getCurrentUsage(userId: string): Promise<UsageStats> {
    const subscription = await this.prisma.subscription.findFirst({
      where: {
        userId,
        status: { in: ['active', 'trialing'] },
      },
      include: { plan: true },
    });

    const { start, end } = this.getCurrentPeriod();

    // Get all restaurants owned by user
    const restaurants = await this.prisma.restaurant.findMany({
      where: { ownerId: userId },
      select: { id: true },
    });

    // Get total orders this month across all restaurants
    let ordersThisMonth = 0;
    if (subscription) {
      const usageRecords = await this.prisma.usageRecord.findMany({
        where: {
          subscriptionId: subscription.id,
          periodStart: start,
        },
      });
      ordersThisMonth = usageRecords.reduce((sum, r) => sum + r.ordersCount, 0);
    }

    // Team members per owned business. The limit applies per business (see
    // checkTeamMemberLimit), so the meter compares the largest team with it;
    // the total is reported alongside.
    const teams = await this.prisma.businessUser.groupBy({
      by: ['restaurantId'],
      where: {
        restaurantId: { in: restaurants.map((r) => r.id) },
        status: { not: TEAM_MEMBER_REMOVED },
      },
      _count: { _all: true },
    });
    const teamMembersCount = teams.reduce((sum, t) => sum + t._count._all, 0);
    const largestTeamSize = teams.reduce(
      (max, t) => Math.max(max, t._count._all),
      0,
    );

    const plan = subscription?.plan;

    return {
      ordersThisMonth,
      orderLimit:
        plan?.maxOrdersPerMonth ?? FREE_PLAN_DEFAULTS.maxOrdersPerMonth,
      locationsCount: restaurants.length,
      locationLimit: plan?.maxLocations ?? FREE_PLAN_DEFAULTS.maxLocations,
      teamMembersCount,
      largestTeamSize,
      teamMemberLimit:
        plan?.maxTeamMembers ?? FREE_PLAN_DEFAULTS.maxTeamMembers,
      periodStart: start,
      periodEnd: end,
    };
  }

  /**
   * Reset monthly usage for a subscription
   */
  async resetMonthlyUsage(subscriptionId: string): Promise<void> {
    const { start } = this.getCurrentPeriod();

    await this.prisma.usageRecord.updateMany({
      where: {
        subscriptionId,
        periodStart: start,
      },
      data: { ordersCount: 0 },
    });

    this.logger.log(`Reset monthly usage for subscription ${subscriptionId}`);
  }
}
