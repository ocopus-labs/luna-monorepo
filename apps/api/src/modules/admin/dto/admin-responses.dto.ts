/**
 * Response shapes of the admin console's read routes (platform-admin brief
 * §15.1), so the web's typed client has them. Money from orders/payments is
 * a decimal string per currency; platform billing money is integer paise.
 * Emails of members and payers are masked by the server where noted; owner
 * and user emails in the user/business lists are account data, not
 * end-customer PII.
 */

import { ApiProperty } from '@nestjs/swagger';

// ── Overview (pa01) ──────────────────────────────────────────────────────

export class AdminOverviewFiguresDto {
  /** Σ monthly recurring amount of paying (active/past due) Dodo rows, INR, ex-GST, paise. */
  mrrPaise: number;
  payingBusinesses: number;
  activeTrials: number;
  pastDue: number;
  onHold: number;
  /** MRR of past-due rows (still counted in MRR, shown as at risk). */
  atRiskMrrPaise: number;
  activeBusinesses: number;
  webhooksNeedingAttention: number;
}

export class AdminAttentionItemDto {
  /** on_hold | past_due_ending | webhook | billing_drift */
  kind: string;
  id: string;
  label: string;
  businessId: string | null;
  businessName: string | null;
  at: Date | null;
  /** Subscription id (billing items) or webhook id. */
  targetId: string;
}

export class AdminRecentBusinessDto {
  id: string;
  name: string;
  /** Cloudinary URL of the business logo, or null. */
  logo: string | null;
  type: string;
  status: string;
  createdAt: Date;
}

export class AdminRecentUserDto {
  id: string;
  name: string | null;
  email: string;
  createdAt: Date;
}

export class AdminOverviewDto {
  asOf: Date;
  figures: AdminOverviewFiguresDto;
  attention: AdminAttentionItemDto[];
  recentBusinesses: AdminRecentBusinessDto[];
  recentUsers: AdminRecentUserDto[];
}

// ── Businesses (pa02, pa03) ──────────────────────────────────────────────

export class AdminBillingSummaryDto {
  plan: string;
  slug: string;
  /** trialing | active | past_due | on_hold | cancel_scheduled */
  status: string;
  source: string;
}

export class AdminPersonRefDto {
  id: string;
  name: string | null;
  email: string;
}

export class AdminBusinessCountsDto {
  orders: number;
  businessUsers: number;
  tables: number;
}

export class AdminBusinessRowDto {
  id: string;
  name: string;
  /** Cloudinary URL of the business logo, or null. */
  logo: string | null;
  slug: string;
  type: string;
  status: string;
  createdAt: Date;
  owner: AdminPersonRefDto | null;
  billing: AdminBillingSummaryDto;
  _count: AdminBusinessCountsDto;
}

export class AdminBusinessListDto {
  data: AdminBusinessRowDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Snapshot this page was read at; send it back as `asOf` for the next page. */
  asOf: Date;
}

export class AdminBusinessMemberDto {
  id: string;
  role: string;
  status: string;
  createdAt: Date;
  /** Email masked (BE-PA-21). */
  user: AdminPersonRefDto | null;
}

export class AdminBusinessSubscriptionRefDto {
  id: string;
  status: string;
  source: string;
  plan: AdminSubscriptionPlanMiniDto;
  currentPeriodEnd: Date | null;
  trialEnd: Date | null;
  compUntil: Date | null;
  cancelAtPeriodEnd: boolean;
  hasDodoSubscription: boolean;
  createdAt: Date;
  endedAt: Date | null;
}

export class AdminSubscriptionPlanMiniDto {
  id: string;
  slug: string;
  displayName: string;
}

export class AdminMoneyByCurrencyDto {
  currency: string;
  /** Decimal string ("1250.00"). */
  amount: string;
}

export class AdminBusinessDetailCountsDto {
  orders: number;
  payments: number;
  tables: number;
  menuItems: number;
  inventoryItems: number;
  expenses: number;
  businessUsers: number;
}

export class AdminRecentOrderDto {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  currency: string;
  createdAt: Date;
}

export class AdminBusinessDetailDto {
  id: string;
  name: string;
  /** Cloudinary URL of the business logo, or null. */
  logo: string | null;
  slug: string;
  type: string;
  status: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
  featureGraceExpiresAt: Date | null;
  /** While in the future: no audit purge and no offboarding (compliance PR-3/PR-4). */
  legalHoldUntil: Date | null;
  owner: AdminPersonRefDto | null;
  businessUsers: AdminBusinessMemberDto[];
  subscriptions: AdminBusinessSubscriptionRefDto[];
  liveSubscriptionId: string | null;
  recentOrders: AdminRecentOrderDto[];
  completedPayments: AdminMoneyByCurrencyDto[];
  _count: AdminBusinessDetailCountsDto;
}

