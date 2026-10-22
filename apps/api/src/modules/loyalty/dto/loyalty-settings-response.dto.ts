/** `settings.loyalty` (`GET/PUT …/loyalty/settings`). */
export class LoyaltyRedemptionSettingsViewDto {
  enabled: boolean;
  maxPctOfBill: number;
  oncePerDay: boolean;
}

export class LoyaltySettingsViewDto {
  enabled: boolean;
  pointsPerUnit: number;
  redemptionRate: number;
  minimumRedemption: number;
  /** Days until earned points expire; null = never. */
  pointsExpiryDays?: number | null;
  redemption: LoyaltyRedemptionSettingsViewDto;
  /** A signed-in guest sees their points on the guest pages (CX13). */
  showOnGuestPages: boolean;
  /**
   * Save version of this section (BE-SET-02). Send it back as
   * `expectedVersion`; a stale one is 409 SETTINGS_CONFLICT.
   */
  version: number;
}

export class LoyaltySettingsResponseDto {
  settings: LoyaltySettingsViewDto;
}
