import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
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

  async getSettings(businessId: string): Promise<LoyaltySettings> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    return {
      ...DEFAULT_LOYALTY_SETTINGS,
      ...(settings?.loyalty as Partial<LoyaltySettings>),
    };
  }

  async updateSettings(
    businessId: string,
    updates: Partial<LoyaltySettings>,
    userId: string,
  ): Promise<LoyaltySettings> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const existingSettings = restaurant.settings as Record<string, unknown>;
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

    await this.prisma.$transaction(async (tx) => {
      await tx.restaurant.update({
        where: { id: businessId },
        data: {
          settings: {
            ...existingSettings,
            loyalty: newLoyalty,
          } as object,
        },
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
    });

    return newLoyalty;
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

  async awardPointsForOrder(
    businessId: string,
    customerId: string,
    orderId: string,
  ) {
    const settings = await this.getSettings(businessId);

    if (!settings.enabled) {
      return null;
    }

    // Idempotency check — skip if already awarded for this order
    const existing = await this.prisma.loyaltyTransaction.findFirst({
      where: { orderId, type: 'earn' },
    });

    if (existing) {
      this.logger.debug(`Loyalty points already awarded for order ${orderId}`);
      return null;
    }

    // Get order pricing
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId },
      select: { pricing: true },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const pricing = order.pricing as { subtotal: number };
    const account = await this.getAccount(businessId, customerId);

    // Calculate points: subtotal × pointsPerUnit × tierMultiplier
    const tierMultiplier =
      settings.tierMultipliers[
        account.tier as keyof typeof settings.tierMultipliers
      ] || 1;
    const rawPoints = Math.floor(
      pricing.subtotal * settings.pointsPerUnit * tierMultiplier,
    );

    if (rawPoints <= 0) {
      return null;
    }

    const newBalance = account.points + rawPoints;
    const newLifetime = account.lifetimePoints + rawPoints;

    // Determine new tier
    const newTier = this.calculateTier(newLifetime, settings, account.tier);

    const result = await this.prisma.$transaction(async (tx) => {
      const updatedAccount = await tx.loyaltyAccount.update({
        where: { id: account.id },
        data: {
          points: newBalance,
          lifetimePoints: newLifetime,
          tier: newTier,
        },
      });

      await tx.loyaltyTransaction.create({
        data: {
          loyaltyAccountId: account.id,
          type: 'earn',
          points: rawPoints,
          balance: newBalance,
          orderId,
          description: `Earned ${rawPoints} points for order`,
        },
      });

      return updatedAccount;
    });

    if (newTier !== account.tier) {
      this.logger.log(
        `Customer ${customerId} upgraded from ${account.tier} to ${newTier}`,
      );
    }

    return result;
  }

  async redeemPoints(businessId: string, customerId: string, points: number) {
    const settings = await this.getSettings(businessId);

    if (!settings.enabled) {
      throw new BadRequestException('Loyalty program is not enabled');
    }

    if (points < settings.minimumRedemption) {
      throw new BadRequestException(
        `Minimum redemption is ${settings.minimumRedemption} points`,
      );
    }

    const account = await this.getAccount(businessId, customerId);

    if (account.points < points) {
      throw new BadRequestException(
        `Insufficient points. Available: ${account.points}`,
      );
    }

    const discountAmount = points * settings.redemptionRate;
    const newBalance = account.points - points;

    await this.prisma.$transaction(async (tx) => {
      await tx.loyaltyAccount.update({
        where: { id: account.id },
        data: { points: newBalance },
      });

      await tx.loyaltyTransaction.create({
        data: {
          loyaltyAccountId: account.id,
          type: 'redeem',
          points: -points,
          balance: newBalance,
          description: `Redeemed ${points} points for ${discountAmount} discount`,
        },
      });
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
    const account = await this.getAccount(businessId, customerId);

    const newBalance = account.points + points;

    if (newBalance < 0) {
      throw new BadRequestException(
        'Adjustment would result in negative balance',
      );
    }

    const newLifetime =
      points > 0 ? account.lifetimePoints + points : account.lifetimePoints;

    const settings = await this.getSettings(businessId);
    const newTier = this.calculateTier(newLifetime, settings, account.tier);

    const result = await this.prisma.$transaction(async (tx) => {
      const updatedAccount = await tx.loyaltyAccount.update({
        where: { id: account.id },
        data: {
          points: newBalance,
          lifetimePoints: newLifetime,
          tier: newTier,
        },
      });

      await tx.loyaltyTransaction.create({
        data: {
          loyaltyAccountId: account.id,
          type: 'adjust',
          points,
          balance: newBalance,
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

  async getLeaderboard(businessId: string, limit: number = 10) {
    const accounts = await this.prisma.loyaltyAccount.findMany({
      where: { restaurantId: businessId },
      orderBy: { lifetimePoints: 'desc' },
      take: limit,
      include: {
        customer: {
          select: { id: true, name: true, phone: true },
        },
      },
    });

    return accounts.map((a) => ({
      customerId: a.customer.id,
      customerName: a.customer.name,
      customerPhone: a.customer.phone,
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
    const incomingIds = new Set(tiers.filter((t) => t.id).map((t) => t.id!));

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

  async evaluateTier(accountId: string) {
    const account = await this.prisma.loyaltyAccount.findUnique({
      where: { id: accountId },
    });

    if (!account) {
      throw new NotFoundException('Loyalty account not found');
    }

    const tiers = await this.prisma.loyaltyTier.findMany({
      where: { restaurantId: account.restaurantId },
      orderBy: { minPoints: 'desc' },
    });

    if (tiers.length === 0) {
      return account;
    }

    // Find the highest tier the customer qualifies for
    const qualifiedTier = tiers.find(
      (t) => account.lifetimePoints >= t.minPoints,
    );

    const newTierId = qualifiedTier?.id ?? null;
    const newTierName = qualifiedTier?.name.toLowerCase() ?? 'bronze';

    // Only upgrade, never downgrade — check sort order
    if (account.tierId) {
      const currentTier = tiers.find((t) => t.id === account.tierId);
      if (
        currentTier &&
        qualifiedTier &&
        currentTier.minPoints > qualifiedTier.minPoints
      ) {
        // Current tier is higher, keep it
        return account;
      }
    }

    if (newTierId !== account.tierId) {
      return this.prisma.loyaltyAccount.update({
        where: { id: accountId },
        data: { tierId: newTierId, tier: newTierName },
      });
    }

    return account;
  }

  async getAccountTierProgress(businessId: string, customerId: string) {
    const account = await this.getAccount(businessId, customerId);

    const tiers = await this.prisma.loyaltyTier.findMany({
      where: { restaurantId: businessId },
      orderBy: { sortOrder: 'asc' },
    });

    const currentTier = tiers.find((t) => t.id === account.tierId) ?? null;
    const nextTier = tiers.find(
      (t) => t.minPoints > account.lifetimePoints,
    ) ?? null;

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

    const settings = await this.getSettings(businessId);
    // Award referral bonus: default 100 points or based on settings
    const referralBonus = Math.round(settings.pointsPerUnit * 100);

    const result = await this.prisma.$transaction(async (tx) => {
      // Complete the referral
      const updatedReferral = await tx.loyaltyReferral.update({
        where: { id: referral.id },
        data: {
          referredCustomerId: newCustomerId,
          rewardPoints: referralBonus,
          status: 'completed',
          completedAt: new Date(),
        },
      });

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
          description: `Referral bonus for inviting a new customer`,
        },
      });

      // Award points to new customer too (half the bonus)
      const newCustomerBonus = Math.round(referralBonus / 2);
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
          description: `Welcome bonus from referral`,
        },
      });

      return updatedReferral;
    });

    return result;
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
  async expirePoints() {
    this.logger.log('Running daily points expiration check...');

    const now = new Date();

    // Find all unexpired earn transactions that have passed their expiresAt
    const expiredTransactions = await this.prisma.loyaltyTransaction.findMany({
      where: {
        expired: false,
        expiresAt: { lte: now },
        type: 'earn',
        points: { gt: 0 },
      },
      include: { account: true },
    });

    if (expiredTransactions.length === 0) {
      this.logger.log('No points to expire.');
      return;
    }

    let expiredCount = 0;

    for (const tx of expiredTransactions) {
      try {
        await this.prisma.$transaction(async (prisma) => {
          // Mark the transaction as expired
          await prisma.loyaltyTransaction.update({
            where: { id: tx.id },
            data: { expired: true },
          });

          // Deduct the points from the account (but don't go below 0)
          const deduction = Math.min(tx.points, tx.account.points);

          if (deduction > 0) {
            const updatedAccount = await prisma.loyaltyAccount.update({
              where: { id: tx.loyaltyAccountId },
              data: { points: { decrement: deduction } },
            });

            // Record the expiration transaction
            await prisma.loyaltyTransaction.create({
              data: {
                loyaltyAccountId: tx.loyaltyAccountId,
                type: 'expire',
                points: -deduction,
                balance: updatedAccount.points,
                description: `${deduction} points expired`,
              },
            });
          }
        });

        expiredCount++;
      } catch (err) {
        this.logger.error(
          `Failed to expire transaction ${tx.id}: ${err.message}`,
        );
      }
    }

    this.logger.log(`Expired ${expiredCount} point transactions.`);
  }

  @Cron('0 0 1 * *') // First day of every month at midnight
  async evaluateAllTiers() {
    this.logger.log('Running monthly tier evaluation...');

    // Get all businesses that have tiers configured
    const businesses = await this.prisma.loyaltyTier.findMany({
      select: { restaurantId: true },
      distinct: ['restaurantId'],
    });

    let evaluated = 0;

    for (const { restaurantId } of businesses) {
      const accounts = await this.prisma.loyaltyAccount.findMany({
        where: { restaurantId },
      });

      for (const account of accounts) {
        try {
          await this.evaluateTier(account.id);
          evaluated++;
        } catch (err) {
          this.logger.error(
            `Failed to evaluate tier for account ${account.id}: ${err.message}`,
          );
        }
      }
    }

    this.logger.log(`Evaluated tiers for ${evaluated} accounts.`);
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
