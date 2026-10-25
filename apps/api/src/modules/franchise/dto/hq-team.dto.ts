import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { GRANTABLE_FRANCHISE_ROLES } from './invite-franchise-user.dto';

/**
 * RX-42 (franchise-plan §5 Team / Activity, §4 audit): HQ member invites
 * (accepted with a code by the named account), the narrowed roster, and the
 * HQ activity log (`franchise_audit_logs`) with its hash-chain status.
 */

const CODE_SHAPE = /^[A-Za-z0-9\s-]{8,12}$/;

// ── Roster ─────────────────────────────────────────────────────────────

export class HqMemberOutletDto {
  businessId: string;
  name: string;
}

export class HqMemberDto {
  userId: string;
  name: string;
  image: string | null;
  /** Owners see every address; anyone else only their own (null). */
  email: string | null;
  /** `franchise_owner` | `area_manager` | `viewer`. */
  role: string;
  /** `active` | `inactive`. Non-owners see active members only. */
  status: string;
  joinedAt: Date;
  founder: boolean;
  you: boolean;
  /** An area manager's outlets, cut to what the caller may see. */
  outlets: HqMemberOutletDto[];
}

export class HqMemberListResponseDto {
  staff: HqMemberDto[];
}

// ── Member invites ─────────────────────────────────────────────────────

export class CreateMemberInviteDto {
  @IsEmail()
  @MaxLength(254)
  email: string;

  /** `franchise_owner` (founder only), `area_manager` or `viewer`. */
  @IsString()
  @IsIn(GRANTABLE_FRANCHISE_ROLES)
  role: string;

  /** An `area_manager`'s outlets (each in this brand); ignored otherwise. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  businessIds?: string[];
}

export class MemberInviteCreatedDto {
  id: string;
  /** Shown once, as `ABCD-EFGH`; only its keyed hash is stored. */
  code: string;
  /** The address, masked (`r•••@example.com`). */
  email: string;
  role: string;
  expiresAt: Date;
}

export class MemberInviteCreatedResponseDto {
  invite: MemberInviteCreatedDto;
}

export class MemberInviteRowDto {
  id: string;
  /** Masked (`r•••@example.com`): the full address stays on the invite row. */
  email: string;
  role: string;
  /** `pending` | `accepted` | `revoked` | `expired`. */
  status: string;
  outlets: HqMemberOutletDto[];
  expiresAt: Date;
  createdAt: Date;
  acceptedAt: Date | null;
}

export class MemberInviteListResponseDto {
  invites: MemberInviteRowDto[];
}

export class MemberInviteCodeDto {
  @IsString()
  @Matches(CODE_SHAPE)
  code: string;
}

export class MemberInviteBrandDto {
  name: string;
  logo: string | null;
}

export class MemberInviteConsentDto {
  brand: MemberInviteBrandDto;
  role: string;
  /** Names of the outlets an area manager will run (still in the brand). */
  outlets: string[];
  expiresAt: Date;
}

export class MemberInviteConsentResponseDto {
  consent: MemberInviteConsentDto;
}

export class MemberInviteAcceptedDto {
  franchiseId: string;
  slug: string;
  role: string;
}

export class MemberInviteAcceptedResponseDto {
  member: MemberInviteAcceptedDto;
}

// ── Activity ───────────────────────────────────────────────────────────

export class HqActivityQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  offset?: number;
}

export class HqActivityActorDto {
  userId: string;
  name: string;
}

export class HqActivityTargetDto {
  /** `franchise` | `outlet` | `member` | `invite` | `catalog` | … */
  type: string;
  /** A name the caller may see (an outlet in scope, a visible member). */
  name: string | null;
}

/** The allowlisted, PII-free facts of an HQ change (enums only). */
export class HqActivityFactsDto {
  role?: string;
  previousRole?: string;
  kind?: string;
  status?: string;
  hqAccess?: string;
  relation?: string;
  reason?: string;
}

export class HqActivityEntryDto {
  id: string;
  createdAt: Date;
  action: string;
  actor: HqActivityActorDto | null;
  target: HqActivityTargetDto;
  /** The outlet touched, when it is in the caller's scope. */
  outletName: string | null;
  facts: HqActivityFactsDto;
}

export class HqActivityResponseDto {
  logs: HqActivityEntryDto[];
  total: number;
  limit: number;
  offset: number;
}

export class HqActivityVerifyDto {
  ok: boolean;
  /** Sealed rows walked. */
  checked: number;
  /** Written in the last minute or so, not sealed yet. */
  unsealed: number;
  verifiedAt: string;
}

export class HqActivityVerifyResponseDto {
  chain: HqActivityVerifyDto;
}
