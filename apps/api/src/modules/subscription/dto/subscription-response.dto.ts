/**
 * Response shapes for `/subscription/*`, for the OpenAPI document.
 *
 * ## Limits
 *
 * Every limit is `number | null`: `null` = unlimited, `0` = not included in
 * the plan, any other number = the cap. The plan rows store unlimited as
 * `-1`; `subscription.mapper.ts` converts it, so no client sees `-1` here.
 */
import { ApiProperty } from '@nestjs/swagger';

/**
 * Display only (D7): derived from the plan's tier and the feature registry.
 * What a business may use is decided by `FeatureAccessGuard`, never these.
 */
export class PlanFeaturesDto {
  kitchenDisplay: boolean;
  @ApiProperty({ enum: ['basic', 'advanced'] })
  analytics: 'basic' | 'advanced';
  inventory: boolean;
  expenses: boolean;
  api: boolean;
  whiteLabel: boolean;
}

export class SubscriptionPlanDto {
  id: string;
  /** `FREE` | `PRO` | `ENTERPRISE`. */
  name: string;
  /** `free` | `pro` | `enterprise`. */
  slug: string;
  displayName: string;
  description: string | null;
  /** Decimal as a string with two places (`"2499.00"`), in `currency`. */
  priceMonthly: string;
  /** Decimal as a string; null when there is no yearly price. */
  priceYearly: string | null;
  /** ISO 4217. */
  currency: string;
  /** True when checkout can sell this plan (it has a payment product). */
  purchasable: boolean;
  /** Deprecated (D6): there is no location limit; always ignored. */
  maxLocations: number | null;
  /** Per business. null = unlimited, 0 = not included. */
  maxTeamMembers: number | null;
  /** Per business and IST calendar month. null = unlimited. */
  maxOrdersPerMonth: number | null;
  /**
   * Assistant messages per business-local month (BE-AI-05), for the plan
   * cards. null = unlimited, 0 = not included.
   */
  aiMessagesPerPeriod: number | null;
  features: PlanFeaturesDto;
  sortOrder: number;
}

/** `GET /subscription/plans`: public, active plans in display order. */
export class SubscriptionPlansResponseDto {
  plans: SubscriptionPlanDto[];
  /**
   * The Dodo products are tax-exclusive (`BILLING_PRICES_TAX_EXCLUSIVE`):
   * show "₹2,499 + 18% GST". False until confirmed: say nothing about GST.
   */
  pricesTaxExclusive: boolean;
  gstRatePercent: number;
}