export class AdminBusinessDetailResponseDto {
  business: AdminBusinessDetailDto;
}

export class AdminMaskedCustomerDto {
  /** "P." */
  initial: string | null;
  /** "•••• 3210" */
  phoneMasked: string | null;
  hasEmail: boolean;
  hasDeliveryAddress: boolean;
}

export class AdminOrderPaymentRefDto {
  id: string;
  amount: string;
  method: string;
  status: string;
}

export class AdminBusinessOrderDto {
  id: string;
  orderNumber: string;
  status: string;
  paymentStatus: string;
  orderType: string | null;
  orderChannel: string | null;
  currency: string;
  /** Decimal string; null when the order has no total yet. */
  total: string | null;
  createdAt: Date;
  customer: AdminMaskedCustomerDto;
  payments: AdminOrderPaymentRefDto[];
}

export class AdminBusinessOrderListDto {
  data: AdminBusinessOrderDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Snapshot this page was read at; send it back as `asOf` for the next page. */
  asOf: Date;
}

export class AdminPaymentOrderRefDto {
  orderNumber: string;
  status: string;
}

export class AdminBusinessPaymentDto {
  id: string;
  paymentNumber: string;
  orderNumber: string;
  amount: string;
  currency: string;
  method: string;
  status: string;
  gatewayType: string | null;
  processedAt: Date | null;
  createdAt: Date;
  order: AdminPaymentOrderRefDto | null;
}

export class AdminBusinessPaymentListDto {
  data: AdminBusinessPaymentDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Snapshot this page was read at; send it back as `asOf` for the next page. */
  asOf: Date;
}

export class AdminTenantAuditRowDto {
  id: string;
  action: string;
  resource: string;
  resourceId: string | null;
  createdAt: Date;
  ipAddress: string | null;
  details: Record<string, unknown> | null;
  /** Email masked. */
  user: AdminPersonRefDto | null;
}

export class AdminTenantAuditListDto {
  data: AdminTenantAuditRowDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Snapshot this page was read at; send it back as `asOf` for the next page. */
  asOf: Date;
}

// ── Users (pa04, pa05) ───────────────────────────────────────────────────

export class AdminUserCountsDto {
  businessUsers: number;
  ownedRestaurants: number;
  orders: number;
}

export class AdminUserRowDto {
  id: string;
  name: string | null;
  email: string;
  emailVerified: boolean;
  image: string | null;
  role: string | null;
  banned: boolean | null;
  twoFactorEnabled: boolean | null;
  createdAt: Date;
  updatedAt: Date;
  _count: AdminUserCountsDto;
}

export class AdminUserListDto {
  data: AdminUserRowDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Snapshot this page was read at; send it back as `asOf` for the next page. */
  asOf: Date;
}

export class AdminUserBusinessRefDto {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
}

export class AdminUserMembershipDto {
  role: string;
  status: string;
  business: AdminUserBusinessRefDto;
  /** @deprecated Same as `business`; kept until FND-3. */
  @ApiProperty({ deprecated: true, type: () => AdminUserBusinessRefDto })
  restaurant: AdminUserBusinessRefDto;
}

export class AdminOwnedBusinessDto extends AdminUserBusinessRefDto {
  /** Cloudinary URL of the business logo, or null. */
  logo: string | null;
  createdAt: Date;
  billing: AdminBillingSummaryDto;
}

export class AdminUserDetailCountsDto {
  orders: number;
  sessions: number;
  businessUsers: number;
  ownedRestaurants: number;
}

export class AdminUserDetailDto {
  id: string;
  name: string | null;
  email: string;
  emailVerified: boolean;
  image: string | null;
  role: string | null;
  banned: boolean | null;
  banReason: string | null;
  banExpires: Date | null;
  twoFactorEnabled: boolean | null;
  deletionRequestedAt: Date | null;
  /** When the retention cron anonymised the account (compliance PR-1). */
  anonymizedAt: Date | null;
  /** The last erasure attempt failed or a step is pending, and when. */
  deletionFailedAt: Date | null;
  /** A stable code (`DB_P2003`, `AVATAR_DELETE_FAILED`, `ACCOUNT_OWNS_BUSINESSES`, …), never a message. */
  deletionFailure: string | null;
  createdAt: Date;
  updatedAt: Date;
  authMethods: string[];
  lastLogin: Date | null;
  businessUsers: AdminUserMembershipDto[];
  ownedRestaurants: AdminOwnedBusinessDto[];
  paidSubscriptions: number;
  _count: AdminUserDetailCountsDto;
}

