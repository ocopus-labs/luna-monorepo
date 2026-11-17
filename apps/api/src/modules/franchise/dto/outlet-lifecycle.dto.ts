import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';

/**
 * RX-35 (franchise-plan F3, §2.2): outlet lifecycle requests and responses.
 * Join codes (a franchisee joins), leave, HQ access, self-serve ownership
 * transfer, draft brand.
 */

export const HQ_ACCESS_LEVELS = ['console', 'manager'] as const;
export type HqAccessLevel = (typeof HQ_ACCESS_LEVELS)[number];

/** A typed code: 8 characters, dashes and spaces allowed. */
const CODE_SHAPE = /^[A-Za-z0-9\s-]{8,12}$/;
/** A 6-digit TOTP or a backup code. */
const TWO_FACTOR_SHAPE = /^[A-Za-z0-9\s-]{6,24}$/;

// ── HQ: join codes ────────────────────────────────────────────────────

export class CreateJoinCodeDto {
  /**
   * The HQ access HQ asks for. Only a suggestion: the outlet owner picks on
   * the consent screen. Default `console`.
   */
  @IsOptional()
  @IsIn(HQ_ACCESS_LEVELS)
  hqAccess?: HqAccessLevel;
}

export class JoinCodeCreatedDto {
  id: string;
  /** Shown once, as `ABCD-EFGH`; only its keyed hash is stored. */
  code: string;
  hqAccess: string;
  expiresAt: Date;
}

export class JoinCodeResponseDto {
  joinCode: JoinCodeCreatedDto;
}

export class JoinCodeRowDto {
  id: string;
  /** `pending` | `accepted` | `revoked` | `expired` (a pending code past its expiry reads as `expired`). */
  status: string;
  hqAccess: string | null;
  expiresAt: Date;
  createdAt: Date;
  acceptedAt: Date | null;
  /** The outlet that joined with it, while it is still in this brand. */
  acceptedBusinessId: string | null;
  acceptedBusinessName: string | null;
}

export class JoinCodeListResponseDto {
  joinCodes: JoinCodeRowDto[];
}

// ── Outlet owner: join ─────────────────────────────────────────────────

export class JoinCodePreviewDto {
  @IsString()
  @Matches(CODE_SHAPE)
  code: string;
}

export class AcceptJoinCodeDto {
  @IsString()
  @Matches(CODE_SHAPE)
  code: string;

  /** The business joining; the caller must be its own owner. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  businessId: string;

  /** What HQ gets at this outlet: the console only, or manager access. */
  @IsIn(HQ_ACCESS_LEVELS)
  hqAccess: HqAccessLevel;

  /** Required when the caller has two-step verification on. */
  @IsOptional()
  @IsString()
  @Matches(TWO_FACTOR_SHAPE)
  twoFactorCode?: string;
}

export class BrandSummaryDto {
  name: string;
  logo: string | null;
}

export class JoinableBusinessDto {
  id: string;
  name: string;
  slug: string;
  type: string;
}

export class JoinConsentDto {
  brand: BrandSummaryDto;
  /** Always `franchisee`: a business joining by code stays its owner's. */
  relation: string;
  suggestedHqAccess: string;
  expiresAt: Date;
  /** What HQ reads, from the moment of joining (never before). */
  hqSees: string[];
  /** What HQ never gets, whatever the access level. */
  hqNeverSees: string[];
  /** The caller's own businesses that can join (not in a brand, live). */
  businesses: JoinableBusinessDto[];
  /** The accept call needs `twoFactorCode`. */
  twoFactorRequired: boolean;
  /**
   * ML-1: the caller owns the brand, so after joining they may show HQ the
   * business's history from before (Settings › Brand). Off when it joins.
   */
  historyChoice: boolean;
}

export class JoinConsentResponseDto {
  consent: JoinConsentDto;
}

export class OutletJoinedDto {
  businessId: string;
  franchiseId: string;
  relation: string;
  hqAccess: string;
  joinedAt: Date;
}

export class OutletJoinedResponseDto {
  outlet: OutletJoinedDto;
}

// ── Outlet: Settings › Brand ──────────────────────────────────────────

