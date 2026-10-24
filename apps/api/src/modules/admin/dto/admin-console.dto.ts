/**
 * Admin console phase B (platform-admin brief §8, §9, §10, §12.2): request
 * and response shapes for admin billing actions, step-up, impersonation,
 * reveals, plan versions and the platform audit. Every body is a class DTO
 * (whitelisted by the controller's ValidationPipe); every mutation carries a
 * reason.
 */

import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

// ── Admin billing actions (pa07, §4 step 15) ──────────────────────────────

export class AdminCancelSubscriptionDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  /** `period_end` (default) or `immediate` (Free from now). */
  @IsOptional()
  @IsIn(['period_end', 'immediate'])
  mode?: 'period_end' | 'immediate';
}

export class AdminChangePlanDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  @IsString()
  @MaxLength(80)
  planSlug: string;
}

export class AdminExtendTrialDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  @IsInt()
  @Min(1)
  @Max(16)
  days: number;
}

export class AdminCompDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  @IsString()
  @MaxLength(80)
  planSlug: string;

  /** End of the complimentary period (future, at most a year away). */
  @Type(() => Date)
  @IsDate()
  until: Date;
}

// ── Feature grants (pricing v3 §2.2) ──────────────────────────────────────

export class AdminCreateFeatureGrantDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  /**
   * A registry feature slug (`attendance`) or a whole paid tier
   * (`tier:PRO`: the tier and its limits while the grant lasts).
   */
  @IsString()
  @MaxLength(80)
  slug: string;

  @IsIn(['grandfather', 'comp', 'addon'])
  source: 'grandfather' | 'comp' | 'addon';

  /**
   * When the grant ends (future, at most two years away). Omit only for an
   * `addon`, which ends with its billing.
   */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  expiresAt?: Date;
}

export class AdminRevokeFeatureGrantDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class AdminFeatureGrantDto {
  id: string;
  /** A registry slug or `tier:<TIER>`. */
  slug: string;
  /** grandfather | comp | addon */
  source: string;
  expiresAt: Date | null;
  createdBy: string | null;
  createdAt: Date;
  endedAt: Date | null;
  /** revoked | expired */
  endReason: string | null;
  /** Counts now: not ended and not past `expiresAt`. */
  live: boolean;
}

export class AdminFeatureGrantListDto {
  grants: AdminFeatureGrantDto[];
}

export class AdminBillingActionResultDto {
  /** What happened: `changed`, `scheduled`, `canceled`, `cancel_scheduled`, `trial_extended`, `comped`. */
  result: string;
  effectiveAt?: Date | null;
  trialEndsAt?: Date | null;
  compUntil?: Date | null;
  /** The live row after the action (a comp opens a new one). */
  subscriptionId?: string | null;
}

// ── Step-up (D15) ──────────────────────────────────────────────────────────

export class StepUpDto {
  /** A 6-digit authenticator code or a backup code. */
  @IsString()
  @MinLength(6)
  @MaxLength(32)
  code: string;
}

export class StepUpStatusDto {
  /** Stepped up within the last 15 minutes. */
  verified: boolean;
  verifiedAt: Date | null;
  expiresAt: Date | null;
  twoFactorEnabled: boolean;
  /** Whether /admin requires 2FA here (always in production). */
  twoFactorRequired: boolean;
}

// ── Impersonation (pa19, D16) ──────────────────────────────────────────────

export class StartImpersonationDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  /** `read` (default) or `write` (needs step-up). */
  @IsOptional()
  @IsIn(['read', 'write'])
  mode?: 'read' | 'write';

  /** 5 to 60 minutes; default 30. */
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(60)
  durationMinutes?: number;
}

export class StartImpersonationResponseDto {
  success: boolean;
  impersonationId: string;
  mode: 'read' | 'write';
  expiresAt: Date;
  targetUser: AdminImpersonationTargetDto;
}

export class AdminImpersonationTargetDto {
  id: string;
  name: string | null;
}

export class StopImpersonationResponseDto {
  success: boolean;
  /** False when the admin's own session couldn't be restored: sign in again. */
  restored: boolean;
}

export class SupportAccessEntryDto {
  id: string;
  /** First name of the support agent. */
  supportAgent: string | null;
  startedAt: Date;
  expiresAt: Date;
  endedAt: Date | null;
  mode: 'read' | 'write';
  reason: string | null;
  active: boolean;
}

export class SupportAccessListDto {
  sessions: SupportAccessEntryDto[];
}

// ── Reveal (D19) ───────────────────────────────────────────────────────────

export class RevealDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class RevealedOrderCustomerDto {
  orderId: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  deliveryAddress: string | null;
}

// ── Users and businesses ───────────────────────────────────────────────────

export class AdminUpdateRoleDto {
  @IsIn(['user', 'super_admin'])
  role: 'user' | 'super_admin';

  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class TransferOwnershipDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  /** A user id (Better Auth ids are not UUIDs). */
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  newOwnerId: string;
}

// ── Plan versions (pa09, D22) ──────────────────────────────────────────────

export class CreatePlanVersionDto {
  /** Why: goes on the platform audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  /** Monthly price in rupees (ex-GST); defaults to the current version's. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(999999.99)
  priceMonthly?: number;

  /** The new Dodo product (each version is its own product). */
  @IsString()
  @MaxLength(200)
  @Matches(/^\S+$/)
  dodoProductId: string;

  /** -1 = unlimited, 0 = not included. */
  @IsOptional()
  @IsInt()
  @Min(-1)
  maxTeamMembers?: number;

  @IsOptional()
  @IsInt()
  @Min(-1)
  maxOrdersPerMonth?: number;

  /** Paired devices per business (pricing v3); -1 = unlimited. */
  @IsOptional()
  @IsInt()
  @Min(-1)
  maxDevices?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  displayName?: string;
}

// ── Platform audit (pa15) ──────────────────────────────────────────────────

export class PlatformAuditRowDto {
  id: string;
  createdAt: Date;
  actorUserId: string | null;
  /** Name, or masked email; null for system rows. */
  actorLabel: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  businessId: string | null;
  /** @deprecated Same value as `businessId`; kept until FND-3. */
  @ApiProperty({ deprecated: true, type: String, nullable: true })
  restaurantId: string | null;
  businessName: string | null;
  reason: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  impersonationSessionId: string | null;
  ip: string | null;
}

export class PlatformAuditListDto {
  data: PlatformAuditRowDto[];
  nextCursor: string | null;
  /** Rows matching the whole filter (every page). */
  total: number;
  /** When this page was read. */
  asOf: Date;
}
