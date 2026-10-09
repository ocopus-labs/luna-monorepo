import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { settingsVersionOf } from '@ocopus/domain';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma, type LoyaltyAccount } from '@prisma/client';
import { CronLock } from 'src/lib/locks';
import { addDaysInTz } from 'src/lib/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { LoyaltySettings } from './interfaces';
import { DEFAULT_LOYALTY_SETTINGS } from './interfaces';
import type { TierDto } from './dto';
import type { CreatePromotionDto } from './dto';
import { randomBytes } from 'crypto';

@Injectable()
export class LoyaltyService {
  private readonly logger = new Logger(LoyaltyService.name);

  constructor(private readonly prisma: PrismaService) {}

  async getSettings(
    businessId: string,
  ): Promise<LoyaltySettings & { version: number }> {
    return (await this.getProgram(businessId)).settings;
  }

  /** Loyalty settings plus the business timezone (for expiry dates). */
  private async getProgram(
    businessId: string,
  ): Promise<{
    settings: LoyaltySettings & { version: number };
    timezone: string;
  }> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true, timezone: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    return {
      settings: {
        ...DEFAULT_LOYALTY_SETTINGS,
        ...(settings?.loyalty as Partial<LoyaltySettings>),
        version: settingsVersionOf(settings, 'loyalty'),
      },
      timezone: restaurant.timezone || 'UTC',
    };
  }

  async updateSettings(
    businessId: string,
    input: Partial<LoyaltySettings> & { expectedVersion?: number },
    userId: string,
  ): Promise<LoyaltySettings & { version: number }> {
    const { expectedVersion, ...updates } = input;
    // Read-modify-write under the business row lock, so a parallel save of
    // another settings section can't be lost (see business-settings.util).
    return this.prisma.$transaction(async (tx) => {
      const existingSettings = await readSettingsForUpdate(tx, businessId);
      assertSettingsVersion(existingSettings, 'loyalty', expectedVersion);
      const currentLoyalty = {
        ...DEFAULT_LOYALTY_SETTINGS,
        ...(existingSettings?.loyalty as Partial<LoyaltySettings>),
      };

      const newLoyalty: LoyaltySettings = {
        ...currentLoyalty,
        ...updates,
        tiers: { ...currentLoyalty.tiers, ...updates.tiers },
        tierMultipliers: {
          ...currentLoyalty.tierMultipliers,
          ...updates.tierMultipliers,
        },
      };

      // `version` is response-only; never store it inside the section.
      delete (newLoyalty as Partial<{ version: number }>).version;
      const nextSettings = bumpSettingsVersions(
        { ...existingSettings, loyalty: newLoyalty },
        ['loyalty'],
      );
      await tx.restaurant.update({
        where: { id: businessId },
        data: { settings: nextSettings as object },
      });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'loyalty.settings_updated',
          resource: 'loyalty',
          details: { changes: updates } as object,
        },
      });
      return {
        ...newLoyalty,
        version: settingsVersionOf(nextSettings, 'loyalty'),
      };
    });
  }

  async getAccount(businessId: string, customerId: string) {
    // Verify customer belongs to this business
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, restaurantId: businessId },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    // Get or auto-create loyalty account (upsert avoids race condition
    // when concurrent requests try to create for the same customer)
    return this.prisma.loyaltyAccount.upsert({
      where: { customerId },
      update: {},
      create: {
        customerId,
        restaurantId: businessId,
      },
    });
  }

  async getAccountWithTransactions(
    businessId: string,
    customerId: string,
    opts?: { limit?: number; offset?: number },
  ) {
    const account = await this.getAccount(businessId, customerId);

    const [transactions, total] = await Promise.all([
      this.prisma.loyaltyTransaction.findMany({
        where: { loyaltyAccountId: account.id },
        orderBy: { createdAt: 'desc' },
        take: opts?.limit || 20,
        skip: opts?.offset || 0,
      }),
      this.prisma.loyaltyTransaction.count({
        where: { loyaltyAccountId: account.id },
      }),
    ]);

    return { account, transactions, total };
  }

  /**
   * Award points for a completed order — exactly once per order.
   *
   * Several paths call this for the same completion (the `order.completed`
   * job, the inline call in `OrderService.updateStatus`, MCP). The guard is the
   * unique `idempotencyKey = earn:<orderId>` on the ledger row: the row and the
   * balance increment commit in one transaction, so a racing second caller
   * hits P2002, its transaction (increment included) rolls back, and it
   * returns `null`. The `findUnique` up front is only a cheap fast path.
   */
  async awardPointsForOrder(
    businessId: string,
    customerId: string,
    orderId: string,
  ) {
    const program = await this.getProgram(businessId);
    const settings = program.settings;

    if (!settings.enabled) {
      return null;
    }

    const idempotencyKey = loyaltyKeys.earn(orderId);
    const existing = await this.prisma.loyaltyTransaction.findUnique({
      where: { idempotencyKey },
      select: { id: true },
    });
    if (existing) {
      this.logger.debug(`Loyalty points already awarded for order ${orderId}`);
      return null;
    }

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId },
      select: { pricing: true, customerId: true, status: true },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    // The order is the source of truth for who earns: never credit a caller-
    // supplied customer that the order doesn't belong to.
    if (order.customerId && order.customerId !== customerId) {
      this.logger.warn(
        `Refusing to award order ${orderId} to customer ${customerId}: order belongs to another customer`,
      );
      return null;
    }
    if (order.status === 'cancelled' || order.status === 'refunded') {
      return null;
    }

    const account = await this.getAccount(businessId, customerId);

    // Earn on what the customer actually paid for the goods: the subtotal net
    // of order discounts (coupons included), never the pre-discount figure.
    const pricing = (order.pricing ?? {}) as {
      subtotal?: number;
      discountAmount?: number;
    };
    const earnBase = Math.max(
      0,
      Number(pricing.subtotal ?? 0) - Number(pricing.discountAmount ?? 0),
    );
    const tierMultiplier =
      settings.tierMultipliers[
        account.tier as keyof typeof settings.tierMultipliers
      ] || 1;
    const rawPoints = computeEarnPoints(
      earnBase,
      settings.pointsPerUnit,
      tierMultiplier,
    );

    if (rawPoints <= 0) {
      return null;
    }

    const now = new Date();
    const expiresAt =
      settings.pointsExpiryDays && settings.pointsExpiryDays > 0
        ? addDaysInTz(now, settings.pointsExpiryDays, program.timezone)
        : null;

    let outcome: { result: LoyaltyAccount; previousTier: string };
    try {
      outcome = await this.prisma.$transaction(async (tx) => {
        const incremented = await tx.loyaltyAccount.update({
          where: { id: account.id },
          data: {
            points: { increment: rawPoints },
            lifetimePoints: { increment: rawPoints },
          },
        });

        const newTier = this.calculateTier(
          incremented.lifetimePoints,
          settings,
          incremented.tier,
        );
        const updated =
          newTier !== incremented.tier
            ? await tx.loyaltyAccount.update({
                where: { id: account.id },
                data: { tier: newTier },
              })
            : incremented;

        await tx.loyaltyTransaction.create({
          data: {
            loyaltyAccountId: account.id,
            type: 'earn',
            points: rawPoints,
            balance: updated.points,
            orderId,
            idempotencyKey,
            expiresAt,
            description: `Earned ${rawPoints} points for order`,
          },
        });

        return { result: updated, previousTier: incremented.tier };
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        this.logger.debug(
          `Concurrent award for order ${orderId} lost the race; skipped`,
        );
        return null;
      }
      throw err;
    }

    if (outcome.result.tier !== outcome.previousTier) {
      this.logger.log(
        `Customer ${customerId} upgraded from ${outcome.previousTier} to ${outcome.result.tier}`,
      );
    }

    // A pay-first order can be (partly) refunded BEFORE it completes. The
    // refund cron saw that refund while there was no earn to reverse and has
    // moved past it, so reconcile refunds right here, now that the earn
    // exists. Idempotent; on failure the nightly sweep is the backstop.
    try {
      const reversed = await this.reversePointsForRefunds(businessId, orderId);
      if (reversed) return reversed;
    } catch (err) {
      this.logger.error(
        `Post-award refund reconciliation failed for order ${orderId}: ${(err as Error).message}`,
      );
    }

    return outcome.result;
  }

  /**
   * Spend points. The balance check and the decrement are one conditional
   * `UPDATE … WHERE points >= n`, so two concurrent redemptions of the full
   * balance cannot both pass: the loser matches 0 rows and is refused.
   */
  async redeemPoints(businessId: string, customerId: string, points: number) {
    const settings = await this.getSettings(businessId);

    if (!settings.enabled) {
      throw new BadRequestException('Loyalty program is not enabled');
    }

    if (!Number.isInteger(points) || points <= 0) {
      throw new BadRequestException('Points must be a positive whole number');
    }

    if (points < settings.minimumRedemption) {
      throw new BadRequestException(
        `Minimum redemption is ${settings.minimumRedemption} points`,
      );
    }

    const account = await this.getAccount(businessId, customerId);
    const discountAmount =
      Math.round(points * settings.redemptionRate * 100) / 100;

    const newBalance = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.loyaltyAccount.updateMany({
        where: {
          id: account.id,
          restaurantId: businessId,
          points: { gte: points },
        },
        data: { points: { decrement: points } },
      });

      if (claimed.count === 0) {
        const current = await tx.loyaltyAccount.findUnique({
          where: { id: account.id },
          select: { points: true },
        });
        throw new BadRequestException(
          `Insufficient points. Available: ${current?.points ?? 0}`,
        );
      }

      const after = await tx.loyaltyAccount.findUniqueOrThrow({
        where: { id: account.id },
        select: { points: true },
      });

      await tx.loyaltyTransaction.create({
        data: {
          loyaltyAccountId: account.id,
          type: 'redeem',
          points: -points,
          balance: after.points,
          description: `Redeemed ${points} points for ${discountAmount} discount`,
        },
      });

      return after.points;
    });

    return { discountAmount, newBalance };
  }

  async adjustPoints(
    businessId: string,
    customerId: string,
    points: number,
    reason: string,
    userId: string,
  ) {
    if (!Number.isInteger(points) || points === 0) {
      throw new BadRequestException('Adjustment must be a non-zero integer');
    }

    const account = await this.getAccount(businessId, customerId);
    const settings = await this.getSettings(businessId);

    const result = await this.prisma.$transaction(async (tx) => {
      // Relative, conditional writes: a concurrent earn/redeem can't be lost,
      // and a negative adjustment can't take the balance below zero.
      const applied = await tx.loyaltyAccount.updateMany({
        where:
          points < 0
            ? { id: account.id, points: { gte: -points } }
            : { id: account.id },
        data:
          points < 0
            ? { points: { decrement: -points } }
            : {
                points: { increment: points },
                lifetimePoints: { increment: points },
              },
      });

      if (applied.count === 0) {
        throw new BadRequestException(
          'Adjustment would result in negative balance',
        );
      }

      let updatedAccount = await tx.loyaltyAccount.findUniqueOrThrow({
        where: { id: account.id },
      });
      const newTier = this.calculateTier(
        updatedAccount.lifetimePoints,
        settings,
        updatedAccount.tier,
      );
      if (newTier !== updatedAccount.tier) {
        updatedAccount = await tx.loyaltyAccount.update({
          where: { id: account.id },
          data: { tier: newTier },
        });
      }

      await tx.loyaltyTransaction.create({
        data: {
          loyaltyAccountId: account.id,
          type: 'adjust',
          points,
          balance: updatedAccount.points,
          description: reason,
          createdBy: userId,
        },
      });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'loyalty.points_adjusted',
          resource: 'loyalty',
          resourceId: account.id,
          details: { customerId, points, reason } as object,
        },
      });

      return updatedAccount;
    });

    return result;
  }

  // ==================== REVERSALS (cancel / refund) ====================

  /**
   * Claw back points earned on an order that was later cancelled or refunded.
   *
   * `fraction` is the share of the earn to have reversed *in total* (1 for a
   * cancel/full refund, refunded/total for a partial refund); only the delta
   * over what is already reversed is written. `stateKey` names the order
   * state being reconciled (`full`, `refund:<cents>`), so replaying the same
   * event is a no-op via the unique idempotency key, and the account row lock
   * serializes reversals of different states.
   *
   * The balance never goes below zero: if the customer already spent the
   * points, only what is left is taken and the shortfall is noted.
   */
  async reversePointsForOrder(
    businessId: string,
    orderId: string,
    reason: 'cancelled' | 'refunded',
    fraction = 1,
    stateKey = 'full',
  ) {
    const earn = await this.prisma.loyaltyTransaction.findFirst({
      where: {
        orderId,
        type: 'earn',
        account: { restaurantId: businessId },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (!earn || earn.points <= 0) return null;

    const idempotencyKey = loyaltyKeys.reverse(orderId, stateKey);
    const share = Math.min(1, Math.max(0, fraction));
    const target = Math.min(earn.points, Math.round(earn.points * share));

    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockLoyaltyAccount(tx, earn.loyaltyAccountId);

        const done = await tx.loyaltyTransaction.findUnique({
          where: { idempotencyKey },
          select: { id: true },
        });
        if (done) return null;

        // "Already reversed" is what earlier reversals CLAIMED, not what they
        // managed to take: a shortfall (points already spent) must not be
        // claimed again by the next partial refund, or lifetime points would
        // be docked twice.
        const prior = await tx.loyaltyTransaction.findMany({
          where: {
            loyaltyAccountId: earn.loyaltyAccountId,
            orderId,
            type: 'reverse',
          },
          select: { points: true, claimedPoints: true },
        });
        const claimedSoFar = prior.reduce(
          (sum, r) => sum + (r.claimedPoints ?? -r.points),
          0,
        );
        const takenSoFar = prior.reduce((sum, r) => sum - r.points, 0);
        const owed = target - claimedSoFar;
        if (owed <= 0) return null;

        // Only this earn's own unexpired, untaken remainder can be taken back.
        // Points of it that already expired are gone; taking them again would
        // eat into newer credits the customer legitimately holds.
        const expiredRow = await tx.loyaltyTransaction.findUnique({
          where: { idempotencyKey: loyaltyKeys.expire(earn.id) },
          select: { points: true },
        });
        const expiredFromEarn = expiredRow ? -expiredRow.points : 0;
        const remainingOfEarn = Math.max(
          0,
          earn.points - expiredFromEarn - takenSoFar,
        );

        const acct = await tx.loyaltyAccount.findUniqueOrThrow({
          where: { id: earn.loyaltyAccountId },
        });
        const taken = Math.max(0, Math.min(owed, acct.points, remainingOfEarn));

        const updated = await tx.loyaltyAccount.update({
          where: { id: acct.id },
          data: {
            points: { decrement: taken },
            lifetimePoints: {
              decrement: Math.min(owed, acct.lifetimePoints),
            },
          },
        });

        const shortfall = owed - taken;
        await tx.loyaltyTransaction.create({
          data: {
            loyaltyAccountId: acct.id,
            type: 'reverse',
            points: taken === 0 ? 0 : -taken,
            claimedPoints: owed,
            balance: updated.points,
            orderId,
            idempotencyKey,
            description:
              `Reversed ${taken} points: order ${reason}` +
              (shortfall > 0
                ? ` (${shortfall} not taken: already spent or expired)`
                : ''),
          },
        });

        return updated;
      });
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  /**
   * Reverse points in proportion to how much of the order has been refunded.
   * Idempotent per cumulative refunded amount.
   */
  async reversePointsForRefunds(businessId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId },
      select: { pricing: true },
    });
    if (!order) return null;

    const total = Number((order.pricing as { total?: number })?.total ?? 0);
    // Only money actually returned counts: a gateway refund is `pending`
    // until the gateway confirms it and may end `failed`.
    const agg = await this.prisma.refund.aggregate({
      where: {
        restaurantId: businessId,
        status: 'completed',
        payment: { orderId },
      },
      _sum: { amount: true },
    });
    const refunded = Number(agg._sum.amount ?? 0);
    if (refunded <= 0 || total <= 0) return null;

    // Decision (review item 7): the reversed share is refunded / pricing.total
    // — the tax-inclusive amount the customer paid — capped at 1. Points were
    // earned on the net subtotal, so a refund of tax/service charge reverses
    // slightly more than strictly proportional; that is accepted as simpler
    // and never over-reverses past the full earn.
    const cents = Math.round(refunded * 100);
    return this.reversePointsForOrder(
      businessId,
      orderId,
      'refunded',
      refunded / total,
      `refund:${cents}`,
    );
  }

  /**
   * Top members by lifetime points: name, tier and points only (BE-CUS-11).
   * The phone column is AES-GCM ciphertext and the leaderboard is no place for
   * a contact detail anyway, so it is never selected (REST and MCP alike).
   */
  async getLeaderboard(businessId: string, limit: number = 10) {
    const accounts = await this.prisma.loyaltyAccount.findMany({
      where: { restaurantId: businessId },
      orderBy: { lifetimePoints: 'desc' },
      take: limit,
      include: {
        customer: {
          select: { id: true, name: true },
        },
      },
    });

    return accounts.map((a) => ({
      customerId: a.customer.id,
      customerName: a.customer.name,
      points: a.points,
      lifetimePoints: a.lifetimePoints,
      tier: a.tier,
    }));
  }

  // ==================== TIER MANAGEMENT ====================

  async configureTiers(businessId: string, tiers: TierDto[]) {
    const existingTiers = await this.prisma.loyaltyTier.findMany({
      where: { restaurantId: businessId },
    });

    const existingIds = new Set(existingTiers.map((t) => t.id));
    const incomingIds = new Set(tiers.filter((t) => t.id).map((t) => t.id));

    // Delete tiers that are no longer in the list
    const toDelete = [...existingIds].filter((id) => !incomingIds.has(id));

    await this.prisma.$transaction(async (tx) => {
      // Remove tier references from accounts before deleting tiers
      if (toDelete.length > 0) {
        await tx.loyaltyAccount.updateMany({
          where: { tierId: { in: toDelete } },
          data: { tierId: null },
        });

        await tx.loyaltyTier.deleteMany({
          where: { id: { in: toDelete }, restaurantId: businessId },
        });
      }

      for (let i = 0; i < tiers.length; i++) {
        const tier = tiers[i];
        const data = {
          name: tier.name,
          minPoints: tier.minPoints,
          multiplier: tier.multiplier,
          perks: tier.perks ?? null,
          color: tier.color ?? null,
          sortOrder: tier.sortOrder ?? i,
        };

        if (tier.id && existingIds.has(tier.id)) {
          await tx.loyaltyTier.update({
            where: { id: tier.id },
            data,
          });
        } else {
          await tx.loyaltyTier.create({
            data: {
              ...data,
              restaurantId: businessId,
            },
          });
        }
      }
    });

    return this.prisma.loyaltyTier.findMany({
      where: { restaurantId: businessId },
      orderBy: { sortOrder: 'asc' },
    });
  }

  async getTiers(businessId: string) {
    return this.prisma.loyaltyTier.findMany({
      where: { restaurantId: businessId },
      orderBy: { sortOrder: 'asc' },
    });
  }

  /**
   * Move an account to the highest configured tier its lifetime points qualify
   * for. Upgrade-only and state-based (the target is derived from
   * `lifetimePoints`, never incremented), so re-running it — the monthly cron
   * firing twice, or a retry — changes nothing the second time.
   */
  async evaluateTier(
    accountId: string,
    tiersForBusiness?: Array<{ id: string; name: string; minPoints: number }>,
  ) {
    const account = await this.prisma.loyaltyAccount.findUnique({
      where: { id: accountId },
    });

    if (!account) {
      throw new NotFoundException('Loyalty account not found');
    }

    const tiers = [
      ...(tiersForBusiness ??
        (await this.prisma.loyaltyTier.findMany({
          where: { restaurantId: account.restaurantId },
          orderBy: { minPoints: 'desc' },
        }))),
    ].sort((a, b) => b.minPoints - a.minPoints);

    if (tiers.length === 0) {
      return account;
    }

    // Find the highest tier the customer qualifies for
    const qualifiedTier = tiers.find(
      (t) => account.lifetimePoints >= t.minPoints,
    );

    // Only upgrade, never downgrade. That includes the case where nothing
    // qualifies any more (e.g. lifetime points reduced by a refund reversal):
    // a current tier is kept rather than dropped to none.
    const currentTier = account.tierId
      ? tiers.find((t) => t.id === account.tierId)
      : undefined;
    if (
      currentTier &&
      (!qualifiedTier || currentTier.minPoints >= qualifiedTier.minPoints)
    ) {
      return account;
    }
    if (!qualifiedTier || qualifiedTier.id === account.tierId) {
      return account;
    }

    // Conditional on the tier we read, so a concurrent evaluation (or a
    // settings change) can't be overwritten with a stale decision.
    const moved = await this.prisma.loyaltyAccount.updateMany({
      where: { id: accountId, tierId: account.tierId },
      data: {
        tierId: qualifiedTier.id,
        tier: qualifiedTier.name.toLowerCase(),
      },
    });
    if (moved.count === 0) return account;

    return {
      ...account,
      tierId: qualifiedTier.id,
      tier: qualifiedTier.name.toLowerCase(),
    };
  }

  async getAccountTierProgress(businessId: string, customerId: string) {
    const account = await this.getAccount(businessId, customerId);

    const tiers = await this.prisma.loyaltyTier.findMany({
      where: { restaurantId: businessId },
      orderBy: { sortOrder: 'asc' },
    });

    const currentTier = tiers.find((t) => t.id === account.tierId) ?? null;
    const nextTier =
      tiers.find((t) => t.minPoints > account.lifetimePoints) ?? null;

    return {
      account,
      currentTier,
      nextTier,
      pointsToNextTier: nextTier
        ? nextTier.minPoints - account.lifetimePoints
        : 0,
    };
  }

  // ==================== REFERRAL MANAGEMENT ====================

  async generateReferralCode(businessId: string, customerId: string) {
    // Verify customer belongs to this business
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, restaurantId: businessId },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    // Check if customer already has a pending referral code
    const existing = await this.prisma.loyaltyReferral.findFirst({
      where: {
        restaurantId: businessId,
        referrerId: customerId,
        status: 'pending',
      },
    });

    if (existing) {
      return existing;
    }

    const code = randomBytes(4).toString('hex').toUpperCase();

    return this.prisma.loyaltyReferral.create({
      data: {
        restaurantId: businessId,
        referrerId: customerId,
        referralCode: code,
      },
    });
  }

  /**
   * Complete a referral and credit both sides — once.
   *
   * The `pending → completed` flip is a conditional `updateMany`, so of two
   * concurrent completions only one matches the row and awards; the other is
   * refused. A customer can be referred at most once per business (unique
   * `(restaurantId, referredCustomerId)`), so cycling codes doesn't farm
   * welcome bonuses either.
   */
  async processReferral(
    businessId: string,
    referralCode: string,
    newCustomerId: string,
  ) {
    const referral = await this.prisma.loyaltyReferral.findFirst({
      where: {
        referralCode,
        restaurantId: businessId,
        status: 'pending',
      },
    });

    if (!referral) {
      throw new NotFoundException('Referral code not found or already used');
    }

    if (referral.referrerId === newCustomerId) {
      throw new BadRequestException('Cannot refer yourself');
    }

    // Verify the new customer belongs to this business
    const newCustomer = await this.prisma.customer.findFirst({
      where: { id: newCustomerId, restaurantId: businessId },
    });

    if (!newCustomer) {
      throw new NotFoundException('New customer not found');
    }

    const alreadyReferred = await this.prisma.loyaltyReferral.findFirst({
      where: { restaurantId: businessId, referredCustomerId: newCustomerId },
      select: { id: true },
    });
    if (alreadyReferred) {
      throw new BadRequestException('This customer has already been referred');
    }

    const settings = await this.getSettings(businessId);
    // Award referral bonus: default 100 points or based on settings
    const referralBonus = Math.round(settings.pointsPerUnit * 100);
    const newCustomerBonus = Math.round(referralBonus / 2);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const claimed = await tx.loyaltyReferral.updateMany({
          where: {
            id: referral.id,
            restaurantId: businessId,
            status: 'pending',
          },
          data: {
            referredCustomerId: newCustomerId,
            rewardPoints: referralBonus,
            status: 'completed',
            completedAt: new Date(),
          },
        });
        if (claimed.count === 0) {
          throw new BadRequestException('Referral code already used');
        }

        // Award points to referrer
        const referrerAccount = await tx.loyaltyAccount.upsert({
          where: { customerId: referral.referrerId },
          update: {
            points: { increment: referralBonus },
            lifetimePoints: { increment: referralBonus },
          },
          create: {
            customerId: referral.referrerId,
            restaurantId: businessId,
            points: referralBonus,
            lifetimePoints: referralBonus,
          },
        });

        await tx.loyaltyTransaction.create({
          data: {
            loyaltyAccountId: referrerAccount.id,
            type: 'earn',
            points: referralBonus,
            balance: referrerAccount.points,
            idempotencyKey: loyaltyKeys.referral(referral.id, 'referrer'),
            description: `Referral bonus for inviting a new customer`,
          },
        });

        // Award points to new customer too (half the bonus)
        const newCustomerAccount = await tx.loyaltyAccount.upsert({
          where: { customerId: newCustomerId },
          update: {
            points: { increment: newCustomerBonus },
            lifetimePoints: { increment: newCustomerBonus },
          },
          create: {
            customerId: newCustomerId,
            restaurantId: businessId,
            points: newCustomerBonus,
            lifetimePoints: newCustomerBonus,
          },
        });

        await tx.loyaltyTransaction.create({
          data: {
            loyaltyAccountId: newCustomerAccount.id,
            type: 'earn',
            points: newCustomerBonus,
            balance: newCustomerAccount.points,
            idempotencyKey: loyaltyKeys.referral(referral.id, 'referred'),
            description: `Welcome bonus from referral`,
          },
        });

        return tx.loyaltyReferral.findUniqueOrThrow({
          where: { id: referral.id },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new BadRequestException(
          'This referral or customer has already been processed',
        );
      }
      throw err;
    }
  }

  // ==================== PROMOTION MANAGEMENT ====================

  async createPromotion(businessId: string, dto: CreatePromotionDto) {
    if (new Date(dto.endDate) <= new Date(dto.startDate)) {
      throw new BadRequestException('End date must be after start date');
    }

    return this.prisma.loyaltyPromotion.create({
      data: {
        restaurantId: businessId,
        name: dto.name,
        type: dto.type,
        conditions: (dto.conditions as object) ?? null,
        bonusPoints: dto.bonusPoints ?? null,
        multiplier: dto.multiplier ?? null,
        startDate: new Date(dto.startDate),
        endDate: new Date(dto.endDate),
        active: dto.active ?? true,
      },
    });
  }

  async getPromotions(businessId: string) {
    const now = new Date();

    return this.prisma.loyaltyPromotion.findMany({
      where: {
        restaurantId: businessId,
        active: true,
        startDate: { lte: now },
        endDate: { gte: now },
      },
      orderBy: { startDate: 'desc' },
    });
  }

  async getAllPromotions(businessId: string) {
    return this.prisma.loyaltyPromotion.findMany({
      where: { restaurantId: businessId },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ==================== CRON JOBS ====================

  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  @CronLock('loyalty:expire-points', { ttlMs: 15 * 60 * 1000 })
  async expirePoints() {
    this.logger.log('Running daily points expiration check...');
    const expired = await this.runPointsExpiry(new Date());
    this.logger.log(`Expired ${expired} point transactions.`);
  }

  /**
   * Expire every due credit, account by account. Exposed (without the cron
   * lock) so the DB-level idempotency can be exercised directly: the lock
   * keeps one instance running, the per-account row lock + `expired:false`
   * predicate keep a second concurrent run from deducting anything.
   *
   * A no-op when no earn row carries an `expiresAt` (expiry disabled).
   */
  async runPointsExpiry(now: Date, batchSize = 200): Promise<number> {
    let expired = 0;
    // Accounts not to revisit this run: failures, and programs that are off.
    const skip: string[] = [];
    const enabledByBusiness = new Map<string, boolean>();
    const programEnabled = async (restaurantId: string) => {
      let enabled = enabledByBusiness.get(restaurantId);
      if (enabled === undefined) {
        enabled = await this.getSettings(restaurantId)
          .then((st) => st.enabled)
          .catch(() => false);
        enabledByBusiness.set(restaurantId, enabled);
      }
      return enabled;
    };

    for (;;) {
      const due = await this.prisma.loyaltyTransaction.findMany({
        where: {
          expired: false,
          expiresAt: { lte: now },
          points: { gt: 0 },
          ...(skip.length > 0 && {
            loyaltyAccountId: { notIn: skip },
          }),
        },
        select: {
          loyaltyAccountId: true,
          account: { select: { restaurantId: true } },
        },
        distinct: ['loyaltyAccountId'],
        take: batchSize,
      });
      if (due.length === 0) break;

      for (const { loyaltyAccountId, account } of due) {
        // A disabled program freezes balances: nothing expires until it is
        // turned back on (the rows stay due and are picked up then).
        if (!(await programEnabled(account.restaurantId))) {
          skip.push(loyaltyAccountId);
          continue;
        }
        try {
          expired += await this.expireAccountPoints(loyaltyAccountId, now);
        } catch (err) {
          skip.push(loyaltyAccountId);
          this.logger.error(
            `Failed to expire points for account ${loyaltyAccountId}: ${(err as Error).message}`,
          );
        }
      }
    }

    return expired;
  }

  /**
   * FIFO expiry for one account, under a row lock on the account.
   *
   * Spending consumes the oldest credits first, so the current balance is made
   * of the *newest* credits. The part of the balance still attributable to a
   * due credit R is therefore `balance − (live credits newer than R)`, capped
   * at R's own (net-of-reversal) points. Only that unspent remainder expires,
   * so the balance can never go negative and points already redeemed are
   * never "expired" a second time. Each credit is marked `expired` with a
   * `WHERE expired = false` predicate and its expire row carries the unique
   * key `expire:<creditId>`, so a re-run (or a racing instance) is a no-op.
   */
  async expireAccountPoints(accountId: string, now: Date): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await lockLoyaltyAccount(tx, accountId);

      const account = await tx.loyaltyAccount.findUnique({
        where: { id: accountId },
      });
      if (!account) return 0;

      const credits = await tx.loyaltyTransaction.findMany({
        where: {
          loyaltyAccountId: accountId,
          points: { gt: 0 },
          expired: false,
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const reversals = await tx.loyaltyTransaction.findMany({
        where: {
          loyaltyAccountId: accountId,
          type: 'reverse',
          orderId: { not: null },
        },
        select: { orderId: true, points: true },
      });
      const reversedByOrder = new Map<string, number>();
      for (const r of reversals) {
        if (!r.orderId) continue;
        const key = r.orderId;
        reversedByOrder.set(key, (reversedByOrder.get(key) ?? 0) - r.points);
      }
      const live = credits.map((c) =>
        Math.max(
          0,
          c.points -
            (c.type === 'earn' && c.orderId
              ? (reversedByOrder.get(c.orderId) ?? 0)
              : 0),
        ),
      );

      let balance = account.points;
      let deducted = 0;
      let expiredRows = 0;

      for (let i = 0; i < credits.length; i++) {
        const credit = credits[i];
        if (!credit.expiresAt || credit.expiresAt > now) continue;

        const newer = live.slice(i + 1).reduce((sum, p) => sum + p, 0);
        const amount = Math.max(0, Math.min(live[i], balance - newer));

        const marked = await tx.loyaltyTransaction.updateMany({
          where: { id: credit.id, expired: false },
          data: { expired: true },
        });
        if (marked.count === 0) continue;
        expiredRows++;

        if (amount > 0) {
          balance -= amount;
          deducted += amount;
          await tx.loyaltyTransaction.create({
            data: {
              loyaltyAccountId: accountId,
              type: 'expire',
              points: -amount,
              balance,
              idempotencyKey: loyaltyKeys.expire(credit.id),
              description: `${amount} points expired`,
            },
          });
        }
      }

      if (deducted > 0) {
        const applied = await tx.loyaltyAccount.updateMany({
          where: { id: accountId, points: { gte: deducted } },
          data: { points: { decrement: deducted } },
        });
        // Unreachable under the row lock; refuse rather than go negative.
        if (applied.count === 0) {
          throw new Error(`Expiry would make account ${accountId} negative`);
        }
      }

      return expiredRows;
    });
  }

  /**
   * Reconcile refunds into point reversals. `PaymentService.processRefund`
   * emits no event, so refunds are picked up from the `refunds` table: every
   * order refunded within the lookback window is re-reconciled, which is a
   * no-op once its reversal for the current refunded total exists.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  @CronLock('loyalty:refund-reversals', { ttlMs: 10 * 60 * 1000 })
  async reconcileRefundReversals() {
    const reversed = await this.runRefundReversals(new Date());
    if (reversed > 0) {
      this.logger.log(`Reversed points on ${reversed} refunded orders.`);
    }
  }

  /**
   * Nightly backstop: re-reconcile the whole lookback window regardless of
   * the incremental cursor (catches anything the 10-minute pass missed, e.g.
   * an order that failed repeatedly or was refunded on another instance's
   * watch before a restart). Idempotent. 03:35: between the 03:30/03:45
   * retention jobs, and off the 10-minute incremental tick (:x0) so the two
   * passes don't reconcile the same orders at the same moment.
   */
  @Cron('35 3 * * *')
  @CronLock('loyalty:refund-reversals-sweep', { ttlMs: 60 * 60 * 1000 })
  async sweepRefundReversals() {
    const reversed = await this.runRefundReversals(new Date(), 30, 500, {
      fullWindow: true,
    });
    this.logger.log(
      `Nightly refund sweep reversed points on ${reversed} orders.`,
    );
  }

  /**
   * Refunds already reconciled up to this instant (per instance). The first
   * run after a start-up sweeps the lookback window once, in pages; later
   * runs read only refunds written since the previous run (`updatedAt`
   * moves on every write, so a pending -> completed flip is picked up). The
   * overlap re-reads a few minutes for writes that committed late; replays
   * are no-ops thanks to the reversal idempotency keys.
   */
  private refundCursor: Date | null = null;

  async runRefundReversals(
    now: Date,
    lookbackDays = 30,
    pageSize = 500,
    opts: { fullWindow?: boolean } = {},
  ): Promise<number> {
    const OVERLAP_MS = 5 * 60 * 1000;
    const windowStart = new Date(
      now.getTime() - lookbackDays * 24 * 60 * 60 * 1000,
    );
    // Never read further back than the lookback window: an order that keeps
    // failing holds the cursor still, and without this cap the window would
    // grow without limit. Past the window, the failure is only logged.
    const since =
      this.refundCursor && !opts.fullWindow
        ? new Date(
            Math.max(
              this.refundCursor.getTime() - OVERLAP_MS,
              windowStart.getTime(),
            ),
          )
        : windowStart;

    let reversed = 0;
    let failures = 0;
    let after: { updatedAt: Date; id: string } | null = null;

    for (;;) {
      const page: Array<{
        id: string;
        updatedAt: Date;
        restaurantId: string;
        payment: { orderId: string };
      }> = await this.prisma.refund.findMany({
        where: {
          status: 'completed',
          updatedAt: { gte: since, lte: now },
          ...(after && {
            OR: [
              { updatedAt: { gt: after.updatedAt } },
              { updatedAt: after.updatedAt, id: { gt: after.id } },
            ],
          }),
        },
        orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
        take: pageSize,
        select: {
          id: true,
          updatedAt: true,
          restaurantId: true,
          payment: { select: { orderId: true } },
        },
      });
      if (page.length === 0) break;
      const last = page[page.length - 1];
      after = { updatedAt: last.updatedAt, id: last.id };

      const res = await this.reverseRefundPage(page);
      reversed += res.reversed;
      failures += res.failed;
      if (page.length < pageSize) break;
    }

    // A failed order keeps the cursor where it was, so the next run retries.
    // The full-window sweep never moves the incremental cursor.
    if (failures === 0 && !opts.fullWindow) this.refundCursor = now;
    return reversed;
  }

  private async reverseRefundPage(
    page: Array<{ restaurantId: string; payment: { orderId: string } }>,
  ): Promise<{ reversed: number; failed: number }> {
    const orders = new Map<string, string>(); // orderId -> restaurantId
    for (const r of page) orders.set(r.payment.orderId, r.restaurantId);

    // Only orders that actually earned points need a reversal.
    const earned = await this.prisma.loyaltyTransaction.findMany({
      where: { type: 'earn', orderId: { in: [...orders.keys()] } },
      select: { orderId: true },
      distinct: ['orderId'],
    });

    let reversed = 0;
    let failed = 0;
    for (const { orderId } of earned) {
      const restaurantId = orderId ? orders.get(orderId) : undefined;
      if (!orderId || !restaurantId) continue;
      try {
        const res = await this.reversePointsForRefunds(restaurantId, orderId);
        if (res) reversed++;
      } catch (err) {
        failed++;
        this.logger.error(
          `Failed to reverse points for refunded order ${orderId}: ${(err as Error).message}`,
        );
      }
    }
    return { reversed, failed };
  }

  @Cron('0 0 1 * *') // First day of every month at midnight
  @CronLock('loyalty:evaluate-tiers', { ttlMs: 15 * 60 * 1000 })
  async evaluateAllTiers() {
    this.logger.log('Running monthly tier evaluation...');

    // Get all businesses that have tiers configured
    const businesses = await this.prisma.loyaltyTier.findMany({
      select: { restaurantId: true },
      distinct: ['restaurantId'],
    });

    let evaluated = 0;
    let moved = 0;

    for (const { restaurantId } of businesses) {
      const tiers = await this.prisma.loyaltyTier.findMany({
        where: { restaurantId },
        orderBy: { minPoints: 'desc' },
      });
      const accounts = await this.prisma.loyaltyAccount.findMany({
        where: { restaurantId },
        select: { id: true, tierId: true },
      });

      for (const account of accounts) {
        try {
          const after = await this.evaluateTier(account.id, tiers);
          evaluated++;
          if (after.tierId !== account.tierId) moved++;
        } catch (err) {
          this.logger.error(
            `Failed to evaluate tier for account ${account.id}: ${(err as Error).message}`,
          );
        }
      }
    }

    this.logger.log(
      `Evaluated tiers for ${evaluated} accounts (${moved} upgraded).`,
    );
  }

  // ==================== PRIVATE HELPERS ====================

  private calculateTier(
    lifetimePoints: number,
    settings: LoyaltySettings,
    currentTier: string,
  ): string {
    const tiers = ['bronze', 'silver', 'gold', 'platinum'] as const;
    const currentIndex = tiers.indexOf(currentTier as (typeof tiers)[number]);

    let newTier = 'bronze';
    if (lifetimePoints >= settings.tiers.platinum) {
      newTier = 'platinum';
    } else if (lifetimePoints >= settings.tiers.gold) {
      newTier = 'gold';
    } else if (lifetimePoints >= settings.tiers.silver) {
      newTier = 'silver';
    }

    // Never downgrade tier
    const newIndex = tiers.indexOf(newTier as (typeof tiers)[number]);
    return newIndex > currentIndex ? newTier : currentTier;
  }
}

/** Idempotency keys for once-only ledger side-effects (unique column). */
export const loyaltyKeys = {
  earn: (orderId: string) => `earn:${orderId}`,
  reverse: (orderId: string, state: string) => `reverse:${orderId}:${state}`,
  expire: (creditTxId: string) => `expire:${creditTxId}`,
  referral: (referralId: string, side: 'referrer' | 'referred') =>
    `referral:${referralId}:${side}`,
};

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}

/** Row-lock a loyalty account for the rest of the transaction. */
async function lockLoyaltyAccount(
  tx: Prisma.TransactionClient,
  accountId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "loyalty_accounts" WHERE "id" = ${accountId} FOR UPDATE`;
}

/**
 * Points for an amount, without binary-float under-award: `19.99 * 100` is
 * `1998.9999…` in floating point, which a bare `Math.floor` turns into 1998.
 * The amount is first snapped to integer minor units (cents), the product is
 * taken from there, and the final floor carries a small epsilon so a value
 * that is mathematically whole is not knocked down by float noise.
 */
export function computeEarnPoints(
  amount: number,
  pointsPerUnit: number,
  tierMultiplier: number,
): number {
  const minor = Math.round(amount * 100);
  if (minor <= 0) return 0;
  const exact = (minor * pointsPerUnit * tierMultiplier) / 100;
  return Math.max(0, Math.floor(exact + 1e-7));
}