export class OutletBrandFranchiseDto {
  id: string;
  name: string;
  logo: string | null;
  status: string;
}

export class PendingTransferDto {
  id: string;
  /** Masked (`r***@example.in`). */
  email: string;
  expiresAt: Date;
}

export class OutletBrandDto {
  /** Null when the business isn't in a brand. */
  franchise: OutletBrandFranchiseDto | null;
  relation: string | null;
  hqAccess: string | null;
  joinedAt: Date | null;
  /** The caller is the business's own owner (join, leave, access, transfer). */
  isOwner: boolean;
  /** Owner only. */
  pendingTransfer: PendingTransferDto | null;
  hqSees: string[];
  hqNeverSees: string[];
  /**
   * ML-1: HQ reads this outlet from its first day, not from its join (the
   * brand owner's own business only; `history_before_joining` then moves
   * from `hqNeverSees` to `hqSees`).
   */
  showHistory: boolean;
  /** ML-1: the owner may change `showHistory` (their own business, with a past). */
  historyChangeable: boolean;
  /**
   * RX-36: this outlet's own HQ coverage (pricing v4: Enterprise, or Growth+
   * for a founder's outlet) while in a brand (null
   * otherwise). `uncovered`: HQ lists it as "Not on Enterprise" and reports
   * no figures for it; the outlet itself keeps working.
   */
  coverage: OutletCoverageDto | null;
}

export class OutletCoverageDto {
  state: 'covered' | 'grace' | 'uncovered';
  /** While in grace: when HQ stops reading this outlet. */
  graceUntil: Date | null;
}

export class OutletBrandResponseDto {
  brand: OutletBrandDto;
}

export class SetHqAccessDto {
  @IsIn(HQ_ACCESS_LEVELS)
  hqAccess: HqAccessLevel;
}

/** ML-1: "Show history from before this store joined". */
export class SetOutletHistoryDto {
  @IsBoolean()
  showHistory: boolean;

  /** Required to turn it on when the caller has two-step verification on. */
  @IsOptional()
  @IsString()
  @Matches(TWO_FACTOR_SHAPE)
  twoFactorCode?: string;
}

export class OutletLeftResponseDto {
  left: boolean;
  franchiseId: string;
}

// ── Ownership transfer ────────────────────────────────────────────────

export class StartTransferDto {
  /** The account that will own the outlet (it accepts with the code). */
  @IsEmail()
  @MaxLength(254)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  email: string;
}

export class TransferStartedDto {
  id: string;
  /** Shown once, as `ABCD-EFGH`; only its keyed hash is stored. */
  code: string;
  expiresAt: Date;
}

export class TransferStartedResponseDto {
  transfer: TransferStartedDto;
}

export class TransferPreviewDto {
  @IsString()
  @Matches(CODE_SHAPE)
  code: string;
}

export class AcceptTransferDto {
  @IsString()
  @Matches(CODE_SHAPE)
  code: string;

  /**
   * HQ's access after the transfer, when the outlet becomes a franchisee's
   * (ignored when the new owner is a brand owner: a company outlet is always
   * manager). Default `console`.
   */
  @IsOptional()
  @IsIn(HQ_ACCESS_LEVELS)
  hqAccess?: HqAccessLevel;

  /** Keep the previous owner on the team as a manager. Default false. */
  @IsOptional()
  @IsBoolean()
  keepPreviousOwner?: boolean;

  @IsOptional()
  @IsString()
  @Matches(TWO_FACTOR_SHAPE)
  twoFactorCode?: string;
}

export class TransferBusinessDto {
  name: string;
  type: string;
}

export class TransferConsentDto {
  business: TransferBusinessDto;
  brand: BrandSummaryDto;
  /** `company` when the new owner is a brand owner, else `franchisee`. */
  relationAfter: string;
  expiresAt: Date;
  hqSees: string[];
  hqNeverSees: string[];
  twoFactorRequired: boolean;
}

export class TransferConsentResponseDto {
  consent: TransferConsentDto;
}

export class TransferAcceptedDto {
  businessId: string;
  slug: string;
  type: string;
  relation: string;
  hqAccess: string;
}

export class TransferAcceptedResponseDto {
  outlet: TransferAcceptedDto;
}
