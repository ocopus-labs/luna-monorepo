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
  /** Removes the "Powered by Luna" mark (pricing v3: PRO). */
  whiteLabel: boolean;
  /** Online pickup ordering on the guest page (STARTER). */
  onlineOrdering: boolean;
  /** Guest reviews and the public reviews page (STARTER). */
  reviews: boolean;
  /** The outlet LAN hub with failover (PRO). */
  lanHub: boolean;
  /** Tally, Zoho Books, QuickBooks and Xero export files (PRO). */
  accountingIntegrations: boolean;
  /** Priority support (PRO). */
  prioritySupport: boolean;
  /** Franchise and HQ tools (ENTERPRISE). */
  franchise: boolean;
}

export class SubscriptionPlanDto {
  id: string;
  /** `FREE` | `STARTER` | `GROWTH` | `PRO` | `ENTERPRISE` (a version: `PRO_V3`). */
  name: string;
  /** `free` | `starter` | `growth` | `pro` | `enterprise` (a version: `pro-v3`). */
  slug: string;
  /** The tier this plan grants (plans v2 ladder, lowest first). */
  @ApiProperty({ enum: ['FREE', 'STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'] })
  tier: 'FREE' | 'STARTER' | 'GROWTH' | 'PRO' | 'ENTERPRISE';
  displayName: string;
  description: string | null;
  /** Decimal as a string with two places (`"2499.00"`), in `currency`. */
  priceMonthly: string;
  /**
   * The yearly checkout price. null while yearly billing isn't on sale (D10,
   * `YEARLY_BILLING_ENABLED`) or the plan has none.
   */
  priceYearly: string | null;
  /**
   * The published yearly price, for display only ("₹249/mo billed yearly"):
   * shown even while yearly checkout is closed. Never a checkout amount.
   */
  listPriceYearly: string | null;
  /**
   * No self-serve price: the card says "Contact us" (Enterprise). A paid
   * tier whose monthly price is zero.
   */
  contactSales: boolean;
  /** ISO 4217. */
  currency: string;
  /**
   * True when checkout can sell this plan (it has a payment product). False
   * for the plans v2 paid plans until their gateway products exist: the page
   * says upgrades open soon.
   */
  purchasable: boolean;
  /** Per business. null = unlimited, 0 = not included. */
  maxTeamMembers: number | null;
  /** Paired devices per business (pricing v3). null = unlimited. */
  maxDevices: number | null;
  /** Campaign emails per business-local month. null = unlimited, 0 = none. */
  campaignEmailsPerPeriod: number | null;
  /** Bills per business and business-local calendar month. null = unlimited. */
  maxOrdersPerMonth: number | null;
  /**
   * Assistant messages per business-local month (BE-AI-05), for the plan
   * cards. null = unlimited, 0 = not included.
   */
  aiMessagesPerPeriod: number | null;
  /** The same allowance for the whole app-side trial on this plan. */
  aiTrialMessages: number | null;
  features: PlanFeaturesDto;
  sortOrder: number;
}

/**
 * The app-side trial an eligible owner gets on their first business
 * (`BILLING_TRIAL_DAYS`, `BILLING_TRIAL_PLAN_SLUG`). Eligibility is per owner
 * and decided at business creation; this only says what the trial is.
 */
export class SubscriptionPlansTrialDto {
  /** Trial length in whole days. */
  @ApiProperty({ type: 'integer', minimum: 1 })
  days: number;
  /** Slug of the plan the trial runs on; always one of `plans[].slug`. */
  planSlug: string;
}

/** `GET /subscription/plans`: public, active plans in display order. */
export class SubscriptionPlansResponseDto {
  plans: SubscriptionPlanDto[];
  /**
   * Prices exclude GST (`BILLING_PRICES_TAX_EXCLUSIVE`, default true since
   * plans v2): show "₹1,199 + 18% GST".
   */
  pricesTaxExclusive: boolean;
  gstRatePercent: number;
  /**
   * The trial new owners get, or null when trials are off: the trial plan
   * (`BILLING_TRIAL_PLAN_SLUG`) is not a public, active plan.
   */
  trial: SubscriptionPlansTrialDto | null;
}
