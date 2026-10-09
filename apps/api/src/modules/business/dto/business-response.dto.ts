/**
 * Response shapes for the business list and business context, for the OpenAPI
 * document only: the services return Prisma rows and nothing here validates or
 * transforms. JSON columns are typed as open records; `Decimal` columns
 * serialise as strings ("499.00").
 */

import { ApiProperty } from '@nestjs/swagger';
import { BUSINESS_PALETTES, type BusinessPalette } from '@ocopus/domain';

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
  /** Web app colour palette; `ledger` when the owner hasn't chosen one. */
  @ApiProperty({ enum: BUSINESS_PALETTES, default: 'ledger' })
  palette: BusinessPalette;
  /** Tax settings; only these two fields are typed here. */
  tax?: BusinessTaxFlagsDto;
  timezone?: string;
  currency?: string;
  taxRate?: string;
  /** Service charge percent; absent or 0 = none. */
  serviceCharge?: number | null;
  /** POS tenders (`cash`, `card`, `upi`, `digital`). */
  paymentMethods?: string[];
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

export class BusinessSubscriptionPlanDto {
  id: string;
  name: string;
  /** `free` | `pro` | `enterprise` (unknown slugs are treated as FREE). */
  slug: string;
  displayName: string;
  /** Decimal as a string. */
  priceMonthly: string;
  currency: string;
  maxLocations: number;
  maxTeamMembers: number;
  maxOrdersPerMonth: number;
  /** Plan feature flags (`kitchenDisplay`, `api`, …). */
  features: Record<string, unknown>;
}

export class BusinessSubscriptionDto {
  id: string;
  /** `active` | `trialing` | `past_due`. */
  status: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  cancelAtPeriodEnd: boolean;
  canceledAt?: Date | null;
  plan: BusinessSubscriptionPlanDto;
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
  expiresAt: Date;
}

export class BusinessContextResponseDto {
  business: BusinessDto;
  /** The caller's effective role in this business. */
  userRole: string;
  /** The business owner's subscription, not the caller's; null = FREE. */
  subscription?: BusinessSubscriptionDto | null;
  /**
   * The caller's effective permissions here: role defaults minus revocations,
   * computed exactly as `@RequirePermission` checks them (BE-35).
   */
  effectivePermissions: string[];
  /** True when access comes from a franchise membership (BE-35). */
  franchiseAccess: boolean;
  /** Impersonation state of the current session; null when not impersonating. */
  impersonation?: ImpersonationStateDto | null;
}
