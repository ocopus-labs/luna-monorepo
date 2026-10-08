import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { TEAM_TEXT_MAX } from '@ocopus/domain';
import { ASSIGNABLE_ROLES, AssignableRole } from '../interfaces';

/** Trim and lower-case, so "Priya@x.com " and "priya@x.com" are one person (BE-TEAM-08). */
export const normaliseEmail = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export class InviteTeamMemberDto {
  /** The invitee's email; trimmed and lower-cased. */
  @Transform(normaliseEmail)
  @IsEmail()
  @MaxLength(254)
  email: string;

  /** Owners: manager, staff or accountant. Managers: staff only (BE-TEAM-05). */
  @IsIn(ASSIGNABLE_ROLES)
  role: AssignableRole;

  /**
   * A narrower set than the role's defaults ("Customise access"). Omit for the
   * role defaults; never empty. Limited to permissions the inviter holds.
   */
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  customPermissions?: string[];

  /** A note included in the invitation email. */
  @IsOptional()
  @IsString()
  @MaxLength(TEAM_TEXT_MAX)
  message?: string;
}
