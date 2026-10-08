import {
  ArrayMaxSize,
  ArrayNotEmpty,
  Equals,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { TEAM_TEXT_MAX, TEAM_INVITATION_STATUSES } from '@ocopus/domain';
import {
  ASSIGNABLE_ROLES,
  TEAM_MEMBER_STATUSES,
  AssignableRole,
  TeamMemberStatus,
} from '../interfaces';

export const EMPTY_PERMISSIONS_MESSAGE =
  'To remove all access, suspend the member instead.';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class UpdateTeamMemberDto {
  @IsIn(ASSIGNABLE_ROLES)
  @IsOptional()
  role?: AssignableRole;

  @IsIn(Object.values(TEAM_MEMBER_STATUSES))
  @IsOptional()
  status?: TeamMemberStatus;

  /**
   * Never `[]`: an empty list means "role defaults" (see
   * getEffectivePermissions), so sending it re-granted every role permission
   * instead of removing access (R2-M1).
   */
  @IsArray()
  @ArrayNotEmpty({ message: EMPTY_PERMISSIONS_MESSAGE })
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsOptional()
  permissions?: string[];
}

export class UpdateMemberRoleDto {
  @IsIn(ASSIGNABLE_ROLES)
  role: AssignableRole;
}

/**
 * Either a non-empty permission list, or `resetToRoleDefaults: true`.
 *
 * `[]` is refused: the stored empty list means "role defaults", so accepting it
 * silently re-granted every role permission to a member an owner was trying
 * to restrict (R2-M1). Going back to the defaults is an explicit request.
 */
export class UpdateMemberPermissionsDto {
  @ValidateIf((o: UpdateMemberPermissionsDto) => o.resetToRoleDefaults !== true)
  @IsArray()
  @ArrayNotEmpty({ message: EMPTY_PERMISSIONS_MESSAGE })
  @ArrayMaxSize(100)
  @IsString({ each: true })
  permissions?: string[];

  @IsOptional()
  @IsBoolean()
  @Equals(true, { message: 'resetToRoleDefaults can only be true' })
  resetToRoleDefaults?: boolean;
}

export class SuspendMemberDto {
  /** Why, for the audit trail (BE-TEAM-16: at most 500 characters). */
  @IsString()
  @IsOptional()
  @MaxLength(TEAM_TEXT_MAX)
  reason?: string;
}

export class ClockOutDto {
  @IsString()
  @IsOptional()
  @MaxLength(TEAM_TEXT_MAX)
  notes?: string;
}

/** `GET team` filters (BE-TEAM-04): status, a name/email search, paging. */
export class ListTeamMembersQueryDto {
  @IsOptional()
  @IsIn(Object.values(TEAM_MEMBER_STATUSES))
  status?: TeamMemberStatus;

  /** Case-insensitive match on name (and email, for managers and owners). */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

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
  offset?: number;
}

/** `GET team/invitations`. Default `pending` (expired ones included, flagged). */
export class ListInvitationsQueryDto {
  @IsOptional()
  @IsIn([...TEAM_INVITATION_STATUSES, 'all'])
  status?: (typeof TEAM_INVITATION_STATUSES)[number] | 'all';
}

/**
 * `GET team/shifts/history` (BE-TEAM-14). `from` / `to` are instants: send the
 * business-timezone day bounds `[dayStart, nextDayStart)`. A clock shift is
 * in the range when it started in it. At most 62 days.
 */
export class GetShiftHistoryDto {
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  /** One member's history, by membership id. */
  @IsOptional()
  @IsString()
  businessUserId?: string;

  /** One member's history, by user id (older clients). */
  @IsOptional()
  @IsString()
  userId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

/** `GET team/shifts/mine`: the caller's own recent clock entries. */
export class MyShiftsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;
}

/**
 * A manager's correction of a clock entry (BE-TEAM-15). Send the times to
 * change; an open shift needs `clockOutAt`. The reason is required.
 */
export class CorrectClockShiftDto {
  @IsOptional()
  @IsISO8601()
  clockInAt?: string;

  @IsOptional()
  @IsISO8601()
  clockOutAt?: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(TEAM_TEXT_MAX)
  reason: string;
}
