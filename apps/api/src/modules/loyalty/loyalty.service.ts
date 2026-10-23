import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import {
  LOYALTY_PROMOTION_TYPES,
  settingsVersionOf,
  type LoyaltyPromotionStatus,
} from '@ocopus/domain';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { CronLock } from 'src/lib/locks';
import {
  addDaysInTz,
  dayRangeInTz,
  formatDateOnlyInTz,
  zonedWallClockToUtc,
} from 'src/lib/common';
import {
  bestPromotion,
  checkRedemption,
  computeEarnPoints,
  earnBase,
  money2,
  redemptionCap,
  redemptionValue,
  deliveryFeeShare,
  loyaltyRefundFraction,
  releasedPointsFor,
  tierFor,
  tiersAreOrdered,
} from 'src/lib/loyalty';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { LoyaltySettings, OrderLoyaltyRedemption } from './interfaces';
import {
  DEFAULT_LOYALTY_SETTINGS,
  DEFAULT_LOYALTY_TIERS,
  DEFAULT_REDEMPTION_SETTINGS,
} from './interfaces';
import type {
  CreatePromotionDto,
  TierDto,
  UpdateLoyaltySettingsDto,
  UpdatePromotionDto,
} from './dto';
import { randomBytes } from 'crypto';

type Db = Prisma.TransactionClient | PrismaService;
type Tx = Prisma.TransactionClient;

export interface LoyaltyProgram {
  settings: LoyaltySettings & { version: number };
  timezone: string;
  /** The `loyalty` business feature is on (Settings → Features). */
  featureOn: boolean;
  /** Feature on AND the programme switch on: earn, expiry and redemption run. */
  active: boolean;
}

/** Ledger rows shown to the guest (CX13, plan §9: at most ten). */
const GUEST_RECENT_LIMIT = 10;

/** What a guest reads for a ledger row (no staff wording, no internals). */
export type GuestLedgerKind =
  | 'earned'
  | 'bonus'
  | 'used'
  | 'returned'
  | 'reversed'
  | 'expired'
  | 'adjusted'
  | 'moved';

export function guestLedgerKind(
  type: string,
  sourceType: string | null,
): GuestLedgerKind {
  switch (type) {
    case 'earn':
      return sourceType === 'referral' || sourceType === 'promotion'
        ? 'bonus'
        : 'earned';
    case 'redeem':
      return 'used';
    case 'redeem_release':
      return 'returned';
    case 'reverse':
      return 'reversed';
    case 'expire':
      return 'expired';
    case 'merge_in':
    case 'merge_out':
      return 'moved';
    default:
      return 'adjusted';
  }
}

/** Upper bound for scanning one account's credits (expiry, summary). */
const FIFO_SCAN_LIMIT = 5000;

/**
 * QA P2-8: paid-but-never-completed orders earn from this moment (the rule
 * shipped then). The nightly sweep never backfills bills settled before it,
 * so the first run after the deploy doesn't hand out a month of points.
 */
export const EARN_ON_SETTLEMENT_FROM = new Date('2026-10-21T00:00:00+05:30');

