import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { BUSINESS_STATUSES, BUSINESS_TYPES } from '@ocopus/domain';
import {
  AdminCursorListQueryDto,
  AdminOffsetListQueryDto,
  SLUG_TOKEN,
} from 'src/lib/admin-list';
import {
  LIVE_STATUSES,
  SUBSCRIPTION_SOURCES,
  SUBSCRIPTION_STATUSES,
} from 'src/lib/billing';

/**
 * Per-list query DTOs for the platform-admin console (admin-tables brief).
 * Every facet is an allowlist (`@IsIn`) or a bounded token (`@Matches`);
 * every sort key is an allowlist the service maps to a Prisma `orderBy`.
 * Nothing here reaches SQL as text.
 */

const ID_TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const FLAGS = ['true', 'false'] as const;

// ── Businesses (pa02) ────────────────────────────────────────────────────

export const BUSINESS_SORT_KEYS = [
  'createdAt',
  'updatedAt',
  'name',
  'status',
  'type',
] as const;

export class AdminBusinessListQueryDto extends AdminOffsetListQueryDto {
  /** Default `createdAt` (newest first). */
  @IsOptional()
  @IsIn(BUSINESS_SORT_KEYS)
  sortBy?: (typeof BUSINESS_SORT_KEYS)[number];

  @IsOptional()
  @IsIn(BUSINESS_STATUSES)
  status?: (typeof BUSINESS_STATUSES)[number];

  @IsOptional()
  @IsIn(Object.values(BUSINESS_TYPES))
  type?: (typeof BUSINESS_TYPES)[keyof typeof BUSINESS_TYPES];

  /** Live plan slug. */
  @IsOptional()
  @Matches(/^[a-z0-9-]{1,64}$/)
  plan?: string;

  /** Live billing status. */
  @IsOptional()
  @IsIn(LIVE_STATUSES)
  billingStatus?: (typeof LIVE_STATUSES)[number];
}

// ── Users (pa04) ─────────────────────────────────────────────────────────

export const USER_SORT_KEYS = [
  'createdAt',
  'updatedAt',
  'name',
  'email',
] as const;

export class AdminUserListQueryDto extends AdminOffsetListQueryDto {
  /** Default `createdAt` (newest first). */
  @IsOptional()
  @IsIn(USER_SORT_KEYS)
  sortBy?: (typeof USER_SORT_KEYS)[number];

  @IsOptional()
  @IsIn(['user', 'super_admin'])
  role?: 'user' | 'super_admin';

  @IsOptional()
  @IsIn(FLAGS)
  banned?: 'true' | 'false';

  @IsOptional()
  @IsIn(FLAGS)
  twoFactor?: 'true' | 'false';

  @IsOptional()
  @IsIn(FLAGS)
  emailVerified?: 'true' | 'false';
}

// ── Subscriptions (pa06) ─────────────────────────────────────────────────

export const SUBSCRIPTION_SORT_KEYS = [
  'createdAt',
  'updatedAt',
  'currentPeriodEnd',
] as const;

export class AdminSubscriptionListQueryDto extends AdminOffsetListQueryDto {
  /** Default `createdAt` (newest first). */
  @IsOptional()
  @IsIn(SUBSCRIPTION_SORT_KEYS)
  sortBy?: (typeof SUBSCRIPTION_SORT_KEYS)[number];

  /** Absent = live rows only; a status shows that state, history included. */
  @IsOptional()
  @IsIn(SUBSCRIPTION_STATUSES)
  status?: (typeof SUBSCRIPTION_STATUSES)[number];

  @IsOptional()
  @Matches(ID_TOKEN)
  planId?: string;

  @IsOptional()
  @IsIn(SUBSCRIPTION_SOURCES)
  source?: (typeof SUBSCRIPTION_SOURCES)[number];

  @IsOptional()
  @Matches(ID_TOKEN)
  businessId?: string;
}

// ── Webhooks (pa13) ──────────────────────────────────────────────────────

export const WEBHOOK_PROVIDERS = ['dodo', 'razorpay', 'stripe'] as const;
export const WEBHOOK_EVENT_STATUSES = [
  'processing',
  'processed',
  'ignored',
  'stale',
  'failed',
  'needs_attention',
] as const;
export const WEBHOOK_SORT_KEYS = [
  'createdAt',
  'processedAt',
  'attempts',
] as const;

export class AdminWebhookListQueryDto extends AdminOffsetListQueryDto {
  /** Default `createdAt` (newest first). */
  @IsOptional()
  @IsIn(WEBHOOK_SORT_KEYS)
  sortBy?: (typeof WEBHOOK_SORT_KEYS)[number];

  @IsOptional()
  @IsIn(WEBHOOK_PROVIDERS)
  provider?: (typeof WEBHOOK_PROVIDERS)[number];

  @IsOptional()
  @IsIn(WEBHOOK_EVENT_STATUSES)
  status?: (typeof WEBHOOK_EVENT_STATUSES)[number];

  /** Part of an event type (`subscription.`, `payment.succeeded`). */
  @IsOptional()
  @Matches(SLUG_TOKEN)
  eventType?: string;

  @IsOptional()
  @Matches(ID_TOKEN)
  businessId?: string;
}

// ── Platform audit (pa15) ────────────────────────────────────────────────

export class PlatformAuditListQueryDto extends AdminCursorListQueryDto {
  @IsOptional()
  @Matches(ID_TOKEN)
  actor?: string;

  /** Prefix (`admin.billing`); `admin.read` shows the read rows. */
  @IsOptional()
  @Matches(/^[a-z0-9_.]{1,80}$/)
  action?: string;

  @IsOptional()
  @Matches(/^[a-z0-9_]{1,40}$/)
  targetType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(ID_TOKEN)
  target?: string;

  @IsOptional()
  @Matches(ID_TOKEN)
  businessId?: string;
}

// ── Business detail tabs (pa03) ──────────────────────────────────────────

export class AdminBusinessTabQueryDto extends AdminOffsetListQueryDto {
  /** Orders tab only: one order status. */
  @IsOptional()
  @Matches(/^[a-z_]{1,32}$/)
  status?: string;
}
