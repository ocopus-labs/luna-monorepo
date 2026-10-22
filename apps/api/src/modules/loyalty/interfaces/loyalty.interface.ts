/** Redemption at the till (customers-brief §2.4, D6). */
export interface LoyaltyRedemptionSettings {
  /** "Let customers pay with points". */
  enabled: boolean;
  /** Cap as a % of the bill after discount (1–100). */
  maxPctOfBill: number;
  /** At most one redemption per customer per business-timezone day. */
  oncePerDay: boolean;
}

/**
 * `settings.loyalty`. Tiers are NOT here any more (D7, BE-CUS-05): they live
 * in `loyalty_tiers`, and `tiers` / `tierMultipliers` left in old settings
 * are ignored.
 */
export interface LoyaltySettings {
  enabled: boolean;
  /** Points per currency unit spent (e.g. 1 point per ₹1). */
  pointsPerUnit: number;
  /** Currency value per point (e.g. 0.10: 10 points = ₹1). */
  redemptionRate: number;
  /** Fewest points that can be redeemed at once. */
  minimumRedemption: number;
  /**
   * Days after which earned points expire. `null`/0 disables expiry: earn rows
   * then carry no `expiresAt` and the nightly expiry cron is a no-op for them.
   */
  pointsExpiryDays?: number | null;
  redemption: LoyaltyRedemptionSettings;
  /**
   * "Show points on guest pages" (CX13): a signed-in guest sees their balance
   * on the business home and the ordering page. Display only; earning and
   * redemption are unchanged. Defaults on.
   */
  showOnGuestPages: boolean;
}

export const DEFAULT_REDEMPTION_SETTINGS: LoyaltyRedemptionSettings = {
  enabled: true,
  maxPctOfBill: 50,
  oncePerDay: false,
};

export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = {
  enabled: false,
  pointsPerUnit: 1,
  redemptionRate: 0.1,
  minimumRedemption: 100,
  pointsExpiryDays: null,
  redemption: DEFAULT_REDEMPTION_SETTINGS,
  showOnGuestPages: true,
};

/** Seeded for a new programme (Q6, CRM-FR-38): lifetime-point thresholds. */
export const DEFAULT_LOYALTY_TIERS = [
  { name: 'Silver', minPoints: 0, multiplier: 1, sortOrder: 0 },
  { name: 'Gold', minPoints: 2000, multiplier: 1, sortOrder: 1 },
  { name: 'Platinum', minPoints: 5000, multiplier: 1, sortOrder: 2 },
] as const;

/** `pricing.loyaltyRedemption` on an order: written by the server only. */
export interface OrderLoyaltyRedemption {
  customerId: string;
  points: number;
  /** Money taken off the bill (points × rate, to the paisa). */
  value: number;
  /** Currency per point at the time of redemption. */
  rate: number;
  /** The cap in force when it was applied (re-checked on every re-price). */
  maxPctOfBill: number;
  /** 1 for the first redemption on the order; +1 each time it is replaced. */
  seq: number;
}
