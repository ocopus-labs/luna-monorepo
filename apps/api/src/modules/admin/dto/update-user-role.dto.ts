import { IsIn } from 'class-validator';

/** Platform roles (BE-PA-03, BE-37): business roles are never global. */
export const PLATFORM_ROLES = ['user', 'super_admin'] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export class UpdateUserRoleDto {
  @IsIn(PLATFORM_ROLES)
  role: PlatformRole;
}
