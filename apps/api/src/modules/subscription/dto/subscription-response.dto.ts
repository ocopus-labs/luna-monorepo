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
  /** null = unlimited, 0 = not included. */
  maxLocations: number | null;
  /** Per business. null = unlimited, 0 = not included. */
  maxTeamMembers: number | null;
  /** Per calendar month, across the owner's businesses. null = unlimited. */
  maxOrdersPerMonth: number | null;
  features: PlanFeaturesDto;
  sortOrder: number;
}

/** `GET /subscription/plans`: public, active plans in display order. */
export class SubscriptionPlansResponseDto {
  plans: SubscriptionPlanDto[];
}

export class SubscriptionDto {
  id: string;
  /** `active` | `trialing` | `past_due` (payment failed, still on the plan). */
  status: string;
  plan: SubscriptionPlanDto;
  /** Billing period (the provider's anniversary dates). */
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  /** True when the plan ends at `currentPeriodEnd` (`POST /resume` undoes it). */
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  trialStart: Date | null;
  trialEnd: Date | null;
}

export class MySubscriptionDto extends SubscriptionDto {
  /** True once a billing account exists, so `POST /portal` can open. */
  hasBillingAccount: boolean;
}

/** `GET /subscription/me`. New users get a FREE subscription on first read. */
export class MySubscriptionResponseDto {
  subscription: MySubscriptionDto;
}

/** `GET /subscription/business/:businessId`: the owner's subscription. */
export class BusinessOwnerSubscriptionResponseDto {
  /** null = the owner has no active subscription (FREE rules apply). */
  subscription: SubscriptionDto | null;
}

/**
 * Usage against the plan, for the calendar month (`periodStart`..`periodEnd`).
 * That window is not the billing period: usage resets on the 1st.
 */
export class UsageStatsDto {
  ordersThisMonth: number;
  /** null = unlimited, 0 = not included. */
  orderLimit: number | null;
  /** Businesses the user owns. */
  locationsCount: number;
  /** null = unlimited, 0 = not included. */
  locationLimit: number | null;
  /** Members across every business the user owns. */
  teamMembersCount: number;
  /**
   * Members in the user's largest business. Compare this, not
   * `teamMembersCount`, with `teamMemberLimit`: the limit is per business.
   */
  largestTeamSize: number;
  /** Per business. null = unlimited, 0 = not included. */
  teamMemberLimit: number | null;
  periodStart: Date;
  periodEnd: Date;
}

/** `GET /subscription/usage`. */
export class UsageResponseDto {
  usage: UsageStatsDto;
}

/** `POST /subscription/checkout`. */
export class CheckoutResponseDto {
  /** Hosted checkout page; send the browser there. */
  checkoutUrl: string;
}

/** `POST /subscription/change-plan`. */
export class ChangePlanResponseDto {
  message: string;
  /** Present when the change needs a checkout (no paid subscription yet). */
  checkoutUrl?: string;
}

/** `POST /subscription/cancel` and `POST /subscription/resume`. */
export class SubscriptionActionResponseDto {
  message: string;
  success: boolean;
  /** The state after the action. */
  cancelAtPeriodEnd: boolean;
}

/** `POST /subscription/portal`. */
export class BillingPortalResponseDto {
  /** Provider customer portal (invoices, payment method). */
  url: string;
}
