/**
 * Per-business billing (platform-admin brief §12.1). Money is integer paise
 * (`*Paise`), INR at launch. Limits: `null` = unlimited, `0` = not included.
 * Dates are ISO instants; the web formats them in Asia/Kolkata.
 */
import { ApiProperty } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { FeatureTier } from '@ocopus/domain';
import { PlatformInvoiceSummaryDto } from 'src/modules/platform-invoice';

export const ENTITLEMENT_KINDS = [
  'paid',
  'comp',
  'trial',
  'grace',
  'free',
] as const;
export const BILLING_STATUSES = [
  'none',
  'trialing',
  'active',
  'past_due',
  'on_hold',
  'canceled',
  'expired',
  'failed',
] as const;
export const BILLING_SOURCES = [
  'none',
  'free',
  'trial',
  'dodo',
  'comp',
  'admin',
] as const;
export const TRIAL_INELIGIBLE_REASONS = [
  'trial_used',
  'gstin_used',
  'unverified_new_account',
] as const;

export class BillingPlanRefDto {
  /** null only when the database has no Free plan row (built-in limits). */
  id: string | null;
  slug: string;
  displayName: string;
  /** null = unlimited. */
  maxTeamMembers: number | null;
  /** Bills per business-local calendar month. null = unlimited. */
  maxOrdersPerMonth: number | null;
  /** Assistant messages per business-local month. null = unlimited, 0 = none. */
  aiMessagesPerPeriod: number | null;
}

export class BusinessBillingStateDto {
  businessId: string;
  subscriptionId: string | null;
  /** The plan the business may use now. */
  plan: BillingPlanRefDto;
  /** The plan the row is for (differs from `plan` once it has lapsed). */
  billedPlan: BillingPlanRefDto;
  @ApiProperty({ enum: ['FREE', 'STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'] })
  tier: FeatureTier;
  @ApiProperty({ enum: ENTITLEMENT_KINDS })
  entitled: (typeof ENTITLEMENT_KINDS)[number];
  @ApiProperty({ enum: BILLING_STATUSES })
  status: (typeof BILLING_STATUSES)[number];
  @ApiProperty({ enum: BILLING_SOURCES })
  source: (typeof BILLING_SOURCES)[number];
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** A scheduled downgrade. */
  pendingPlan: BillingPlanRefDto | null;
  pendingPlanEffectiveAt: Date | null;
  trialEndsAt: Date | null;
  compUntil: Date | null;
  pastDueEndsAt: Date | null;
  /** Read-only window for extras after a downgrade, on hold or trial end. */
  graceExpiresAt: Date | null;
  /** Ex-GST recurring amount per month, in paise; null when not paying. */
  recurringAmountPaise: number | null;
  currency: string;
  /** A Dodo customer exists, so the billing portal can open. */
  hasBillingAccount: boolean;
  /** A Dodo subscription backs this row. */
  hasPaidSubscription: boolean;
  /** The caller may change the plan (owner); managers read only. */
  canManage: boolean;
  /** Who to ask, for read-only viewers ("Ask <owner> to change the plan"). */
  ownerName: string | null;
  /** Why this business started on Free instead of the trial, if it did. */
  @ApiProperty({ enum: TRIAL_INELIGIBLE_REASONS, nullable: true })
  trialIneligibleReason: (typeof TRIAL_INELIGIBLE_REASONS)[number] | null;
  /** `DODO_MERCHANT_OF_RECORD=false`: we owe our own GST invoices. */
  ownInvoicesRequired: boolean;
}

export class BusinessBillingStateResponseDto {
  subscription: BusinessBillingStateDto;
}

export class BusinessUsageItemDto {
  @ApiProperty({ enum: ['teamMembers', 'ordersPerMonth'] })
  metric: 'teamMembers' | 'ordersPerMonth';
  used: number;
  /** null = unlimited, 0 = not included. */
  limit: number | null;
}

export class BusinessUsageResponseDto {
  /** Business-local calendar month (IST when unset), `[periodStart, periodEnd)`. */
  periodStart: Date;
  periodEnd: Date;
  usage: BusinessUsageItemDto[];
}

export class BillingInvoiceDto {
  id: string;
  @ApiProperty({ enum: ['succeeded', 'failed'] })
  status: 'succeeded' | 'failed';
  paidAt: Date | null;
  createdAt: Date;
  /** Charged, including GST, in paise. */
  amountPaise: number;
  taxPaise: number;
  refundedPaise: number;
  currency: string;
  /**
   * Who issued the GST invoice: `dodo` while Dodo is merchant of record
   * (its `invoiceUrl`), `ocopus` for ours (`document`, BE-INV-09).
   */
  @ApiProperty({ enum: ['dodo', 'ocopus'] })
  issuer: 'dodo' | 'ocopus';
  /** Dodo's invoice (Dodo issues the GST invoice, D11). Null on ours. */
  invoiceUrl: string | null;
  /** Our tax invoice for this payment; the PDF is `…/invoices/:id/pdf`. */
  document: PlatformInvoiceSummaryDto | null;
  /** Our credit notes against it (refunds), oldest first. */
  creditNotes: PlatformInvoiceSummaryDto[];
}

