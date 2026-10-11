/**
 * pa06/pa07: admin subscriptions by business, read-only in phase A. Money is
 * integer paise; payer emails and GSTINs are masked.
 */
import { ApiProperty } from '@nestjs/swagger';

export class AdminSubscriptionPlanRefDto {
  id: string;
  slug: string;
  displayName: string;
}

export class AdminSubscriptionRowDto {
  id: string;
  /** null = an account-era row whose payer owns no business ("Needs a business"). */
  businessId: string | null;
  businessName: string | null;
  businessType: string | null;
  payerId: string;
  /** Masked (`ra•••@example.com`). */
  payerEmailMasked: string | null;
  plan: AdminSubscriptionPlanRefDto;
  status: string;
  /** free | trial | dodo | comp | admin */
  source: string;
  /** Monthly-normalised recurring amount, ex-GST; 0 unless paying. */
  mrrPaise: number;
  currency: string;
  currentPeriodEnd: Date | null;
  trialEnd: Date | null;
  compUntil: Date | null;
  pastDueEndsAt: Date | null;
  cancelAtPeriodEnd: boolean;
  dodoSubscriptionId: string | null;
  needsBusiness: boolean;
  createdAt: Date;
}

export class AdminSubscriptionListResponseDto {
  data: AdminSubscriptionRowDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Snapshot this page was read at; send it back as `asOf` for the next page. */
  asOf: Date;
}

export class AdminSubscriptionBillingDetailsDto {
  legalName: string | null;
  /** First two and last characters only. */
  gstinMasked: string | null;
  stateCode: string | null;
  pincode: string | null;
}

export class AdminSubscriptionDetailDto extends AdminSubscriptionRowDto {
  billingDetails: AdminSubscriptionBillingDetailsDto;
}

export class AdminSubscriptionTimelineItemDto {
  at: Date;
  @ApiProperty({ enum: ['mrr', 'webhook', 'payment', 'admin'] })
  kind: 'mrr' | 'webhook' | 'payment' | 'admin';
  id: string;
  /** MRR kind, webhook event type, payment status or admin action. */
  label: string;
  status?: string;
  error?: string | null;
  mrrBeforePaise?: number;
  mrrAfterPaise?: number;
  amountPaise?: number;
  taxPaise?: number;
  refundedPaise?: number;
  /** A Dodo invoice exists (the link itself is not shown to admins, D19). */
  hasInvoice?: boolean;
  actorUserId?: string | null;
  reason?: string | null;
}

export class AdminSubscriptionDetailResponseDto {
  subscription: AdminSubscriptionDetailDto;
  /** Newest first, at most 100 items. */
  timeline: AdminSubscriptionTimelineItemDto[];
}
