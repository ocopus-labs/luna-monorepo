import { ApiProperty } from '@nestjs/swagger';

/** Why a UI capability is denied (`CapabilityReason`, minus a plain role refusal). */
const DENIAL_REASONS = [
  'permission',
  'feature_disabled',
  'feature_unavailable_for_type',
  'plan',
  'grace_readonly',
  'business_blocked',
  'unbacked',
  'deferred',
];

/**
 * `GET /business/:businessId/capabilities` (BE-TAURI-01): the evaluated UI
 * capability set for the caller in this business. Ids only, never routes or
 * role lists (tauri-offline-brief §3.2).
 */
export class UiCapabilitiesResponseDto {
  /** `<manifestHash>:<contextHash>`; also the `ETag`. */
  version: string;
  /** The caller's business role the set was evaluated for. */
  role: string;
  /** The business's resolved plan tier (`FREE`, `STARTER`, `GROWTH`, `PRO`, `ENTERPRISE`). */
  tier: string;
  /** Feature grace is open: extras the plan dropped are read-only. */
  grace: boolean;
  /** Every UI capability id the caller may use. */
  allowed: string[];
  /**
   * Denied ids the UI explains, with the reason. A plain role refusal is
   * omitted: an id in neither list is denied for the caller's role.
   */
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string', enum: DENIAL_REASONS },
  })
  denied: Record<string, string>;
}

/**
 * `GET /business/:businessId/capabilities/setup` (TAURI-02): which setup
 * wizard steps the caller may save (PRD 02 ONB-FR-12), evaluated on the API.
 */
export class SetupCapabilitiesResponseDto {
  editEssentials: boolean;
  editLogo: boolean;
  toggleFeatures: boolean;
  seedCatalog: boolean;
  createTables: boolean;
  savePaymentMethods: boolean;
  saveUpi: boolean;
  saveTax: boolean;
  saveHours: boolean;
  readCredentials: boolean;
}
