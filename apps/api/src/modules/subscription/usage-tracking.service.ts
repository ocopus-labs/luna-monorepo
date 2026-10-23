import { TEAM_MEMBER_REMOVED } from '@ocopus/domain';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  limitForApi,
  businessMonthRange,
  carriedOrderCount,
  resolveEntitlement,
} from 'src/lib/billing';
import { LimitCheckResult } from './interfaces';

export interface BusinessUsage {
  metric: 'teamMembers' | 'ordersPerMonth' | 'devices';
  used: number;
  /** null = unlimited, 0 = not included. */
  limit: number | null;
}

/**
 * Plan limits, per business (platform-admin brief §3.4, D6): team members,
 * bills per business-local calendar month and (pricing v3) paired devices. There is no location limit any more: every
 * business pays for itself.
 *
 * Orders are *counted* inside the order transaction (`consumeOrderQuota` in
 * `src/lib/billing`); this service only reads.
 */
@Injectable()
export class UsageTrackingService {
  constructor(private prisma: PrismaService) {}

  private countSeats(
    db: Pick<Prisma.TransactionClient, 'businessUser'>,
    restaurantId: string,
  ) {
    // Removed members keep their row for history (BE-TEAM-11) but hold no seat.
    return db.businessUser.count({
      where: { restaurantId, status: { not: TEAM_MEMBER_REMOVED } },
    });
  }

  private countDevices(
    db: Pick<Prisma.TransactionClient, 'device'>,
    restaurantId: string,
  ) {
    // Shared devices paired to this business and not revoked. Personal
    // devices belong to a person (restaurantId null) and don't count. An
    // empty id would drop the filter and count every tenant's devices.
    if (!restaurantId) {
      throw new Error('countDevices needs a business id');
    }
    return db.device.count({ where: { restaurantId, revokedAt: null } });
  }

  /**
   * Device check (pricing v3: Free 1, Starter 3, Growth+ unlimited). Read
   * only for now: P4 calls it before issuing a pairing code and on claim,
   * inside the transaction that holds the pairing advisory lock (pass `db`).
   */
  async checkDeviceLimit(
    restaurantId: string,
    db?: Prisma.TransactionClient,
  ): Promise<LimitCheckResult> {
    const client = db ?? this.prisma;
    const entitlement = await resolveEntitlement(client, restaurantId);
    const limit = entitlement.limits.devices;
    const current = await this.countDevices(client, restaurantId);
    if (limit === -1) return { allowed: true, current, limit: -1 };
    const allowed = current < limit;
    return {
      allowed,
      current,
      limit,
      message: allowed
        ? undefined
        : `This business has paired its ${limit} ${limit === 1 ? 'device' : 'devices'} on the ${entitlement.plan.displayName} plan. The owner can upgrade to add more.`,
    };
  }

  /**
   * Seat check for invite and accept. Pass the transaction when the caller
   * holds the team advisory lock, so the count and the insert agree.
   */
  async checkTeamMemberLimit(
    restaurantId: string,
    db?: Prisma.TransactionClient,
  ): Promise<LimitCheckResult> {
    const client = db ?? this.prisma;
    const entitlement = await resolveEntitlement(client, restaurantId);
    const limit = entitlement.limits.teamMembers;
    const current = await this.countSeats(client, restaurantId);
    if (limit === -1) return { allowed: true, current, limit: -1 };
    const allowed = current < limit;
    return {
      allowed,
      current,
      limit,
      message: allowed
        ? undefined
        : `This business has used its ${limit} team seats on the ${entitlement.plan.displayName} plan. The owner can upgrade to add more.`,
    };
  }

  /** Read-only: orders counted this business-local month against the limit. */
  async checkOrderLimit(restaurantId: string): Promise<LimitCheckResult> {
    const entitlement = await resolveEntitlement(this.prisma, restaurantId);
    const limit = entitlement.limits.ordersPerMonth;
    const used = await this.ordersThisMonth(restaurantId);
    if (limit === -1) return { allowed: true, current: used, limit: -1 };
    return { allowed: used < limit, current: used, limit };
  }

  async ordersThisMonth(restaurantId: string, now = new Date()) {
    const { start, end } = await this.monthRangeOf(restaurantId, now);
    const row = await this.prisma.usageRecord.findUnique({
      where: { restaurantId_periodStart: { restaurantId, periodStart: start } },
      select: { ordersCount: true },
    });
    // Before this month's first order the counter carries an overlapping
    // row (the pre-v2 IST key, or the zone before a timezone change).
    return (
      row?.ordersCount ??
      (await carriedOrderCount(this.prisma, restaurantId, start, end))
    );
  }

  /** The business-local month the bill count runs in (plans v2). */
  private async monthRangeOf(restaurantId: string, now: Date) {
    const biz = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { timezone: true },
    });
    return businessMonthRange(now, biz?.timezone);
  }

  /** `GET /business/:id/billing/usage` (§12.1). */
  async getBusinessUsage(
    restaurantId: string,
    now = new Date(),
  ): Promise<{
    periodStart: Date;
    periodEnd: Date;
    usage: BusinessUsage[];
  }> {
    const { start, end } = await this.monthRangeOf(restaurantId, now);
    const [entitlement, seats, orders, devices] = await Promise.all([
      resolveEntitlement(this.prisma, restaurantId, now),
      this.countSeats(this.prisma, restaurantId),
      this.ordersThisMonth(restaurantId, now),
      this.countDevices(this.prisma, restaurantId),
    ]);
    return {
      periodStart: start,
      periodEnd: end,
      usage: [
        {
          metric: 'teamMembers',
          used: seats,
          limit: limitForApi(entitlement.limits.teamMembers),
        },
        {
          metric: 'ordersPerMonth',
          used: orders,
          limit: limitForApi(entitlement.limits.ordersPerMonth),
        },
        {
          metric: 'devices',
          used: devices,
          limit: limitForApi(entitlement.limits.devices),
        },
      ],
    };
  }
}
