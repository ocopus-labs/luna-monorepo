import {
  IsString,
  IsNotEmpty,
  IsEmail,
  IsOptional,
  IsIn,
  IsArray,
} from 'class-validator';

/**
 * Roles that can be granted (B10, PRD 17 Q38): franchise `manager` is
 * retired. Existing `manager` rows read as `viewer`; nobody can be given it.
 * Granting `franchise_owner` is founder-only (B1, checked in the service).
 */
export const GRANTABLE_FRANCHISE_ROLES = ['franchise_owner', 'viewer'] as const;

export class InviteFranchiseUserDto {
  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsString()
  @IsNotEmpty()
  @IsIn(GRANTABLE_FRANCHISE_ROLES)
  role: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  permissions?: string[];
}

export class UpdateFranchiseUserDto {
  @IsString()
  @IsOptional()
  @IsIn(GRANTABLE_FRANCHISE_ROLES)
  role?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  permissions?: string[];

  @IsString()
  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: string;
}