export class AdminUserDetailResponseDto {
  user: AdminUserDetailDto;
}

export class AdminUserSessionDto {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  /** Set on a support session. */
  impersonatedBy: string | null;
}

// ── Plans (pa08, pa09) ───────────────────────────────────────────────────

export class AdminPlanVersionRefDto {
  id: string;
  slug: string;
  displayName: string;
  version: number;
}

export class AdminPlanDto {
  id: string;
  name: string;
  slug: string;
  displayName: string;
  description: string | null;
  /** Rupees, decimal string ("2499.00"). */
  priceMonthly: string;
  priceYearly: string | null;
  currency: string;
  dodoProductId: string | null;
  /** -1 = unlimited, 0 = not included. */
  maxTeamMembers: number;
  maxOrdersPerMonth: number;
  /** Assistant messages per month; -1 = unlimited, 0 = none (BE-AI-05). */
  aiMessagesPerPeriod: number;
  /** Assistant messages for the whole trial. */
  aiTrialMessages: number;
  /** Paired devices per business; -1 = unlimited (pricing v3, frozen, D22). */
  maxDevices: number;
  /** Campaign emails per business-local month; -1 = unlimited, 0 = none. */
  campaignEmailsPerPeriod: number;
  /** Message credits (paise) per month once the credit ledger ships. */
  includedCreditsPaise: number;
  isPublic: boolean;
  sortOrder: number;
  /** active | archived */
  status: string;
  version: number;
  supersedesPlanId: string | null;
  liveSubscribers: number;
  scheduledSubscribers: number;
  /** D22: price, product and limits can't be edited. */
  frozen: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export class AdminPlanListDto {
  plans: AdminPlanDto[];
}

export class AdminPlanDetailDto extends AdminPlanDto {
  trialingSubscribers: number;
  totalSubscribers: number;
  frozenFields: string[];
  supersedes: AdminPlanVersionRefDto | null;
  supersededBy: AdminPlanVersionRefDto | null;
}

export class AdminPlanDetailResponseDto {
  plan: AdminPlanDetailDto;
}

export class AdminPlanMutationResponseDto {
  message: string;
  plan: AdminPlanDetailDto;
}

// ── Webhooks (pa13, pa14) ────────────────────────────────────────────────

export class AdminWebhookRowDto {
  id: string;
  provider: string;
  eventType: string;
  eventId: string;
  /** processing | processed | ignored | stale | failed | needs_attention */
  status: string;
  attempts: number;
  processedAt: Date | null;
  errorMessage: string | null;
  businessId: string | null;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true, type: String, nullable: true })
  restaurantId: string | null;
  businessName: string | null;
  dodoSubscriptionId: string | null;
  nextAttemptAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export class AdminWebhookListDto {
  data: AdminWebhookRowDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Snapshot this page was read at; send it back as `asOf` for the next page. */
  asOf: Date;
  /** Failed + needs-attention events platform-wide. */
  needsAttention: number;
}

export class AdminWebhookSubscriptionRefDto {
  id: string;
  status: string;
  source: string;
  businessId: string;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true })
  restaurantId: string;
  plan: AdminSubscriptionPlanSlugDto;
}

export class AdminSubscriptionPlanSlugDto {
  slug: string;
  displayName: string;
}

export class AdminWebhookDetailDto extends AdminWebhookRowDto {
  /** Redacted of customer contact, card, address and tax details. */
  payload: Record<string, unknown>;
  eventTimestamp: Date | null;
  subscription: AdminWebhookSubscriptionRefDto | null;
}

export class AdminWebhookDetailResponseDto {
  event: AdminWebhookDetailDto;
}

export class AdminWebhookRetryResultDto {
  id: string;
  eventType: string;
  status: string;
  attempts: number;
  errorMessage: string | null;
  processedAt: Date | null;
  updatedAt: Date;
}

export class AdminWebhookRetryResponseDto {
  message: string;
  event: AdminWebhookRetryResultDto | null;
}

// ── Common mutation answers ──────────────────────────────────────────────

export class AdminMessageDto {
  message: string;
}
