import {
  IsString,
  IsNotEmpty,
  IsEmail,
  IsOptional,
  IsIn,
  IsArray,
  ArrayMaxSize,
  IsUUID,
} from 'class-validator';

/**
 * Roles that can be granted (B10, PRD 17 Q38): franchise `manager` is
 * retired. Existing `manager` rows read as `viewer`; nobody can be given it.
 * Granting `franchise_owner` is founder-only (B1, checked in the service).
 * `area_manager` (RX-34) is MANAGER at the outlets in its scope.
 */
export const GRANTABLE_FRANCHISE_ROLES = [
  'franchise_owner',
  'viewer',
  'area_manager',
] as const;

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

  /** RX-34: an `area_manager`'s outlets (each must be in the franchise). */
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  @IsOptional()
  businessIds?: string[];
}

/** RX-34: replace an area manager's outlet scope. */
export class SetFranchiseUserOutletsDto {
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  businessIds: string[];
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
