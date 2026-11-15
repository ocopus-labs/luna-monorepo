/**
 * Response shapes for the business list and business context, for the OpenAPI
 * document only: the services return Prisma rows and nothing here validates or
 * transforms. JSON columns are typed as open records; `Decimal` columns
 * serialise as strings ("499.00").
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { UiCapabilitiesResponseDto } from 'src/modules/capabilities';
import {
  BUSINESS_PALETTES,
  DEFAULT_BUSINESS_PALETTE,
  type BusinessPalette,
  type FeatureTier,
} from '@ocopus/domain';

/** The tax switches the shell reads (the GST nav entry, finance-brief §2.1). */
export class BusinessTaxFlagsDto {
  enabled?: boolean;
  /** `gst_india`, `vat_eu`, `vat_uk`, `sales_tax_us` or `custom`. */
  regime?: string;
  /** Month (1–12) the financial year starts in; India: 4 (April). */
  financialYearStart?: number;
}

/**
 * The business settings JSON. Typed fields are the ones the web shell reads;
 * the blob carries others (payment methods, hours, tax config) as well.
 */
export class BusinessSettingsDto {
  /** Web app colour palette; `luna` when the owner hasn't chosen one. */
  @ApiProperty({ enum: BUSINESS_PALETTES, default: DEFAULT_BUSINESS_PALETTE })
  palette: BusinessPalette;
  /** Tax settings; only these two fields are typed here. */
  tax?: BusinessTaxFlagsDto;
  timezone?: string;
  currency?: string;
  taxRate?: string;
  /**
   * Default staff language (`en`, `hi`, `mr`); absent or null = English.
   * Applies to members with no language of their own (i18n PR 5).
   */
  @ApiProperty({ enum: ['en', 'hi', 'mr'], nullable: true, required: false })
  language?: 'en' | 'hi' | 'mr' | null;
  /**
   * QA P1-8: the till's starting order type (`dine_in`, `takeaway`); absent
   * or null = by business type (cafe and food truck: takeaway).
   */
  @ApiProperty({
    enum: ['dine_in', 'takeaway'],
    nullable: true,
    required: false,
  })
  defaultOrderType?: 'dine_in' | 'takeaway' | null;
  /** Service charge percent; absent or 0 = none. */
  serviceCharge?: number | null;
  /** POS tenders (`cash`, `card`, `upi`, `digital`). */
  paymentMethods?: string[];
  /**
   * CQ-3: cash needs an open cash drawer. Absent = required (the default);
   * `false` = the owner opted out.
   */
  cashDrawerRequired?: boolean;
  /** CQ-22: the till asks to clock in before the first sale. Absent = off. */
  clockInBeforeSale?: boolean;
  /** Weekly hours keyed `Monday`…`Sunday`. */
  businessHours?: Record<
    string,
    { open: string; close: string; isClosed?: boolean }
  >;
  /**
   * Per-section save versions for optimistic concurrency (BE-SET-02):
   * `identity`, `defaults`, `hours`, `paymentMethods`, `serviceCharge`,
   * `appearance`, … Missing = 0. Send the one you loaded back as
   * `expectedVersion(s)`.
   */
  versions?: Record<string, number>;
}

export class BusinessDto {
  id: string;
  name: string;
  slug: string;
  /** Business type (`restaurant`, `cafe`, …): the `[business]` URL segment. */
  type: string;
  logo?: string | null;
  description?: string | null;
  address: Record<string, unknown>;
  contact: Record<string, unknown>;
  ownerId: string;
  businessInfo: Record<string, unknown>;
  settings: BusinessSettingsDto;
  /** ISO 4217; authoritative over `settings.currency`. */
  currency: string;
  /** IANA zone; authoritative over `settings.timezone`. */
  timezone: string;
  /** `active` | `suspended` | `deleted`. */
  status: string;
  enabledFeatures: string[];
  /** Feature grace is read-only while this is in the future. */
  featureGraceExpiresAt?: Date | null;
  onboardingCompletedAt?: Date | null;
  franchiseId?: string | null;
  /** `local` | `franchise` | `hybrid`. */
  configSource: string;
  /**
   * RX-08: `store` or `warehouse`. A warehouse holds and moves stock but has
   * no POS, guest pages, QR or tables. Optional: an older cached row lacks it
   * (read as `store`).
   */
  businessKind?: string;
  createdAt: Date;
  updatedAt: Date;
}

