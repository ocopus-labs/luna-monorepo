/**
 * `GET /customer-auth/me/loyalty` (CX13, consumer-pages-plan v2 §9): the
 * signed-in guest's own loyalty accounts. Every figure is the server's.
 */
export class GuestLoyaltyTierDto {
  name: string;
  /** Lifetime points that reach this tier. */
  minPoints: number;
  /** Earn multiplier at this tier (1 = none). */
  multiplier: number;
}

export class GuestLoyaltyNextTierDto {
  name: string;
  minPoints: number;
  /** Lifetime points still to earn. */
  pointsToGo: number;
}

export class GuestLoyaltyExpiringDto {
  points: number;
  /** Business-timezone date, YYYY-MM-DD. */
  on: string;
}

export class GuestLoyaltyEarnDto {
  /** Points per currency unit spent. */
  pointsPerUnit: number;
  /** The guest's tier multiplier (1 = none). */
  multiplier: number;
}

export class GuestLoyaltyRedeemDto {
  /** The business lets points pay part of a bill. */
  enabled: boolean;
  /** Currency value of one point. */
  rate: number;
  /** Fewest points used at once. */
  minimumPoints: number;
  /** Most of a bill points may pay, in percent. */
  maxPctOfBill: number;
  /** One redemption per day. */
  oncePerDay: boolean;
  /** The balance is enough to use now. */
  canRedeemNow: boolean;
  /** Points still needed to reach the minimum (0 when usable). */
  pointsToMinimum: number;
}

export class GuestLoyaltyMoveDto {
  id: string;
  /** ISO time. */
  at: string;
  /** earned | bonus | used | returned | reversed | expired | adjusted | moved */
  kind: string;
  /** Signed points. */
  points: number;
  orderNumber: string | null;
}

export class GuestLoyaltyAccountDto {
  businessId: string;
  name: string;
  slug: string;
  logo: string | null;
  /** ISO 4217 currency of the business. */
  currency: string;
  /** The programme is on (earning and redemption run). */
  active: boolean;
  /** The owner shows points on the guest pages (and the programme is on). */
  showOnGuestPages: boolean;
  points: number;
  /** The balance at today's redemption rate. */
  pointsValue: number;
  lifetimePoints: number;
  tier: GuestLoyaltyTierDto | null;
  nextTier: GuestLoyaltyNextTierDto | null;
  /** 0–1 from this tier to the next; null at the top tier. */
  progress: number | null;
  expiring: GuestLoyaltyExpiringDto | null;
  earn: GuestLoyaltyEarnDto;
  redeem: GuestLoyaltyRedeemDto;
  /** Newest first, at most ten. */
  recent: GuestLoyaltyMoveDto[];
  /** @deprecated use `name`. */
  restaurantName: string;
  /** @deprecated use `slug`. */
  restaurantSlug: string;
  /** @deprecated use `tier.name`. */
  tierName: string | null;
}

/**
 * QA-6 P1-3: a business this account ordered from whose points programme is
 * live but where its orders collect nothing for it: the account has no
 * verified-phone guest record there (a Google sign-in typed a number at
 * checkout, which never claims a record or its points).
 */
export class GuestLoyaltyNotCollectingDto {
  businessId: string;
  name: string;
  slug: string;
  logo: string | null;
}

export class GuestLoyaltyResponseDto {
  loyalty: GuestLoyaltyAccountDto[];
  /** QA-6: where verifying a phone would start collecting points. */
  notCollecting: GuestLoyaltyNotCollectingDto[];
}
