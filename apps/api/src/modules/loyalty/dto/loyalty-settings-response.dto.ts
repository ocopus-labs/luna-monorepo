/** `settings.loyalty` (`GET/PUT …/loyalty/settings`). */
export class LoyaltyTierThresholdsViewDto {
  silver: number;
  gold: number;
  platinum: number;
}

export class LoyaltyTierMultipliersViewDto {
  bronze: number;
  silver: number;
  gold: number;
  platinum: number;
}

export class LoyaltySettingsViewDto {
  enabled: boolean;
  pointsPerUnit: number;
  redemptionRate: number;
  minimumRedemption: number;
  /** Days until earned points expire; null = never. */
  pointsExpiryDays?: number | null;
  tiers: LoyaltyTierThresholdsViewDto;
  tierMultipliers: LoyaltyTierMultipliersViewDto;
  /**
   * Save version of this section (BE-SET-02). Send it back as
   * `expectedVersion`; a stale one is 409 SETTINGS_CONFLICT.
   */
  version: number;
}

export class LoyaltySettingsResponseDto {
  settings: LoyaltySettingsViewDto;
}