/** One row of `GET /business`: the business plus the caller's access to it. */
export class BusinessListItemDto extends BusinessDto {
  /**
   * The caller's effective role in this business, resolved exactly as the
   * access guard resolves it (direct membership vs franchise, higher rank wins).
   */
  role: string;
  /** True when the role comes from a franchise membership, not a direct row. */
  franchiseAccess: boolean;
}

export class BusinessListResponseDto {
  businesses: BusinessListItemDto[];
}

/** A live grandfather or comp grant that ends (pricing v3 P3). */
export class EndingGrantDto {
  /** A registry slug or `tier:<TIER>`. */
  slug: string;
  @ApiProperty({ enum: ['grandfather', 'comp'] })
  source: string;
  expiresAt: Date;
  createdAt: Date;
}

/**
 * This business's plan for the banners and gates (platform-admin brief
 * §3.1, pa24): the entitlement `resolveEntitlement` grants now. Every member
 * gets it; the billing page itself is `GET /business/:id/billing/subscription`.
 */
export class BusinessPlanSummaryDto {
  planSlug: string;
  planName: string;
  @ApiProperty({ enum: ['FREE', 'STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'] })
  tier: FeatureTier;
  @ApiProperty({ enum: ['paid', 'comp', 'trial', 'grace', 'free'] })
  entitled: 'paid' | 'comp' | 'trial' | 'grace' | 'free';
  /** Row status, or `none` when the business has no row (Free rules). */
  status: string;
  /** free | trial | dodo | comp | admin | none */
  source: string;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  trialEndsAt: Date | null;
  compUntil: Date | null;
  pastDueEndsAt: Date | null;
  pendingPlanName: string | null;
  pendingPlanEffectiveAt: Date | null;
  graceExpiresAt: Date | null;
  /**
   * Live per-business feature grants (pricing v3 §2.2): registry slugs and
   * `tier:<TIER>` slugs. `tier` already includes a tier grant; pass both to
   * `planFeaturesForTier(tier, enabledFeatures, grants)`.
   */
  grants: string[];
  /** The tier a `tier:` grant raised `tier` to; null when none did. */
  @ApiProperty({
    enum: ['FREE', 'STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'],
    nullable: true,
  })
  grantedTier: FeatureTier | null;
  /** The earliest end among the live grants; null when none ends. */
  grantsValidUntil: Date | null;
  /**
   * Live grandfather and comp grants that end, soonest first (pricing v3
   * P3): what the owner's notice lists. Add-ons aren't listed. Owners
   * only: empty for every other role.
   */
  @ApiProperty({ type: () => [EndingGrantDto] })
  endingGrants: EndingGrantDto[];
}

/** Present while an admin is impersonating the signed-in user (BE-08). */
export class ImpersonationStateDto {
  active: boolean;
  /** The platform admin doing the impersonating. */
  adminId: string;
  adminName?: string | null;
  /** The impersonated user (the session's user). */
  targetUserId: string;
  targetName?: string | null;
  /** `read` (default) or `write` (step-up) (D16). */
  mode: 'read' | 'write';
  expiresAt: Date;
  /** Past `expiresAt`: only stop and status still answer. */
  expired: boolean;
}

export class BusinessContextResponseDto {
  business: BusinessDto;
  /** The caller's effective role in this business. */
  userRole: string;
  /** This business's plan (per business, never the caller's account). */
  billing: BusinessPlanSummaryDto;
  /**
   * The caller's effective permissions here: role defaults minus revocations,
   * computed exactly as `@RequirePermission` checks them (BE-35).
   */
  effectivePermissions: string[];
  /** True when access comes from a franchise membership (BE-35). */
  franchiseAccess: boolean;
  /** Impersonation state of the current session; null when not impersonating. */
  impersonation?: ImpersonationStateDto | null;
  /**
   * The caller's evaluated UI capability set, exactly as
   * `GET business/:businessId/capabilities` answers it. Only with
   * `?include=capabilities`, and absent when it can't be given here (a shared
   * device paired to another business): then read that endpoint (perf PR 5).
   */
  capabilities?: UiCapabilitiesResponseDto;
  /**
   * The caller's product flags here (PostHog plan §1.6): every key of
   * `PRODUCT_FLAGS` (`@ocopus/domain`), evaluated on the API from locally
   * held definitions, else its default. Rollout switches only, never a
   * permission: gate on `capabilities`. Clients read them through
   * `productFlagsFrom`, which drops unknown keys.
   */
  @ApiPropertyOptional({
    type: 'object',
    // Each value is a boolean or a variant string (`ProductFlagSpec`).
    additionalProperties: true,
  })
  flags?: Record<string, boolean | string>;
}
