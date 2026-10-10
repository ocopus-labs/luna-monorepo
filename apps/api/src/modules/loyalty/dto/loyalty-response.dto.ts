/**
 * Loyalty response shapes, for the OpenAPI document (customers-brief §5.2,
 * §5.4). Every figure is a server figure; no contact details anywhere.
 */

export class LoyaltyTierRefDto {
  id: string;
  name: string;
  /** Earn multiplier, e.g. 1.5. */
  multiplier: number;
}

export class LoyaltyNextTierDto {
  id: string;
  name: string;
  minPoints: number;
  /** Lifetime points still needed. */
  pointsToGo: number;
}

export class LoyaltyExpiringDto {
  points: number;
  /** Business-timezone date (YYYY-MM-DD) they expire on. */
  on: string;
}

export class LoyaltySummaryDto {
  customerId: string;
  /** False until the first earn or adjustment (a GET never creates one). */
  hasAccount: boolean;
  balance: number;
  lifetimePoints: number;
  /** Balance at the current redemption rate. */
  value: number;
  tier: LoyaltyTierRefDto | null;
  nextTier: LoyaltyNextTierDto | null;
  /** The soonest-expiring points, if any expire. */
  expiring: LoyaltyExpiringDto | null;
  /** Business-timezone date of the last redemption. */
  lastRedeemedOn: string | null;
}

export class LoyaltySummaryResponseDto {
  summary: LoyaltySummaryDto;
}

export class LoyaltyLedgerRowDto {
  id: string;
  /** earn | redeem | redeem_release | reverse | expire | adjust | merge_in | merge_out | erase */
  type: string;
  /** order | manual | referral | promotion | merge | erase | expiry */
  sourceType: string | null;
  /** Signed points (a true minus for spends). */
  points: number;
  /** Balance after the row. */
  balance: number;
  description: string;
  orderId: string | null;
  orderNumber: string | null;
  /** Who made a manual change, by name. */
  actorName: string | null;
  expiresAt: Date | null;
  createdAt: Date;
}

export class LoyaltyLedgerResponseDto {
  transactions: LoyaltyLedgerRowDto[];
  total: number;
}

export class LoyaltyReferralCodeDto {
  id: string;
  referralCode: string;
  createdAt: Date;
}

/** A referral row (`POST …/referrals`, `…/referrals/:code/complete`). */
export class LoyaltyReferralDto {
  id: string;
  referralCode: string;
  referrerId: string;
  referredCustomerId: string | null;
  rewardPoints: number;
  /** pending | completed */
  status: string;
  completedAt: Date | null;
  createdAt: Date;
}

export class LoyaltyReferralMutationResponseDto {
  referral: LoyaltyReferralDto;
}

export class LoyaltyReferralResponseDto {
  referral: LoyaltyReferralCodeDto | null;
}

export class LoyaltyAdjustedAccountDto {
  points: number;
  lifetimePoints: number;
}

export class LoyaltyAdjustResponseDto {
  account: LoyaltyAdjustedAccountDto;
}

export class LoyaltyTierDto {
  id: string;
  name: string;
  minPoints: number;
  multiplier: number;
  perks: string[];
  color: string | null;
  sortOrder: number;
  /** Members on this tier (server count). */
  members: number;
}

export class LoyaltyTiersResponseDto {
  tiers: LoyaltyTierDto[];
}

export class LoyaltyPromotionDto {
  id: string;
  name: string;
  /** bonus_points | multiplier */
  type: string;
  bonusPoints: number | null;
  multiplier: number | null;
  minOrderAmount: number | null;
  startDate: Date;
  endDate: Date;
  active: boolean;
  /** scheduled | active | ended | inactive (business timezone, server). */
  status: string;
  /** Bonus points this promotion has given so far. */
  pointsAwarded: number;
}

export class LoyaltyPromotionsResponseDto {
  promotions: LoyaltyPromotionDto[];
}

export class LoyaltyPromotionResponseDto {
  promotion: LoyaltyPromotionDto;
}

export class LoyaltyLeaderboardRowDto {
  customerId: string;
  /** Name only: never a phone or email (BE-CUS-11). */
  customerName: string;
  points: number;
  lifetimePoints: number;
  tier: string | null;
}

export class LoyaltyLeaderboardResponseDto {
  leaderboard: LoyaltyLeaderboardRowDto[];
}

export class LoyaltyProgrammeStateDto {
  enabled: boolean;
  featureOn: boolean;
  redemptionRate: number;
}

export class LoyaltyFiguresDto {
  pointsOutstanding: number;
  /** Outstanding points at today's redemption rate. */
  liability: number;
  members: number;
  /** Earned in the period. */
  earned: number;
  /** Redeemed in the period, net of points given back. */
  redeemed: number;
  /** Redeemed ÷ earned, percent (1 dp); null when nothing was earned. */
  redemptionRatePct: number | null;
  /** Unspent points that expire in the next 30 days (at most the balance). */
  expiringIn30Days: number;
}

export class LoyaltyWeekDto {
  /** Business-timezone date the week starts (Monday). */
  weekStart: string;
  earned: number;
  redeemed: number;
}

export class LoyaltyTierCountDto {
  tierId: string;
  name: string;
  members: number;
}

export class LoyaltyOverviewResponseDto {
  timezone: string;
  programme: LoyaltyProgrammeStateDto;
  figures: LoyaltyFiguresDto;
  weekly: LoyaltyWeekDto[];
  byTier: LoyaltyTierCountDto[];
  /** M+ only (absent for ACCOUNTANT). */
  topMembers?: LoyaltyLeaderboardRowDto[];
}

export class LoyaltyTierProgressResponseDto {
  balance: number;
  lifetimePoints: number;
  currentTier: LoyaltyTierRefDto | null;
  nextTier: LoyaltyNextTierDto | null;
  pointsToNextTier: number;
}
