import {
  ArrayNotEmpty,
  Equals,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  ValidateIf,
} from 'class-validator';
import {
  ASSIGNABLE_ROLES,
  TEAM_MEMBER_STATUSES,
  AssignableRole,
  TeamMemberStatus,
} from '../interfaces';

export const EMPTY_PERMISSIONS_MESSAGE =
  'To remove all access, suspend the member instead.';

export class UpdateTeamMemberDto {
  @IsEnum(ASSIGNABLE_ROLES)
  @IsOptional()
  role?: AssignableRole;

  @IsEnum(Object.values(TEAM_MEMBER_STATUSES))
  @IsOptional()
  status?: TeamMemberStatus;

  /**
   * Never `[]`: an empty list means "role defaults" (see
   * getEffectivePermissions), so sending it re-granted every role permission
   * instead of removing access (R2-M1).
   */
  @IsArray()
  @ArrayNotEmpty({ message: EMPTY_PERMISSIONS_MESSAGE })
  @IsString({ each: true })
  @IsOptional()
  permissions?: string[];
}

export class UpdateMemberRoleDto {
  @IsEnum(ASSIGNABLE_ROLES)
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
  @IsString({ each: true })
  permissions?: string[];

  @IsOptional()
  @IsBoolean()
  @Equals(true, { message: 'resetToRoleDefaults can only be true' })
  resetToRoleDefaults?: boolean;
}

export class SuspendMemberDto {
  @IsString()
  @IsOptional()
  reason?: string;
}

export class ClockOutDto {
  @IsString()
  @IsOptional()
  notes?: string;
}

export class GetShiftHistoryDto {
  @IsString()
  @IsOptional()
  userId?: string;

  @IsString()
  @IsOptional()
  limit?: string;

  @IsString()
  @IsOptional()
  offset?: string;
}