@Injectable()
export class LoyaltyService {
  private readonly logger = new Logger(LoyaltyService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  // ==================== PROGRAMME ====================

  async getSettings(
    businessId: string,
  ): Promise<LoyaltySettings & { version: number }> {
    return (await this.getProgram(businessId)).settings;
  }

  /** Settings, timezone and whether the programme is live (D17). */
  async getProgram(businessId: string, db: Db = this.prisma) {
    const restaurant = await db.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true, timezone: true, enabledFeatures: true },
    });
    if (!restaurant) throw new NotFoundException('Business not found');
    const settings = readLoyaltySettings(restaurant.settings);
    const featureOn = (restaurant.enabledFeatures ?? []).includes('loyalty');
    return {
      settings,
      timezone: restaurant.timezone || 'UTC',
      featureOn,
      active: featureOn && settings.enabled,
    } satisfies LoyaltyProgram;
  }

  async updateSettings(
    businessId: string,
    input: UpdateLoyaltySettingsDto,
    userId: string,
  ): Promise<LoyaltySettings & { version: number }> {
    const { expectedVersion } = input;
    // Only the known fields are stored: old `tiers` / `tierMultipliers` (or
    // anything else a client sends) never reach settings (D7).
    const updates: Partial<LoyaltySettings> = {};
    for (const key of [
      'enabled',
      'pointsPerUnit',
      'redemptionRate',
      'minimumRedemption',
      'pointsExpiryDays',
      'showOnGuestPages',
    ] as const) {
      if (input[key] !== undefined) {
        (updates as Record<string, unknown>)[key] = input[key];
      }
    }
    // Read-modify-write under the business row lock, so a parallel save of
    // another settings section can't be lost (see business-settings.util).
    return this.prisma
      .$transaction(async (tx) => {
        const existingSettings = await readSettingsForUpdate(tx, businessId);
        assertSettingsVersion(existingSettings, 'loyalty', expectedVersion);
        const current = readLoyaltySettings(existingSettings);

        const next: LoyaltySettings = {
          enabled: updates.enabled ?? current.enabled,
          pointsPerUnit: updates.pointsPerUnit ?? current.pointsPerUnit,
          redemptionRate: updates.redemptionRate ?? current.redemptionRate,
          minimumRedemption:
            updates.minimumRedemption ?? current.minimumRedemption,
          pointsExpiryDays:
            input.pointsExpiryDays !== undefined
              ? input.pointsExpiryDays
              : (current.pointsExpiryDays ?? null),
          redemption: {
            enabled: input.redemption?.enabled ?? current.redemption.enabled,
            maxPctOfBill:
              input.redemption?.maxPctOfBill ?? current.redemption.maxPctOfBill,
            oncePerDay:
              input.redemption?.oncePerDay ?? current.redemption.oncePerDay,
          },
          showOnGuestPages:
            updates.showOnGuestPages ?? current.showOnGuestPages,
        };

        const nextSettings = bumpSettingsVersions(
          { ...existingSettings, loyalty: next },
          ['loyalty'],
        );
        await tx.restaurant.update({
          where: { id: businessId },
          data: { settings: nextSettings as object },
        });
        // A programme always has tiers (Silver 0 / Gold 2,000 / Platinum 5,000).
        if (next.enabled) await this.ensureTiers(tx, businessId);

        await tx.auditLog.create({
          data: {
            restaurantId: businessId,
            userId,
            action: 'loyalty.settings_updated',
            resource: 'loyalty',
            details: {
              changes: { ...updates, redemption: input.redemption },
            } as object,
          },
        });
        return { ...next, version: settingsVersionOf(nextSettings, 'loyalty') };
      })
      .then((saved) => {
        // After commit: other devices reload (BE-READ-03).
        emitSettingsChanged(
          this.eventEmitter,
          businessId,
          { versions: { loyalty: saved.version } },
          ['loyalty'],
        );
        return saved;
      });
  }

  /** Seed the default tiers when a business has none. Idempotent. */
  async ensureTiers(db: Db, businessId: string): Promise<void> {
    const count = await db.loyaltyTier.count({
      where: { restaurantId: businessId },
    });
    if (count > 0) return;
    await db.loyaltyTier.createMany({
      data: DEFAULT_LOYALTY_TIERS.map((t) => ({
        ...t,
        restaurantId: businessId,
      })),
      skipDuplicates: true,
    });
  }

  // ==================== ACCOUNT READS (no writes, BE-CUS-38) ====================

  private async assertCustomer(db: Db, businessId: string, customerId: string) {
    const customer = await db.customer.findFirst({
      where: { id: customerId, restaurantId: businessId },
      select: { id: true },
    });
    if (!customer) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer not found',
      });
    }
  }

  /**
   * The profile's loyalty summary: balance, tier, the next tier, and the
   * soonest-expiring points. Never creates an account (a GET doesn't write).
   */
  async getSummary(
    businessId: string,
    customerId: string,
    loaded?: LoyaltyProgram,
  ) {
    await this.assertCustomer(this.prisma, businessId, customerId);
    const program = loaded ?? (await this.getProgram(businessId));
    const [account, tiers] = await Promise.all([
      this.prisma.loyaltyAccount.findFirst({
        where: { restaurantId: businessId, customerId },
      }),
      this.prisma.loyaltyTier.findMany({
        where: { restaurantId: businessId },
        orderBy: { minPoints: 'asc' },
      }),
    ]);
    const balance = account?.points ?? 0;
    const lifetime = account?.lifetimePoints ?? 0;
    const current = tierFor(tiers, lifetime, account?.tierId ?? null);
    const next =
      tiers.find(
        (t) =>
          t.minPoints > lifetime && t.minPoints > (current?.minPoints ?? -1),
      ) ?? null;

    let expiring: { points: number; on: string } | null = null;
    if (account && balance > 0) {
      const remainders = await this.unspentCredits(
        this.prisma,
        account.id,
        balance,
      );
      const due = remainders
        .filter((r) => r.expiresAt && r.remaining > 0)
        .sort((a, b) => a.expiresAt!.getTime() - b.expiresAt!.getTime());
      if (due.length > 0) {
        const on = formatDateOnlyInTz(due[0].expiresAt!, program.timezone);
        const points = due
          .filter(
            (r) => formatDateOnlyInTz(r.expiresAt!, program.timezone) === on,
          )
          .reduce((s, r) => s + r.remaining, 0);
        expiring = { points, on };
      }
    }

    return {
      customerId,
      hasAccount: account !== null,
      balance,
      lifetimePoints: lifetime,
      value: redemptionValue(balance, program.settings.redemptionRate),
      tier: current
        ? {
            id: current.id,
            name: current.name,
            minPoints: current.minPoints,
            multiplier: Number(current.multiplier),
          }
        : null,
      nextTier: next
        ? {
            id: next.id,
            name: next.name,
            minPoints: next.minPoints,
            pointsToGo: Math.max(0, next.minPoints - lifetime),
          }
        : null,
      expiring,
      lastRedeemedOn: account?.lastRedeemedOn
        ? account.lastRedeemedOn.toISOString().slice(0, 10)
        : null,
    };
  }

  /** The ledger, newest first, with the order number and the actor's name. */
  async getLedger(
    businessId: string,
    customerId: string,
    opts?: { limit?: number; offset?: number },
  ) {
    await this.assertCustomer(this.prisma, businessId, customerId);
    const account = await this.prisma.loyaltyAccount.findFirst({
      where: { restaurantId: businessId, customerId },
      select: { id: true },
    });
    if (!account) return { transactions: [], total: 0 };
    const where = { loyaltyAccountId: account.id, restaurantId: businessId };
    const [rows, total] = await Promise.all([
      this.prisma.loyaltyTransaction.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: opts?.limit || 20,
        skip: opts?.offset || 0,
      }),
      this.prisma.loyaltyTransaction.count({ where }),
    ]);
    const orderIds = [
      ...new Set(rows.map((r) => r.orderId).filter(Boolean)),
    ] as string[];
    const userIds = [
      ...new Set(rows.map((r) => r.createdBy).filter(Boolean)),
    ] as string[];
    const orders: Array<{ id: string; orderNumber: string }> = orderIds.length
      ? await this.prisma.order.findMany({
          where: { id: { in: orderIds }, restaurantId: businessId },
          select: { id: true, orderNumber: true },
        })
      : [];
    const users: Array<{ id: string; name: string | null }> = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true },
        })
      : [];
    const orderById = new Map(orders.map((o) => [o.id, o]));
    const nameById = new Map(users.map((u) => [u.id, u.name]));
    return {
      total,
      transactions: rows.map((r) => ({
        id: r.id,
        type: r.type,
        sourceType: r.sourceType,
        points: r.points,
        balance: r.balance,
        description: r.description,
        orderId: r.orderId,
        orderNumber: r.orderId
          ? (orderById.get(r.orderId)?.orderNumber ?? null)
          : null,
        actorName: r.createdBy ? (nameById.get(r.createdBy) ?? null) : null,
        expiresAt: r.expiresAt,
        createdAt: r.createdAt,
      })),
    };
  }

  /** Tier progress without creating an account. */
  async getAccountTierProgress(businessId: string, customerId: string) {
    const s = await this.getSummary(businessId, customerId);
    return {
      balance: s.balance,
      lifetimePoints: s.lifetimePoints,
      currentTier: s.tier,
      nextTier: s.nextTier,
      pointsToNextTier: s.nextTier?.pointsToGo ?? 0,
    };
  }

  /**
   * One business's programme as its own guest sees it (CX13, consumer-pages-
   * plan v2 §9): balance and its value, tier and progress, the soonest
   * expiry, the last ten ledger moves and the rules for earning and using
   * points, every figure from the server. `customerId` must be the guest's
   * own row at `businessId` (the caller resolves it from the session); the
   * reads are scoped by both. Null when the `loyalty` feature is off or the
   * guest has no account here. Read only: never creates an account.
   *
   * Ledger text (`description`, staff names) never leaves: a manual
   * adjustment's note is staff free text. Erasure rows are skipped.
   */
  async getGuestView(businessId: string, customerId: string) {
    const program = await this.getProgram(businessId);
    if (!program.featureOn) return null;
    const summary = await this.getSummary(businessId, customerId, program);
    if (!summary.hasAccount) return null;
    const s = program.settings;

    const account = await this.prisma.loyaltyAccount.findFirst({
      where: { restaurantId: businessId, customerId },
      select: { id: true },
    });
    const rows = account
      ? await this.prisma.loyaltyTransaction.findMany({
          where: {
            loyaltyAccountId: account.id,
            restaurantId: businessId,
            type: { not: 'erase' },
            points: { not: 0 },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: GUEST_RECENT_LIMIT,
          select: {
            id: true,
            type: true,
            sourceType: true,
            points: true,
            orderId: true,
            createdAt: true,
          },
        })
      : [];
    const orderIds = [
      ...new Set(rows.map((r) => r.orderId).filter(Boolean)),
    ] as string[];
    const orders: Array<{ id: string; orderNumber: string }> = orderIds.length
      ? await this.prisma.order.findMany({
          where: { id: { in: orderIds }, restaurantId: businessId },
          select: { id: true, orderNumber: true },
        })
      : [];
    const numberOf = new Map(orders.map((o) => [o.id, o.orderNumber]));

    const tier = summary.tier;
    const next = summary.nextTier;
    // Share of the way from this tier's threshold to the next (lifetime points).
    let progress: number | null = null;
    if (next) {
      const from = tier?.minPoints ?? 0;
      const span = next.minPoints - from;
      progress =
        span > 0
          ? Math.min(1, Math.max(0, (summary.lifetimePoints - from) / span))
          : 1;
    }
    const canRedeem =
      program.active &&
      s.redemption.enabled &&
      summary.balance >= s.minimumRedemption;

    return {
      active: program.active,
      showOnGuestPages: program.active && s.showOnGuestPages,
      points: summary.balance,
      pointsValue: summary.value,
      lifetimePoints: summary.lifetimePoints,
      tier: tier
        ? {
            name: tier.name,
            minPoints: tier.minPoints,
            multiplier: tier.multiplier,
          }
        : null,
      nextTier: next
        ? {
            name: next.name,
            minPoints: next.minPoints,
            pointsToGo: next.pointsToGo,
          }
        : null,
      progress,
      expiring: summary.expiring,
      earn: {
        pointsPerUnit: s.pointsPerUnit,
        multiplier: tier?.multiplier ?? 1,
      },
      redeem: {
        enabled: program.active && s.redemption.enabled,
        rate: s.redemptionRate,
        minimumPoints: s.minimumRedemption,
        maxPctOfBill: s.redemption.maxPctOfBill,
        oncePerDay: s.redemption.oncePerDay,
        canRedeemNow: canRedeem,
        pointsToMinimum: canRedeem
          ? 0
          : Math.max(0, s.minimumRedemption - summary.balance),
      },
      recent: rows.map((r) => ({
        id: r.id,
        at: r.createdAt.toISOString(),
        kind: guestLedgerKind(r.type, r.sourceType),
        points: r.points,
        orderNumber: r.orderId ? (numberOf.get(r.orderId) ?? null) : null,
      })),
    };
  }

  // ==================== REDEMPTION ON A BILL (BE-CUS-01/02) ====================

  /**
   * What the till may offer for a customer on a bill: the balance and the
   * most points (and their value) the cap allows. Advisory: the order path
   * re-checks under the account lock.
   */
  async quoteRedemption(
    businessId: string,
    customerId: string,
    discountedSubtotal: number,
  ) {
    const program = await this.getProgram(businessId);
    if (!program.featureOn) return null;
    const account = await this.prisma.loyaltyAccount.findFirst({
      where: { restaurantId: businessId, customerId },
      select: { id: true, points: true },
    });
    const s = program.settings;
    const redeemedToday =
      account && s.redemption.oncePerDay
        ? await this.redeemedToday(this.prisma, account.id, program.timezone)
        : false;
    const cap = redemptionCap({
      balance: account?.points ?? 0,
      discountedSubtotal,
      rate: s.redemptionRate,
      maxPctOfBill: s.redemption.maxPctOfBill,
    });
    return {
      enabled: program.active && s.redemption.enabled,
      balance: account?.points ?? 0,
      rate: s.redemptionRate,
      minimumRedemption: s.minimumRedemption,
      maxPctOfBill: s.redemption.maxPctOfBill,
      oncePerDay: s.redemption.oncePerDay,
      redeemedToday,
      maxPoints:
        !redeemedToday && cap.maxPoints >= s.minimumRedemption
          ? cap.maxPoints
          : 0,
      maxValue:
        !redeemedToday && cap.maxPoints >= s.minimumRedemption
          ? cap.maxValue
          : 0,
    };
  }

  /**
   * A redemption on another order today (business timezone), for the
   * once-a-day rule. Advisory outside the lock; the order path re-checks.
   */
  async redeemedToday(
    db: Db,
    accountId: string,
    timezone: string,
    exceptOrderId?: string,
  ): Promise<boolean> {
    const day = dayRangeInTz(new Date(), timezone);
    const n = await db.loyaltyTransaction.count({
      where: {
        loyaltyAccountId: accountId,
        type: 'redeem',
        createdAt: { gte: day.start, lt: day.end },
        ...(exceptOrderId && { orderId: { not: exceptOrderId } }),
      },
    });
    return n > 0;
  }

  /** Refuse once-a-day before the transaction (quote, order create). */
  async assertNotRedeemedToday(businessId: string, customerId: string) {
    const program = await this.getProgram(businessId);
    if (!program.settings.redemption.oncePerDay) return;
    const account = await this.prisma.loyaltyAccount.findFirst({
      where: { restaurantId: businessId, customerId },
      select: { id: true },
    });
    if (
      account &&
      (await this.redeemedToday(this.prisma, account.id, program.timezone))
    ) {
      throw new ConflictException({
        code: 'LOYALTY_ONCE_PER_DAY',
        message:
          'Points can be redeemed once a day. The customer already did today.',
      });
    }
  }

  /**
   * Refuse a redemption the programme doesn't allow (no writes). Used by the
   * quote, and by the order path before it opens a transaction.
   */
  assertRedemptionAllowed(
    program: LoyaltyProgram,
    points: number,
    balance: number,
    discountedSubtotal: number,
  ) {
    const s = program.settings;
    if (!program.active || !s.redemption.enabled) {
      throw new UnprocessableEntityException({
        code: 'LOYALTY_DISABLED',
        message: 'Paying with points is switched off for this business.',
      });
    }
    const refusal = checkRedemption(points, {
      balance,
      discountedSubtotal,
      rate: s.redemptionRate,
      maxPctOfBill: s.redemption.maxPctOfBill,
      minimumRedemption: s.minimumRedemption,
    });
    if (!refusal) return;
    switch (refusal.code) {
      // The figures ride in `details` (the exception filter passes only
      // `code`, `message` and `details` to the client).
      case 'LOYALTY_BELOW_MINIMUM_REDEMPTION':
        throw new UnprocessableEntityException({
          ...refusal,
          details: { minimum: refusal.minimum },
          message: `At least ${refusal.minimum} points can be redeemed at a time.`,
        });
      case 'LOYALTY_INSUFFICIENT_POINTS':
        throw new ConflictException({
          ...refusal,
          details: { available: refusal.available },
          message: `The customer has ${refusal.available} points.`,
        });
      case 'LOYALTY_REDEMPTION_CAP':
        throw new UnprocessableEntityException({
          ...refusal,
          details: {
            maxPoints: refusal.maxPoints,
            maxValue: refusal.maxValue,
            maxPctOfBill: refusal.maxPctOfBill,
          },
          message: `Up to ${refusal.maxPoints} points (${refusal.maxValue.toFixed(2)}, ${refusal.maxPctOfBill}% of the bill).`,
        });
    }
  }

  /**
   * Spend points on an order, inside the order's transaction (BE-CUS-01).
   *
   * The account row is locked, the cap and minimum are re-checked against
   * the locked balance, and the decrement is conditional (`points >= n`), so
   * two terminals redeeming the last points can't both win. The ledger row
   * carries the order id and the unique key `redeem:<orderId>` (`:<seq>` for
   * a replacement), so a replay can't burn twice.
   */
  async redeemForOrderTx(
    tx: Tx,
    p: {
      businessId: string;
      orderId: string;
      orderNumber?: string | null;
      customerId: string;
      points: number;
      discountedSubtotal: number;
      seq: number;
      userId?: string | null;
    },
  ): Promise<OrderLoyaltyRedemption> {
    const program = await this.getProgram(p.businessId, tx);
    const s = program.settings;
    const account = await tx.loyaltyAccount.findFirst({
      where: { restaurantId: p.businessId, customerId: p.customerId },
      select: { id: true },
    });
    if (!account) {
      this.assertRedemptionAllowed(program, p.points, 0, p.discountedSubtotal);
      throw new ConflictException({
        code: 'LOYALTY_INSUFFICIENT_POINTS',
        available: 0,
        details: { available: 0 },
        message: 'The customer has no points yet.',
      });
    }
    await lockLoyaltyAccount(tx, account.id);
    const locked = await tx.loyaltyAccount.findUniqueOrThrow({
      where: { id: account.id },
    });
    this.assertRedemptionAllowed(
      program,
      p.points,
      locked.points,
      p.discountedSubtotal,
    );

    const now = new Date();
    if (s.redemption.oncePerDay) {
      const day = dayRangeInTz(now, program.timezone);
      const other = await tx.loyaltyTransaction.count({
        where: {
          loyaltyAccountId: locked.id,
          type: 'redeem',
          createdAt: { gte: day.start, lt: day.end },
          orderId: { not: p.orderId },
        },
      });
      if (other > 0) {
        throw new ConflictException({
          code: 'LOYALTY_ONCE_PER_DAY',
          message:
            'Points can be redeemed once a day. The customer already did today.',
        });
      }
    }

    const claimed = await tx.loyaltyAccount.updateMany({
      where: {
        id: locked.id,
        restaurantId: p.businessId,
        points: { gte: p.points },
      },
      data: {
        points: { decrement: p.points },
        lastRedeemedOn: new Date(
          `${formatDateOnlyInTz(now, program.timezone)}T00:00:00.000Z`,
        ),
      },
    });
    if (claimed.count === 0) {
      throw new ConflictException({
        code: 'LOYALTY_INSUFFICIENT_POINTS',
        available: locked.points,
        details: { available: locked.points },
        message: `The customer has ${locked.points} points.`,
      });
    }
    const value = redemptionValue(p.points, s.redemptionRate);
    await tx.loyaltyTransaction.create({
      data: {
        loyaltyAccountId: locked.id,
        restaurantId: p.businessId,
        type: 'redeem',
        sourceType: 'order',
        points: -p.points,
        balance: locked.points - p.points,
        orderId: p.orderId,
        idempotencyKey: loyaltyKeys.redeem(p.orderId, p.seq),
        createdBy: p.userId ?? null,
        description: `Redeemed ${p.points} points (${value.toFixed(2)}) on order${p.orderNumber ? ` ${p.orderNumber}` : ''}`,
      },
    });
    return {
      customerId: p.customerId,
      points: p.points,
      value,
      rate: s.redemptionRate,
      maxPctOfBill: s.redemption.maxPctOfBill,
      seq: p.seq,
    };
  }

  /**
   * Give redeemed points back, inside the caller's transaction: all of them
   * (`fraction` 1: removed, replaced, order cancelled) or a refunded share
   * (floored). Lifetime points don't move (they never went down). Keyed
   * `redeem_release:<orderId>:<seq>[:<state>]`; only the delta over what
   * earlier releases of this redemption gave back is written, so a replay or
   * a second partial refund can't over-release. Runs whether or not loyalty
   * is on now (D17: reversals always post).
   */
  async releaseRedemptionTx(
    tx: Tx,
    p: {
      businessId: string;
      orderId: string;
      redemption: Pick<OrderLoyaltyRedemption, 'points' | 'seq'>;
      fraction?: number;
      stateKey?: string;
      reason: string;
      userId?: string | null;
    },
  ): Promise<number> {
    const redeemRow = await tx.loyaltyTransaction.findUnique({
      where: {
        idempotencyKey: loyaltyKeys.redeem(p.orderId, p.redemption.seq),
      },
      select: { loyaltyAccountId: true, restaurantId: true, points: true },
    });
    if (!redeemRow || redeemRow.restaurantId !== p.businessId) return 0;
    const redeemed = -redeemRow.points;
    if (redeemed <= 0) return 0;

    await lockLoyaltyAccount(tx, redeemRow.loyaltyAccountId);
    const prefix = loyaltyKeys.redeemRelease(p.orderId, p.redemption.seq);
    const key = p.stateKey ? `${prefix}:${p.stateKey}` : prefix;
    const done = await tx.loyaltyTransaction.findUnique({
      where: { idempotencyKey: key },
      select: { id: true },
    });
    if (done) return 0;
    const prior = await tx.loyaltyTransaction.findMany({
      where: {
        loyaltyAccountId: redeemRow.loyaltyAccountId,
        type: 'redeem_release',
        // This redemption's releases only (`…:1` must not match `…:10`).
        OR: [
          { idempotencyKey: prefix },
          { idempotencyKey: { startsWith: `${prefix}:` } },
        ],
      },
      select: { points: true },
    });
    const releasedSoFar = prior.reduce((s, r) => s + r.points, 0);
    const fraction = p.fraction ?? 1;
    const target =
      fraction >= 1 ? redeemed : releasedPointsFor(redeemed, fraction);
    const owed = target - releasedSoFar;
    if (owed <= 0) return 0;

    const updated = await tx.loyaltyAccount.update({
      where: { id: redeemRow.loyaltyAccountId },
      data: { points: { increment: owed } },
    });
    await tx.loyaltyTransaction.create({
      data: {
        loyaltyAccountId: redeemRow.loyaltyAccountId,
        restaurantId: p.businessId,
        type: 'redeem_release',
        sourceType: 'order',
        points: owed,
        balance: updated.points,
        orderId: p.orderId,
        idempotencyKey: key,
        createdBy: p.userId ?? null,
        description: `${owed} redeemed points given back: ${p.reason}`,
      },
    });
    return owed;
  }

  // ==================== EARN (BE-CUS-03/05/19/32) ====================

  /**
   * Earn on a settled order, inside the transaction that settled it.
   *
   * The order is the source of truth: it must be fully paid (QA P2-8: the
   * payment that settles it earns, so a cafe that never taps Complete still
   * earns) or `completed`, never cancelled, and have a customer; only that
   * customer earns (BE-CUS-03). Nothing happens when
   * the programme is off (D17: no backfill later either). Base = subtotal −
   * discount − points redeemed (D6); × the tier multiplier (one tier model,
   * BE-CUS-05); plus the single best active promotion (D13, BE-CUS-32). The
   * tier is recomputed here, from lifetime points, up only. Keyed
   * `earn:<orderId>` (and `promo:<orderId>:<promotionId>`), so it happens
   * once however many paths call it.
   */
  async earnForOrderTx(
    tx: Tx,
    businessId: string,
    order: {
      id: string;
      customerId: string | null;
      status: string;
      /** QA P2-8: a fully `paid` order earns, whatever its status. */
      paymentStatus?: string | null;
      pricing: unknown;
      orderNumber?: string | null;
    },
  ) {
    if (!order.customerId) return null;
    if (!LoyaltyService.earnEligible(order)) {
      throw new UnprocessableEntityException({
        code: 'LOYALTY_ORDER_NOT_ELIGIBLE',
        message: 'Points are earned only on a paid or completed order.',
      });
    }
    const program = await this.getProgram(businessId, tx);
    if (!program.active) return null;

    const key = loyaltyKeys.earn(order.id);
    const existing = await tx.loyaltyTransaction.findUnique({
      where: { idempotencyKey: key },
      select: { id: true },
    });
    if (existing) return null;

    const customer = await tx.customer.findFirst({
      where: { id: order.customerId, restaurantId: businessId },
      select: { id: true, status: true },
    });
    // An erased or merged customer earns nothing more.
    if (
      !customer ||
      customer.status === 'erased' ||
      customer.status === 'merged'
    ) {
      return null;
    }

    const settings = program.settings;
    await this.ensureTiers(tx, businessId);
    const tiers = await tx.loyaltyTier.findMany({
      where: { restaurantId: businessId },
    });

    const account = await tx.loyaltyAccount.upsert({
      where: { customerId: order.customerId },
      update: {},
      create: { customerId: order.customerId, restaurantId: businessId },
    });
    if (account.restaurantId !== businessId) return null;
    await lockLoyaltyAccount(tx, account.id);
    const locked = await tx.loyaltyAccount.findUniqueOrThrow({
      where: { id: account.id },
    });

    const pricing = (order.pricing ?? {}) as Parameters<typeof earnBase>[0];
    const base = earnBase(pricing);
    const tier = tierFor(tiers, locked.lifetimePoints, locked.tierId);
    const basePoints = computeEarnPoints(
      base,
      settings.pointsPerUnit,
      tier ? tier.multiplier : 1,
    );
    const now = new Date();
    const promotions = await tx.loyaltyPromotion.findMany({
      where: {
        restaurantId: businessId,
        active: true,
        type: { in: [...LOYALTY_PROMOTION_TYPES] },
        startDate: { lte: now },
        endDate: { gte: now },
      },
    });
    const promo = bestPromotion(promotions, basePoints, base);
    const total = basePoints + (promo?.extra ?? 0);
    if (total <= 0) return null;

    const expiresAt =
      settings.pointsExpiryDays && settings.pointsExpiryDays > 0
        ? addDaysInTz(now, settings.pointsExpiryDays, program.timezone)
        : null;
    const lifetime = locked.lifetimePoints + total;
    const nextTier = tierFor(tiers, lifetime, locked.tierId);
    const updated = await tx.loyaltyAccount.update({
      where: { id: locked.id },
      data: {
        points: { increment: total },
        lifetimePoints: { increment: total },
        ...(nextTier &&
          nextTier.id !== locked.tierId && { tierId: nextTier.id }),
      },
    });

    const label = order.orderNumber ? ` ${order.orderNumber}` : '';
    await tx.loyaltyTransaction.create({
      data: {
        loyaltyAccountId: locked.id,
        restaurantId: businessId,
        type: 'earn',
        sourceType: 'order',
        points: basePoints,
        balance: locked.points + basePoints,
        orderId: order.id,
        idempotencyKey: key,
        expiresAt,
        description: `Earned ${basePoints} points on order${label}`,
      },
    });
    if (promo) {
      await tx.loyaltyTransaction.create({
        data: {
          loyaltyAccountId: locked.id,
          restaurantId: businessId,
          type: 'earn',
          sourceType: 'promotion',
          points: promo.extra,
          balance: updated.points,
          orderId: order.id,
          idempotencyKey: loyaltyKeys.promo(order.id, promo.id),
          expiresAt,
          description: `${promo.extra} bonus points: ${promo.name}`,
        },
      });
    }

    // A pay-first order can be (partly) refunded BEFORE it completes: settle
    // those refunds against the earn now that it exists.
    await this.settleRefundsTx(tx, businessId, order.id);
    return updated;
  }

  /**
   * QA P2-8: an order earns once it is settled (fully paid) or completed,
   * and never when cancelled. The `earn:<orderId>` key keeps it to one earn
   * whichever happens first.
   */
  static earnEligible(order: {
    status: string;
    paymentStatus?: string | null;
  }): boolean {
    if (order.status === 'cancelled') return false;
    return order.status === 'completed' || order.paymentStatus === 'paid';
  }

  /**
   * Earn inside the completing (or settling, QA P2-8) transaction without
   * ever blocking it (BE-CUS-19): the earn runs in a savepoint; on failure it is
   * rolled back to the savepoint, an audit row marks the order
   * `loyalty.earn_pending`, and the nightly sweep awards it.
   */
  async earnOnCompletionTx(
    tx: Tx,
    businessId: string,
    order: Parameters<LoyaltyService['earnForOrderTx']>[2],
  ): Promise<void> {
    if (!order.customerId) return;
    await tx.$executeRawUnsafe('SAVEPOINT loyalty_earn');
    try {
      await this.earnForOrderTx(tx, businessId, order);
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT loyalty_earn');
    } catch (err) {
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT loyalty_earn');
      // Ids and the error class only: a driver message can echo values.
      this.logger.error(
        `Loyalty earn deferred for order ${order.id}: ${(err as Error).name}`,
      );
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: null,
          action: 'loyalty.earn_pending',
          resource: 'order',
          resourceId: order.id,
          details: { reason: 'earn_failed' } as object,
        },
      });
    }
  }

  /**
   * Out-of-transaction award (the `order.completed` job backstop, the sweep).
   * Same rules and key as the in-transaction earn; a no-op once it happened.
   */
  async awardPointsForOrder(
    businessId: string,
    customerId: string,
    orderId: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const order = await tx.order.findFirst({
          where: { id: orderId, restaurantId: businessId },
          select: {
            id: true,
            customerId: true,
            status: true,
            paymentStatus: true,
            pricing: true,
            orderNumber: true,
          },
        });
        if (!order) throw new NotFoundException('Order not found');
        if (order.customerId !== customerId) {
          throw new UnprocessableEntityException({
            code: 'LOYALTY_ORDER_NOT_ELIGIBLE',
            message: "Points go to the order's own customer only.",
          });
        }
        return this.earnForOrderTx(tx, businessId, order);
      });
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  /**
   * Nightly sweep (BE-CUS-19): completed orders, and (QA P2-8) fully paid
   * ones that were never completed (a gateway-settled bill, an earn that
   * failed in its savepoint), of the last 30 days with a customer, on a live
   * programme, and no earn row yet → award once.
   */
  @Cron('50 3 * * *')
  @CronLock('loyalty:earn-sweep', { ttlMs: 60 * 60 * 1000 })
  async sweepMissedEarns() {
    const n = await this.runEarnSweep(new Date());
    if (n > 0) this.logger.log(`Earn sweep awarded points on ${n} orders.`);
  }

  async runEarnSweep(
    now: Date,
    lookbackDays = 30,
    batch = 500,
  ): Promise<number> {
    const since = new Date(now.getTime() - lookbackDays * 86400000);
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; restaurant_id: string; customer_id: string }>
    >`
      SELECT o."id", o."restaurant_id", o."customer_id"
      FROM "orders" o
      JOIN "restaurants" r ON r."id" = o."restaurant_id"
      WHERE (
          (o."status" = 'completed' AND o."actual_completion_time" >= ${since})
          OR (
            o."status" <> 'cancelled'
            AND o."payment_status" = 'paid'
            AND o."invoiced_at" >= ${since}
            AND o."invoiced_at" >= ${EARN_ON_SETTLEMENT_FROM}
          )
        )
        AND o."customer_id" IS NOT NULL
        AND o."deleted_at" IS NULL
        AND 'loyalty' = ANY (COALESCE(r."enabled_features", ARRAY[]::TEXT[]))
        AND COALESCE((r."settings" -> 'loyalty' ->> 'enabled')::BOOLEAN, false)
        AND NOT EXISTS (
          SELECT 1 FROM "loyalty_transactions" t
          WHERE t."idempotency_key" = 'earn:' || o."id"
        )
      ORDER BY COALESCE(o."actual_completion_time", o."invoiced_at") ASC
      LIMIT ${batch}`;
    let awarded = 0;
    for (const r of rows) {
      try {
        if (
          await this.awardPointsForOrder(r.restaurant_id, r.customer_id, r.id)
        ) {
          awarded++;
        }
      } catch (err) {
        this.logger.error(
          `Earn sweep failed for order ${r.id}: ${(err as Error).name}`,
        );
      }
    }
    return awarded;
  }

  // ==================== REVERSALS (cancel / refund, BE-CUS-20/21) ====================

  /**
   * Claw back points earned on an order, inside the caller's transaction.
   *
   * `fraction` is the share of the earn to have reversed *in total* (1 for a
   * cancel/full refund, the refunded share otherwise); only the delta over
   * what earlier reversals claimed is written. `stateKey` names the order
   * state (`full`, `refund:<cents>`), so a replay is a no-op. The balance
   * never goes below zero: points already spent are a recorded shortfall.
   * Base and promotion earn rows of the order are reversed together.
   */
  async reverseEarnTx(
    tx: Tx,
    businessId: string,
    orderId: string,
    reason: 'cancelled' | 'refunded',
    fraction = 1,
    stateKey = 'full',
  ) {
    const earns = await tx.loyaltyTransaction.findMany({
      where: { orderId, type: 'earn', restaurantId: businessId },
      orderBy: { createdAt: 'asc' },
    });
    const earned = earns.reduce((s, e) => s + Math.max(0, e.points), 0);
    if (earns.length === 0 || earned <= 0) return null;
    const accountId = earns[0].loyaltyAccountId;

    await lockLoyaltyAccount(tx, accountId);
    const idempotencyKey = loyaltyKeys.reverse(orderId, stateKey);
    const done = await tx.loyaltyTransaction.findUnique({
      where: { idempotencyKey },
      select: { id: true },
    });
    if (done) return null;

    const share = Math.min(1, Math.max(0, fraction));
    // Floored, like the release of redeemed points: pro rata in the
    // customer's favour (a 99-point earn half refunded takes back 49).
    const target = Math.min(earned, Math.floor(earned * share + 1e-9));
    // "Already reversed" is what earlier reversals CLAIMED, not what they
    // managed to take, so a shortfall isn't claimed (and lifetime docked)
    // twice.
    const prior = await tx.loyaltyTransaction.findMany({
      where: { loyaltyAccountId: accountId, orderId, type: 'reverse' },
      select: { points: true, claimedPoints: true },
    });
    const claimedSoFar = prior.reduce(
      (sum, r) => sum + (r.claimedPoints ?? -r.points),
      0,
    );
    const takenSoFar = prior.reduce((sum, r) => sum - r.points, 0);
    const owed = target - claimedSoFar;
    if (owed <= 0) return null;

    // Only these earns' own unexpired, untaken remainder can be taken back.
    const expiredRows = await tx.loyaltyTransaction.findMany({
      where: {
        idempotencyKey: { in: earns.map((e) => loyaltyKeys.expire(e.id)) },
      },
      select: { points: true },
    });
    const expiredFromEarn = expiredRows.reduce((s, r) => s - r.points, 0);
    const remainingOfEarn = Math.max(0, earned - expiredFromEarn - takenSoFar);

    const acct = await tx.loyaltyAccount.findUniqueOrThrow({
      where: { id: accountId },
    });
    const taken = Math.max(0, Math.min(owed, acct.points, remainingOfEarn));
    const updated = await tx.loyaltyAccount.update({
      where: { id: acct.id },
      data: {
        points: { decrement: taken },
        lifetimePoints: { decrement: Math.min(owed, acct.lifetimePoints) },
      },
    });
    const shortfall = owed - taken;
    await tx.loyaltyTransaction.create({
      data: {
        loyaltyAccountId: acct.id,
        restaurantId: businessId,
        type: 'reverse',
        sourceType: 'order',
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
  }

  /**
   * Settle an order's refunds into loyalty, inside the refund-settled (or
   * earning) transaction (BE-CUS-21): the earn is reversed and the redeemed
   * points given back, both in proportion f = refunded ÷ tax-inclusive total
   * (max 1). "Refunded" counts what reversed invoiced value (the credit note
   * amount), not the return of an overpayment. On a delivery order the
   * refund settles the delivery fee (+ its GST) first and f is the share of
   * the food left, so a fee-only refund moves no points either way (QA-8
   * P3-1, `loyaltyRefundFraction`, which says how a partial refund reads).
   * Idempotent per cumulative refunded amount.
   */
  async settleRefundsTx(tx: Tx, businessId: string, orderId: string) {
    const order = await tx.order.findFirst({
      where: { id: orderId, restaurantId: businessId },
      select: { pricing: true },
    });
    if (!order) return { reversed: null, released: 0 };
    const pricing = (order.pricing ?? {}) as {
      total?: unknown;
      deliveryFee?: unknown;
      deliveryFeeTax?: unknown;
      loyaltyRedemption?: OrderLoyaltyRedemption | null;
    };
    const total = Number(pricing.total ?? 0);
    const refunds = await tx.refund.findMany({
      where: {
        restaurantId: businessId,
        status: 'completed',
        payment: { orderId },
      },
      select: { amount: true, creditNoteAmount: true },
    });
    const refunded = money2(
      refunds.reduce(
        (s, r) =>
          s +
          Number(r.creditNoteAmount != null ? r.creditNoteAmount : r.amount),
        0,
      ),
    );
    if (refunded <= 0) return { reversed: null, released: 0 };
    // The share of the food refunded (the delivery fee is settled first). A
    // bill points paid in full (total 0) has nothing to refund.
    const fraction = loyaltyRefundFraction(
      refunded,
      total,
      deliveryFeeShare(pricing),
    );
    if (fraction <= 0) return { reversed: null, released: 0 };
    const stateKey = `refund:${Math.round(refunded * 100)}`;
    const reversed = await this.reverseEarnTx(
      tx,
      businessId,
      orderId,
      'refunded',
      fraction,
      stateKey,
    );
    const lr = pricing.loyaltyRedemption;
    const released = lr
      ? await this.releaseRedemptionTx(tx, {
          businessId,
          orderId,
          redemption: lr,
          fraction,
          stateKey,
          reason: 'bill refunded',
        })
      : 0;
    return { reversed, released };
  }

  /** Cron/backstop wrapper: a full reversal in its own transaction. */
  async reversePointsForOrder(
    businessId: string,
    orderId: string,
    reason: 'cancelled' | 'refunded',
    fraction = 1,
    stateKey = 'full',
  ) {
    try {
      return await this.prisma.$transaction((tx) =>
        this.reverseEarnTx(tx, businessId, orderId, reason, fraction, stateKey),
      );
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  /** Cron/backstop wrapper for gateway refunds that settle asynchronously. */
  async reversePointsForRefunds(businessId: string, orderId: string) {
    try {
      const res = await this.prisma.$transaction((tx) =>
        this.settleRefundsTx(tx, businessId, orderId),
      );
      return res.reversed;
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  // ==================== ADJUST (BE-CUS-47) ====================

  async adjustPoints(
    businessId: string,
    customerId: string,
    points: number,
    reason: string,
    userId: string,
    idempotencyKey?: string,
  ) {
    if (!Number.isInteger(points) || points === 0) {
      throw new BadRequestException('Adjustment must be a non-zero integer');
    }
    if (Math.abs(points) > 1_000_000) {
      throw new BadRequestException('Adjust by at most 1,000,000 points');
    }
    await this.assertCustomer(this.prisma, businessId, customerId);
    const key = idempotencyKey
      ? loyaltyKeys.adjust(businessId, idempotencyKey)
      : null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (key) {
          const replay = await tx.loyaltyTransaction.findUnique({
            where: { idempotencyKey: key },
            select: { account: true },
          });
          if (replay)
            return LoyaltyService.sameAdjustTarget(
              replay.account,
              businessId,
              customerId,
            );
        }
        const account = await tx.loyaltyAccount.upsert({
          where: { customerId },
          update: {},
          create: { customerId, restaurantId: businessId },
        });
        if (account.restaurantId !== businessId) {
          throw new NotFoundException('Customer not found');
        }
        await lockLoyaltyAccount(tx, account.id);
        // Relative, conditional write: a negative adjustment can't take the
        // balance below zero. Lifetime (and so the tier) never moves (D7).
        const applied = await tx.loyaltyAccount.updateMany({
          where:
            points < 0
              ? { id: account.id, points: { gte: -points } }
              : { id: account.id },
          data:
            points < 0
              ? { points: { decrement: -points } }
              : { points: { increment: points } },
        });
        if (applied.count === 0) {
          throw new ConflictException({
            code: 'LOYALTY_ADJUST_NEGATIVE',
            message: 'That would take the balance below zero.',
          });
        }
        const updated = await tx.loyaltyAccount.findUniqueOrThrow({
          where: { id: account.id },
        });
        await tx.loyaltyTransaction.create({
          data: {
            loyaltyAccountId: account.id,
            restaurantId: businessId,
            type: 'adjust',
            sourceType: 'manual',
            points,
            balance: updated.points,
            description: reason.trim().slice(0, 200),
            createdBy: userId,
            idempotencyKey: key,
          },
        });
        await tx.auditLog.create({
          data: {
            restaurantId: businessId,
            userId,
            action: 'loyalty.points_adjusted',
            resource: 'loyalty',
            resourceId: account.id,
            // Ids and numbers only; the reason is free text and stays in the
            // ledger row, not the audit log.
            details: { customerId, points } as object,
          },
        });
        return updated;
      });
    } catch (err) {
      if (key && isUniqueViolation(err)) {
        const replay = await this.prisma.loyaltyTransaction.findUnique({
          where: { idempotencyKey: key },
          select: { account: true },
        });
        if (replay)
          return LoyaltyService.sameAdjustTarget(
            replay.account,
            businessId,
            customerId,
          );
      }
      throw err;
    }
  }

  /** An adjust replay must be for the same customer the key was first used on. */
  private static sameAdjustTarget<
    T extends { restaurantId: string; customerId: string },
  >(account: T, businessId: string, customerId: string): T {
    if (
      account.restaurantId !== businessId ||
      account.customerId !== customerId
    ) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This attempt key was already used for another adjustment.',
      });
    }
    return account;
  }

  // ==================== OVERVIEW (/loyalty) ====================

  /**
   * Top members by lifetime points: name, tier and points only (BE-CUS-11).
   * The phone column is AES-GCM ciphertext and the leaderboard is no place for
   * a contact detail anyway, so it is never selected (REST and MCP alike).
   */
  async getLeaderboard(businessId: string, limit: number = 10) {
    const accounts = await this.prisma.loyaltyAccount.findMany({
      where: {
        restaurantId: businessId,
        customer: { status: { notIn: ['erased', 'merged'] } },
      },
      orderBy: [{ lifetimePoints: 'desc' }, { id: 'asc' }],
      take: limit,
      include: {
        customer: { select: { id: true, name: true } },
        loyaltyTier: { select: { name: true } },
      },
    });
    return accounts.map((a) => ({
      customerId: a.customer.id,
      customerName: a.customer.name,
      points: a.points,
      lifetimePoints: a.lifetimePoints,
      tier: a.loyaltyTier?.name ?? null,
    }));
  }

  /**
   * The /loyalty figures, all server-side (no sums in the web): points
   * outstanding and their liability at today's rate, earned / redeemed in
   * the period, the redemption rate, points expiring in 30 days, weekly
   * earned vs redeemed, members by tier, and (when asked) top members.
   */
  async getOverview(
    businessId: string,
    range: { from: Date; to: Date },
    opts: { includeTopMembers: boolean },
  ) {
    const program = await this.getProgram(businessId);
    const tz = program.timezone;
    const [outstanding] = await this.prisma.$queryRaw<
      Array<{ points: bigint | null; members: bigint }>
    >`
      SELECT COALESCE(SUM(a."points"), 0)::BIGINT AS points, COUNT(*)::BIGINT AS members
      FROM "loyalty_accounts" a
      JOIN "customers" c ON c."id" = a."customer_id"
      WHERE a."restaurant_id" = ${businessId}
        AND c."status" NOT IN ('erased', 'merged')`;
    const [period] = await this.prisma.$queryRaw<
      Array<{
        earned: bigint | null;
        redeemed: bigint | null;
        released: bigint | null;
      }>
    >`
      SELECT
        COALESCE(SUM(CASE WHEN t."type" = 'earn' THEN t."points" ELSE 0 END), 0)::BIGINT AS earned,
        COALESCE(SUM(CASE WHEN t."type" = 'redeem' THEN -t."points" ELSE 0 END), 0)::BIGINT AS redeemed,
        COALESCE(SUM(CASE WHEN t."type" = 'redeem_release' THEN t."points" ELSE 0 END), 0)::BIGINT AS released
      FROM "loyalty_transactions" t
      WHERE t."restaurant_id" = ${businessId}
        AND t."created_at" >= ${range.from} AND t."created_at" < ${range.to}`;
    const in30 = new Date(Date.now() + 30 * 86400000);
    const [expiring] = await this.prisma.$queryRaw<
      Array<{ points: bigint | null }>
    >`
      SELECT COALESCE(SUM(LEAST(a."points", e.due)), 0)::BIGINT AS points
      FROM "loyalty_accounts" a
      JOIN (
        SELECT t."loyalty_account_id", SUM(t."points") AS due
        FROM "loyalty_transactions" t
        WHERE t."restaurant_id" = ${businessId}
          AND t."expired" = false AND t."points" > 0
          AND t."expires_at" IS NOT NULL AND t."expires_at" <= ${in30}
        GROUP BY t."loyalty_account_id"
      ) e ON e."loyalty_account_id" = a."id"
      WHERE a."restaurant_id" = ${businessId}`;
    const weekly = await this.prisma.$queryRaw<
      Array<{ week: Date; earned: bigint; redeemed: bigint }>
    >`
      SELECT date_trunc('week', t."created_at" AT TIME ZONE ${tz}) AS week,
        COALESCE(SUM(CASE WHEN t."type" = 'earn' THEN t."points" ELSE 0 END), 0)::BIGINT AS earned,
        COALESCE(SUM(CASE WHEN t."type" = 'redeem' THEN -t."points"
                          WHEN t."type" = 'redeem_release' THEN -t."points" ELSE 0 END), 0)::BIGINT AS redeemed
      FROM "loyalty_transactions" t
      WHERE t."restaurant_id" = ${businessId}
        AND t."created_at" >= ${range.from} AND t."created_at" < ${range.to}
      GROUP BY 1 ORDER BY 1`;
    const tiers = await this.prisma.loyaltyTier.findMany({
      where: { restaurantId: businessId },
      orderBy: { minPoints: 'asc' },
      include: { _count: { select: { loyaltyAccounts: true } } },
    });

    const earned = Number(period?.earned ?? 0);
    const redeemed = Math.max(
      0,
      Number(period?.redeemed ?? 0) - Number(period?.released ?? 0),
    );
    const points = Number(outstanding?.points ?? 0);
    return {
      timezone: tz,
      programme: {
        enabled: program.settings.enabled,
        featureOn: program.featureOn,
        redemptionRate: program.settings.redemptionRate,
      },
      figures: {
        pointsOutstanding: points,
        liability: redemptionValue(points, program.settings.redemptionRate),
        members: Number(outstanding?.members ?? 0),
        earned,
        redeemed,
        redemptionRatePct:
          earned > 0 ? Math.round((redeemed / earned) * 1000) / 10 : null,
        expiringIn30Days: Number(expiring?.points ?? 0),
      },
      weekly: weekly.map((w) => ({
        // `date_trunc` on the business-local wall clock: the date part is
        // the local week start.
        weekStart: w.week.toISOString().slice(0, 10),
        earned: Number(w.earned),
        redeemed: Math.max(0, Number(w.redeemed)),
      })),
      byTier: tiers.map((t) => ({
        tierId: t.id,
        name: t.name,
        members: t._count.loyaltyAccounts,
      })),
      ...(opts.includeTopMembers && {
        topMembers: await this.getLeaderboard(businessId, 10),
      }),
    };
  }

  // ==================== TIERS (one model, BE-CUS-05) ====================

  /**
   * Replace the tier table. Thresholds must start at 0 and strictly
   * increase, names are unique, multipliers 0.01–10 (LOYALTY_TIER_ORDER).
   * Accounts never move down: a removed tier's members go to the highest
   * remaining tier their lifetime points qualify for.
   */
  async configureTiers(businessId: string, tiers: TierDto[]) {
    if (!tiersAreOrdered(tiers)) {
      throw new UnprocessableEntityException({
        code: 'LOYALTY_TIER_ORDER',
        message:
          'The first tier starts at 0 points, each next tier needs more, and names must be unique.',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.loyaltyTier.findMany({
        where: { restaurantId: businessId },
        select: { id: true },
      });
      const existingIds = new Set(existing.map((t) => t.id));
      const keep = new Set(
        tiers.filter((t) => t.id && existingIds.has(t.id)).map((t) => t.id!),
      );
      const toDelete = [...existingIds].filter((id) => !keep.has(id));
      if (toDelete.length > 0) {
        await tx.loyaltyAccount.updateMany({
          where: { restaurantId: businessId, tierId: { in: toDelete } },
          data: { tierId: null },
        });
        await tx.loyaltyTier.deleteMany({
          where: { id: { in: toDelete }, restaurantId: businessId },
        });
      }
      // Park kept names first, so renames that swap two names can't hit the
      // unique (restaurant, lower(name)) index mid-way.
      for (const id of keep) {
        await tx.loyaltyTier.updateMany({
          where: { id, restaurantId: businessId },
          data: { name: `__tier_${id}` },
        });
      }
      const sorted = [...tiers].sort((a, b) => a.minPoints - b.minPoints);
      for (let i = 0; i < sorted.length; i++) {
        const t = sorted[i];
        const data = {
          name: t.name.trim(),
          minPoints: t.minPoints,
          multiplier: new Prisma.Decimal(t.multiplier).toDecimalPlaces(2),
          perks: t.perks ?? Prisma.DbNull,
          color: t.color ?? null,
          sortOrder: i,
        };
        if (t.id && keep.has(t.id)) {
          await tx.loyaltyTier.updateMany({
            where: { id: t.id, restaurantId: businessId },
            data,
          });
        } else {
          await tx.loyaltyTier.create({
            data: { ...data, restaurantId: businessId },
          });
        }
      }
      // Accounts without a tier (new, or their tier was removed): the highest
      // they qualify for. Accounts with a tier keep it (never down) or move up.
      await tx.$executeRaw`
        UPDATE "loyalty_accounts" a
        SET "tier_id" = pick."id"
        FROM (
          SELECT DISTINCT ON (a2."id") a2."id" AS account_id, t."id", t."min_points"
          FROM "loyalty_accounts" a2
          JOIN "loyalty_tiers" t ON t."restaurant_id" = a2."restaurant_id"
          WHERE a2."restaurant_id" = ${businessId} AND t."min_points" <= a2."lifetime_points"
          ORDER BY a2."id", t."min_points" DESC
        ) pick
        WHERE pick.account_id = a."id"
          AND a."restaurant_id" = ${businessId}
          AND (
            a."tier_id" IS NULL
            OR (SELECT cur."min_points" FROM "loyalty_tiers" cur WHERE cur."id" = a."tier_id") < pick."min_points"
          )`;
    });
    return this.getTiers(businessId);
  }

  /** Tiers with their member counts (server counts). */
  async getTiers(businessId: string) {
    const tiers = await this.prisma.loyaltyTier.findMany({
      where: { restaurantId: businessId },
      orderBy: { minPoints: 'asc' },
      include: { _count: { select: { loyaltyAccounts: true } } },
    });
    return tiers.map((t) => ({
      id: t.id,
      name: t.name,
      minPoints: t.minPoints,
      multiplier: Number(t.multiplier),
      perks: (t.perks as string[] | null) ?? [],
      color: t.color,
      sortOrder: t.sortOrder,
      members: t._count.loyaltyAccounts,
    }));
  }

  // ==================== REFERRALS ====================

  async generateReferralCode(businessId: string, customerId: string) {
    await this.assertCustomer(this.prisma, businessId, customerId);
    const existing = await this.prisma.loyaltyReferral.findFirst({
      where: {
        restaurantId: businessId,
        referrerId: customerId,
        status: 'pending',
      },
    });
    if (existing) return existing;
    const code = randomBytes(4).toString('hex').toUpperCase();
    return this.prisma.loyaltyReferral.create({
      data: {
        restaurantId: businessId,
        referrerId: customerId,
        referralCode: code,
      },
    });
  }

  /** The customer's pending referral code, if any (no writes). */
  async getReferralCode(businessId: string, customerId: string) {
    await this.assertCustomer(this.prisma, businessId, customerId);
    return this.prisma.loyaltyReferral.findFirst({
      where: {
        restaurantId: businessId,
        referrerId: customerId,
        status: 'pending',
      },
      select: { id: true, referralCode: true, createdAt: true },
    });
  }

  /**
   * Complete a referral and credit both sides — once. The `pending →
   * completed` flip is conditional, and a customer can be referred at most
   * once per business (unique `(restaurantId, referredCustomerId)`).
   */
  async processReferral(
    businessId: string,
    referralCode: string,
    newCustomerId: string,
  ) {
    const program = await this.getProgram(businessId);
    if (!program.active) {
      throw new UnprocessableEntityException({
        code: 'LOYALTY_DISABLED',
        message: 'The loyalty programme is switched off.',
      });
    }
    const referral = await this.prisma.loyaltyReferral.findFirst({
      where: { referralCode, restaurantId: businessId, status: 'pending' },
    });
    if (!referral) {
      throw new NotFoundException('Referral code not found or already used');
    }
    if (referral.referrerId === newCustomerId) {
      throw new BadRequestException('Cannot refer yourself');
    }
    await this.assertCustomer(this.prisma, businessId, newCustomerId);
    const alreadyReferred = await this.prisma.loyaltyReferral.findFirst({
      where: { restaurantId: businessId, referredCustomerId: newCustomerId },
      select: { id: true },
    });
    if (alreadyReferred) {
      throw new BadRequestException('This customer has already been referred');
    }

    const settings = program.settings;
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
        for (const side of [
          {
            customerId: referral.referrerId,
            points: referralBonus,
            who: 'referrer' as const,
            text: 'Referral bonus for inviting a new customer',
          },
          {
            customerId: newCustomerId,
            points: newCustomerBonus,
            who: 'referred' as const,
            text: 'Welcome bonus from referral',
          },
        ]) {
          const acct = await tx.loyaltyAccount.upsert({
            where: { customerId: side.customerId },
            update: {
              points: { increment: side.points },
              lifetimePoints: { increment: side.points },
            },
            create: {
              customerId: side.customerId,
              restaurantId: businessId,
              points: side.points,
              lifetimePoints: side.points,
            },
          });
          if (acct.restaurantId !== businessId) {
            throw new NotFoundException('Customer not found');
          }
          await tx.loyaltyTransaction.create({
            data: {
              loyaltyAccountId: acct.id,
              restaurantId: businessId,
              type: 'earn',
              sourceType: 'referral',
              points: side.points,
              balance: acct.points,
              idempotencyKey: loyaltyKeys.referral(referral.id, side.who),
              description: side.text,
            },
          });
        }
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

  // ==================== PROMOTIONS (D13) ====================

  private assertPromotionShape(p: {
    type?: string;
    bonusPoints?: number | null;
    multiplier?: number | null;
  }) {
    if (p.type === 'bonus_points' && !(Number(p.bonusPoints) > 0)) {
      throw new BadRequestException(
        'A bonus-points promotion needs bonusPoints',
      );
    }
    if (p.type === 'multiplier' && !(Number(p.multiplier) > 1)) {
      throw new BadRequestException(
        'A multiplier promotion needs a multiplier above 1',
      );
    }
  }

  private static promoInstant(
    value: string,
    edge: 'start' | 'end',
    tz: string,
  ): Date {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!m) return new Date(value);
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (edge === 'start') return zonedWallClockToUtc(y, mo, d, tz);
    return new Date(zonedWallClockToUtc(y, mo, d + 1, tz).getTime() - 1);
  }

  async createPromotion(businessId: string, dto: CreatePromotionDto) {
    this.assertPromotionShape(dto);
    const { timezone } = await this.getProgram(businessId);
    const startDate = LoyaltyService.promoInstant(
      dto.startDate,
      'start',
      timezone,
    );
    const endDate = LoyaltyService.promoInstant(dto.endDate, 'end', timezone);
    if (endDate <= startDate) {
      throw new BadRequestException('End date must be after start date');
    }
    const created = await this.prisma.loyaltyPromotion.create({
      data: {
        restaurantId: businessId,
        name: dto.name.trim(),
        type: dto.type,
        conditions: dto.conditions?.minOrderAmount
          ? ({ minOrderAmount: dto.conditions.minOrderAmount } as object)
          : Prisma.DbNull,
        bonusPoints:
          dto.type === 'bonus_points' ? (dto.bonusPoints ?? null) : null,
        multiplier:
          dto.type === 'multiplier' && dto.multiplier != null
            ? new Prisma.Decimal(dto.multiplier).toDecimalPlaces(2)
            : null,
        startDate,
        endDate,
        active: dto.active ?? true,
      },
    });
    return (await this.getAllPromotions(businessId)).find(
      (p) => p.id === created.id,
    )!;
  }

  async updatePromotion(
    businessId: string,
    id: string,
    dto: UpdatePromotionDto,
  ) {
    const existing = await this.prisma.loyaltyPromotion.findFirst({
      where: { id, restaurantId: businessId },
    });
    if (!existing) throw new NotFoundException('Promotion not found');
    const type = dto.type ?? existing.type;
    this.assertPromotionShape({
      type,
      bonusPoints: dto.bonusPoints ?? existing.bonusPoints,
      multiplier:
        dto.multiplier ??
        (existing.multiplier ? Number(existing.multiplier) : null),
    });
    const { timezone } = await this.getProgram(businessId);
    const startDate = dto.startDate
      ? LoyaltyService.promoInstant(dto.startDate, 'start', timezone)
      : existing.startDate;
    const endDate = dto.endDate
      ? LoyaltyService.promoInstant(dto.endDate, 'end', timezone)
      : existing.endDate;
    if (endDate <= startDate) {
      throw new BadRequestException('End date must be after start date');
    }
    await this.prisma.loyaltyPromotion.updateMany({
      where: { id, restaurantId: businessId },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.type !== undefined && { type: dto.type }),
        ...(dto.conditions !== undefined && {
          conditions: dto.conditions?.minOrderAmount
            ? ({ minOrderAmount: dto.conditions.minOrderAmount } as object)
            : Prisma.DbNull,
        }),
        ...(dto.bonusPoints !== undefined && { bonusPoints: dto.bonusPoints }),
        ...(dto.multiplier !== undefined && {
          multiplier: new Prisma.Decimal(dto.multiplier).toDecimalPlaces(2),
        }),
        startDate,
        endDate,
        ...(dto.active !== undefined && { active: dto.active }),
      },
    });
    return (await this.getAllPromotions(businessId)).find((p) => p.id === id)!;
  }

  /** Active right now (the earn path's view). */
  async getPromotions(businessId: string) {
    return (await this.getAllPromotions(businessId)).filter(
      (p) => p.status === 'active',
    );
  }

  /** Every promotion with its server-computed status and points awarded. */
  async getAllPromotions(businessId: string) {
    const now = new Date();
    const rows = await this.prisma.loyaltyPromotion.findMany({
      where: {
        restaurantId: businessId,
        type: { in: [...LOYALTY_PROMOTION_TYPES] },
      },
      orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
    });
    const awarded = await this.prisma.$queryRaw<
      Array<{ promotion_id: string; points: bigint }>
    >`
      SELECT substring(t."idempotency_key" from '[^:]+$') AS promotion_id,
             COALESCE(SUM(t."points"), 0)::BIGINT AS points
      FROM "loyalty_transactions" t
      WHERE t."restaurant_id" = ${businessId} AND t."source_type" = 'promotion'
      GROUP BY 1`;
    const byId = new Map(
      awarded.map((a) => [a.promotion_id, Number(a.points)]),
    );
    return rows.map((p) => {
      const status: LoyaltyPromotionStatus = !p.active
        ? 'inactive'
        : now < p.startDate
          ? 'scheduled'
          : now > p.endDate
            ? 'ended'
            : 'active';
      return {
        id: p.id,
        name: p.name,
        type: p.type,
        bonusPoints: p.bonusPoints,
        multiplier: p.multiplier != null ? Number(p.multiplier) : null,
        minOrderAmount:
          Number(
            (p.conditions as { minOrderAmount?: unknown } | null)
              ?.minOrderAmount,
          ) || null,
        startDate: p.startDate,
        endDate: p.endDate,
        active: p.active,
        status,
        pointsAwarded: byId.get(p.id) ?? 0,
      };
    });
  }

  // ==================== EXPIRY CRON ====================

  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  @CronLock('loyalty:expire-points', { ttlMs: 15 * 60 * 1000 })
  async expirePoints() {
    this.logger.log('Running daily points expiration check...');
    const expired = await this.runPointsExpiry(new Date());
    this.logger.log(`Expired ${expired} point transactions.`);
  }

  /**
   * Expire every due credit, account by account. The per-account row lock +
   * `expired:false` predicate keep a second concurrent run from deducting
   * anything. A programme that is off (feature or switch) freezes balances.
   */
  async runPointsExpiry(now: Date, batchSize = 200): Promise<number> {
    let expired = 0;
    const skip: string[] = [];
    const activeByBusiness = new Map<string, boolean>();
    const programActive = async (restaurantId: string) => {
      let on = activeByBusiness.get(restaurantId);
      if (on === undefined) {
        on = await this.getProgram(restaurantId)
          .then((p) => p.active)
          .catch(() => false);
        activeByBusiness.set(restaurantId, on);
      }
      return on;
    };

    for (;;) {
      const due = await this.prisma.loyaltyTransaction.findMany({
        where: {
          expired: false,
          expiresAt: { lte: now },
          points: { gt: 0 },
          ...(skip.length > 0 && { loyaltyAccountId: { notIn: skip } }),
        },
        select: { loyaltyAccountId: true, restaurantId: true },
        distinct: ['loyaltyAccountId'],
        take: batchSize,
      });
      if (due.length === 0) break;
      for (const { loyaltyAccountId, restaurantId } of due) {
        if (!(await programActive(restaurantId))) {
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
   * Each live credit's unspent remainder (FIFO: spending consumes the oldest
   * credits first, so the balance is made of the newest). Reversals are
   * charged to their order's credits, oldest first.
   */
  private async unspentCredits(db: Db, accountId: string, balance: number) {
    const credits = await db.loyaltyTransaction.findMany({
      where: { loyaltyAccountId: accountId, points: { gt: 0 }, expired: false },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: FIFO_SCAN_LIMIT,
    });
    const reversals = await db.loyaltyTransaction.findMany({
      where: {
        loyaltyAccountId: accountId,
        type: 'reverse',
        orderId: { not: null },
      },
      select: { orderId: true, points: true },
    });
    const reversed = new Map<string, number>();
    for (const r of reversals) {
      if (r.orderId)
        reversed.set(r.orderId, (reversed.get(r.orderId) ?? 0) - r.points);
    }
    const live = credits.map((c) => {
      if (c.type !== 'earn' || !c.orderId) return c.points;
      const left = reversed.get(c.orderId) ?? 0;
      const take = Math.min(c.points, left);
      reversed.set(c.orderId, left - take);
      return c.points - take;
    });
    let remaining = balance;
    const out: Array<{
      credit: (typeof credits)[number];
      live: number;
      remaining: number;
      expiresAt: Date | null;
    }> = [];
    for (let i = credits.length - 1; i >= 0; i--) {
      const r = Math.max(0, Math.min(live[i], remaining));
      remaining -= r;
      out.unshift({
        credit: credits[i],
        live: live[i],
        remaining: r,
        expiresAt: credits[i].expiresAt,
      });
    }
    return out;
  }

  /**
   * FIFO expiry for one account, under a row lock on the account: only the
   * unspent remainder of a due credit expires, so the balance never goes
   * negative. Each credit is marked `expired` with a `WHERE expired = false`
   * predicate and its expire row carries `expire:<creditId>`, so a re-run is
   * a no-op.
   */
  async expireAccountPoints(accountId: string, now: Date): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await lockLoyaltyAccount(tx, accountId);
      const account = await tx.loyaltyAccount.findUnique({
        where: { id: accountId },
      });
      if (!account) return 0;
      const credits = await this.unspentCredits(tx, accountId, account.points);

      let balance = account.points;
      let deducted = 0;
      let expiredRows = 0;
      for (const c of credits) {
        if (!c.expiresAt || c.expiresAt > now) continue;
        const marked = await tx.loyaltyTransaction.updateMany({
          where: { id: c.credit.id, expired: false },
          data: { expired: true },
        });
        if (marked.count === 0) continue;
        expiredRows++;
        const amount = Math.min(c.remaining, balance);
        if (amount > 0) {
          balance -= amount;
          deducted += amount;
          await tx.loyaltyTransaction.create({
            data: {
              loyaltyAccountId: accountId,
              restaurantId: account.restaurantId,
              type: 'expire',
              sourceType: 'expiry',
              points: -amount,
              balance,
              idempotencyKey: loyaltyKeys.expire(c.credit.id),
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
        if (applied.count === 0) {
          throw new Error(`Expiry would make account ${accountId} negative`);
        }
      }
      return expiredRows;
    });
  }

  // ==================== REFUND BACKSTOP CRONS ====================

  /**
   * Refunds settle into loyalty inside the refund transaction (BE-CUS-21).
   * These passes stay as the backstop for gateway refunds that complete
   * asynchronously (the `refunds` row flips later): every order refunded in
   * the window is re-settled, a no-op once its keys exist.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  @CronLock('loyalty:refund-reversals', { ttlMs: 10 * 60 * 1000 })
  async reconcileRefundReversals() {
    const reversed = await this.runRefundReversals(new Date());
    if (reversed > 0)
      this.logger.log(`Reversed points on ${reversed} refunded orders.`);
  }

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

  private refundCursor: Date | null = null;

  async runRefundReversals(
    now: Date,
    lookbackDays = 30,
    pageSize = 500,
    opts: { fullWindow?: boolean } = {},
  ): Promise<number> {
    const OVERLAP_MS = 5 * 60 * 1000;
    const windowStart = new Date(now.getTime() - lookbackDays * 86400000);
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
      const orders = new Map<string, string>();
      for (const r of page) orders.set(r.payment.orderId, r.restaurantId);
      for (const [orderId, restaurantId] of orders) {
        try {
          const res = await this.prisma.$transaction((tx) =>
            this.settleRefundsTx(tx, restaurantId, orderId),
          );
          if (res.reversed || res.released > 0) reversed++;
        } catch (err) {
          if (isUniqueViolation(err)) continue;
          failures++;
          this.logger.error(
            `Failed to settle loyalty for refunded order ${orderId}: ${(err as Error).message}`,
          );
        }
      }
      if (page.length < pageSize) break;
    }
    if (failures === 0 && !opts.fullWindow) this.refundCursor = now;
    return reversed;
  }
}

/** Read `settings.loyalty` over the defaults (old tier fields ignored). */
export function readLoyaltySettings(
  settings: unknown,
): LoyaltySettings & { version: number } {
  const raw = ((settings as Record<string, unknown> | null)?.loyalty ??
    {}) as Partial<LoyaltySettings> & {
    redemption?: Partial<LoyaltySettings['redemption']>;
  };
  return {
    enabled: raw.enabled ?? DEFAULT_LOYALTY_SETTINGS.enabled,
    pointsPerUnit: raw.pointsPerUnit ?? DEFAULT_LOYALTY_SETTINGS.pointsPerUnit,
    redemptionRate:
      raw.redemptionRate ?? DEFAULT_LOYALTY_SETTINGS.redemptionRate,
    minimumRedemption:
      raw.minimumRedemption ?? DEFAULT_LOYALTY_SETTINGS.minimumRedemption,
    pointsExpiryDays: raw.pointsExpiryDays ?? null,
    redemption: {
      enabled: raw.redemption?.enabled ?? DEFAULT_REDEMPTION_SETTINGS.enabled,
      maxPctOfBill:
        raw.redemption?.maxPctOfBill ??
        DEFAULT_REDEMPTION_SETTINGS.maxPctOfBill,
      oncePerDay:
        raw.redemption?.oncePerDay ?? DEFAULT_REDEMPTION_SETTINGS.oncePerDay,
    },
    showOnGuestPages:
      typeof raw.showOnGuestPages === 'boolean'
        ? raw.showOnGuestPages
        : DEFAULT_LOYALTY_SETTINGS.showOnGuestPages,
    version: settingsVersionOf(settings as Record<string, unknown>, 'loyalty'),
  };
}

/** Idempotency keys for once-only ledger side-effects (unique column). */
export const loyaltyKeys = {
  earn: (orderId: string) => `earn:${orderId}`,
  promo: (orderId: string, promotionId: string) =>
    `promo:${orderId}:${promotionId}`,
  redeem: (orderId: string, seq: number) =>
    seq <= 1 ? `redeem:${orderId}` : `redeem:${orderId}:${seq}`,
  redeemRelease: (orderId: string, seq: number) =>
    `redeem_release:${orderId}:${Math.max(1, seq)}`,
  reverse: (orderId: string, state: string) => `reverse:${orderId}:${state}`,
  expire: (creditTxId: string) => `expire:${creditTxId}`,
  adjust: (businessId: string, key: string) => `adjust:${businessId}:${key}`,
  referral: (referralId: string, side: 'referrer' | 'referred') =>
    `referral:${referralId}:${side}`,
};

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}

/** Row-lock a loyalty account for the rest of the transaction. */
async function lockLoyaltyAccount(tx: Tx, accountId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "loyalty_accounts" WHERE "id" = ${accountId} FOR UPDATE`;
}

export { computeEarnPoints };