export class BillingInvoicesResponseDto {
  invoices: BillingInvoiceDto[];
  nextCursor: string | null;
}

export class BillingDetailsDto {
  legalName: string | null;
  gstin: string | null;
  /** GST state code, two digits (e.g. `27` Maharashtra). */
  stateCode: string | null;
  /** Street address, line 1 (required with a GSTIN). */
  addressLine1: string | null;
  city: string | null;
  pincode: string | null;
  /** True when nothing is saved yet and these come from the business's tax settings and address. */
  prefilled: boolean;
}

export class BillingDetailsResponseDto {
  details: BillingDetailsDto;
}

/**
 * BE-INV-12: the state is required; a GSTIN is optional (B2C), and with one
 * the state must be the GSTIN's and the address (line 1, city) is required.
 * Changes apply to future invoices only.
 */
export class UpdateBillingDetailsDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  legalName?: string | null;

  /** Optional; validated (format, state code, checksum). Blank clears it. */
  @IsOptional()
  @IsString()
  @MaxLength(15)
  gstin?: string | null;

  @IsString()
  @Matches(/^\d{2}$/, {
    message: 'stateCode must be a two-digit GST state code',
  })
  stateCode: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  addressLine1?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string | null;

  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d{5}$/, { message: 'pincode must be six digits' })
  pincode?: string | null;
}

export class BusinessPlanSlugDto {
  @IsString()
  @MaxLength(64)
  planSlug: string;
}

export class BusinessCheckoutResponseDto {
  /** Hosted checkout; send the browser there. */
  checkoutUrl: string;
}

export class ChangePlanResultDto {
  /** `changed`: an upgrade Dodo is applying now; `scheduled`: a downgrade at `effectiveAt`. */
  @ApiProperty({ enum: ['changed', 'scheduled'] })
  status: 'changed' | 'scheduled';
  effectiveAt: Date | null;
}

export class BillingActionResultDto {
  cancelAtPeriodEnd: boolean;
}

export class BusinessPortalResponseDto {
  url: string;
}

// ── Account list (pa21) ────────────────────────────────────────────────

export class AccountBillingRowDto {
  businessId: string;
  name: string;
  /** Business type (route segment and icon). */
  type: string;
  slug: string;
  plan: BillingPlanRefDto;
  @ApiProperty({ enum: ENTITLEMENT_KINDS })
  entitled: (typeof ENTITLEMENT_KINDS)[number];
  @ApiProperty({ enum: BILLING_STATUSES })
  status: (typeof BILLING_STATUSES)[number];
  @ApiProperty({ enum: BILLING_SOURCES })
  source: (typeof BILLING_SOURCES)[number];
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  trialEndsAt: Date | null;
  compUntil: Date | null;
  pastDueEndsAt: Date | null;
  pendingPlan: BillingPlanRefDto | null;
  /** When the scheduled downgrade takes effect. */
  pendingPlanEffectiveAt: Date | null;
  /** What this business pays per month, ex-GST, in paise; 0 on Free, trial and comp. */
  monthlyPaise: number;
  currency: string;
  /** This business holds the account-era Dodo subscription (migration). */
  holdsMigratedPlan: boolean;
}

export class AccountTrialDto {
  /** The owner has had their one trial. */
  used: boolean;
  /** Where it was used. */
  businessId: string | null;
  businessName: string | null;
  endsAt: Date | null;
  /** True once it has ended (or converted). */
  ended: boolean;
  /** A new business would start the trial. */
  available: boolean;
  @ApiProperty({ enum: TRIAL_INELIGIBLE_REASONS, nullable: true })
  reason: (typeof TRIAL_INELIGIBLE_REASONS)[number] | null;
  trialDays: number;
  trialPlanName: string | null;
}

export class AccountMigrationNoticeDto {
  primaryBusinessId: string;
  primaryBusinessName: string;
  planName: string;
  compUntil: Date;
  compBusinesses: number;
  /** "Move this plan to…" is still possible (once, before `compUntil`). */
  canMove: boolean;
}

export class AccountBillingResponseDto {
  businesses: AccountBillingRowDto[];
  trial: AccountTrialDto;
  migration: AccountMigrationNoticeDto | null;
}

export class MovePlanDto {
  @IsString()
  toBusinessId: string;
}

export class MovePlanResponseDto {
  primaryBusinessId: string;
}
