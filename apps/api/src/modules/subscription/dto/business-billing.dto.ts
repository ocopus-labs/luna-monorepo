/**
 * Per-business billing (platform-admin brief §12.1). Money is integer paise
 * (`*Paise`), INR at launch. Limits: `null` = unlimited, `0` = not included.
 * Dates are ISO instants; the web formats them in Asia/Kolkata.
 */
import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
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
  'razorpay',
  'comp',
  'admin',
] as const;
export const BILLING_GATEWAYS = ['dodo', 'razorpay'] as const;
export const CHECKOUT_GATEWAYS = ['dodo', 'razorpay', 'fake'] as const;
export const BILLING_INTERVALS = ['month', 'year'] as const;
export const RZP_CHECKOUT_STATES = [
  'awaiting_payment',
  'confirming',
  'authorized',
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
  /** Paired shared devices (pricing v3). null = unlimited. */
  maxDevices: number | null;
  /** Campaign emails per business-local month. null = unlimited, 0 = none. */
  campaignEmailsPerPeriod: number | null;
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
  /**
   * Live per-business feature grants (pricing v3 §2.2): registry slugs and
   * `tier:<TIER>` slugs.
   */
  grants: string[];
  /** The tier a `tier:` grant raised `tier` to (then `plan` is its plan). */
  @ApiProperty({
    enum: ['FREE', 'STARTER', 'GROWTH', 'PRO', 'ENTERPRISE'],
    nullable: true,
  })
  grantedTier: FeatureTier | null;
  /** The earliest end among the live grants; null when none ends. */
  grantsValidUntil: Date | null;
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
  /** Dodo's hosted billing portal can open (false for Razorpay rows: there is none). */
  hasBillingAccount: boolean;
  /** A gateway subscription (Dodo or Razorpay) backs this row. */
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
  /** The gateway that bills this row (null: Free, trial, comp, admin). */
  @ApiProperty({ enum: BILLING_GATEWAYS, nullable: true })
  gateway: (typeof BILLING_GATEWAYS)[number] | null;
  /** Razorpay (AutoPay) details: the mandate and any checkout in flight. */
  razorpay: RazorpayBillingStateDto | null;
}

/** A Razorpay checkout in flight for this business (BE-RZP-05/-06). */
export class RazorpayCheckoutStateDto {
  /**
   * `awaiting_payment`: opened, not approved yet; `confirming`: the owner
   * approved, we wait for Razorpay; `authorized`: AutoPay approved for a
   * later first debit (trial conversion, D5).
   */
  @ApiProperty({ enum: RZP_CHECKOUT_STATES })
  state: (typeof RZP_CHECKOUT_STATES)[number];
  planSlug: string;
  @ApiProperty({ enum: BILLING_INTERVALS })
  interval: (typeof BILLING_INTERVALS)[number];
  /** First debit, when it is later than now (the trial end). */
  firstChargeAt: Date | null;
  startedAt: Date;
}

export class RazorpayBillingStateDto {
  /** upi | card | emandate | ... from the last debit. */
  mandateMethod: string | null;
  /** e.g. `UPI · r***@okhdfc`, `Visa ·· 4242`. Never the full VPA or card. */
  mandateMasked: string | null;
  /** Next debit (the period end) on an active AutoPay. */
  nextChargeAt: Date | null;
  checkout: RazorpayCheckoutStateDto | null;
}

export class BusinessBillingStateResponseDto {
  subscription: BusinessBillingStateDto;
}

export class BusinessUsageItemDto {
  @ApiProperty({ enum: ['teamMembers', 'ordersPerMonth', 'devices'] })
  metric: 'teamMembers' | 'ordersPerMonth' | 'devices';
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

export class BusinessCheckoutDto extends BusinessPlanSlugDto {
  /** Default `month`. `year` only while yearly billing is open. */
  @ApiProperty({ enum: BILLING_INTERVALS, required: false })
  @IsOptional()
  @IsIn(BILLING_INTERVALS)
  interval?: (typeof BILLING_INTERVALS)[number];
}

export class RazorpayPrefillDto {
  name: string;
  email: string;
}

/** The fake gateway's pre-signed approval (BILLING_GATEWAY=fake only). */
export class FakeCheckoutAuthorizationDto {
  paymentId: string;
  signature: string;
}

/**
 * What Checkout.js needs (WEB-RZP-01). Every amount is the server's: the
 * client only shows them and passes `subscriptionId` to Razorpay.
 */
export class RazorpayCheckoutSessionDto {
  /** Public key id (never the secret). */
  keyId: string;
  subscriptionId: string;
  /** Hosted authorisation page: the fallback when Checkout.js won't load. */
  shortUrl: string | null;
  prefill: RazorpayPrefillDto;
  planSlug: string;
  planName: string;
  @ApiProperty({ enum: BILLING_INTERVALS })
  interval: (typeof BILLING_INTERVALS)[number];
  /** Ex-GST plan price per interval, paise. */
  pricePaise: number;
  /** GST on it, paise. */
  taxPaise: number;
  /** What AutoPay debits per interval (price + GST), paise. */
  amountPaise: number;
  /** A later first debit (the trial end, D5); null = the first debit is now. */
  firstChargeAt: Date | null;
  /** The owner must approve before this. */
  expiresAt: Date;
  /** `BILLING_GATEWAY=fake` only: the fake modal posts this to confirm. */
  fakeAuthorization: FakeCheckoutAuthorizationDto | null;
}

export class BusinessCheckoutResponseDto {
  @ApiProperty({ enum: CHECKOUT_GATEWAYS })
  gateway: (typeof CHECKOUT_GATEWAYS)[number];
  /** Dodo: the hosted checkout; send the browser there. Null for Razorpay. */
  checkoutUrl: string | null;
  /** Razorpay (or the fake): open Checkout.js with this. */
  razorpay: RazorpayCheckoutSessionDto | null;
}

/** The Checkout.js handler response, posted back as is (BE-RZP-06). */
export class CheckoutConfirmDto {
  @IsString()
  @Matches(/^pay_[A-Za-z0-9]{6,32}$/)
  razorpayPaymentId: string;

  @IsString()
  @Matches(/^sub_[A-Za-z0-9]{6,32}$/)
  razorpaySubscriptionId: string;

  @IsString()
  @Matches(/^[0-9a-fA-F]{64}$/)
  razorpaySignature: string;
}

export class CheckoutConfirmResponseDto {
  /**
   * `confirming`: verified, waiting for Razorpay (never a state change on
   * its own); `active`: the plan is already on; `authorized`: AutoPay is
   * approved for a later first debit.
   */
  @ApiProperty({ enum: ['confirming', 'active', 'authorized'] })
  status: 'confirming' | 'active' | 'authorized';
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
