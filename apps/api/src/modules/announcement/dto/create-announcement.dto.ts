import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export const ANNOUNCEMENT_TYPES = [
  'info',
  'warning',
  'critical',
  'maintenance',
] as const;
/**
 * Who sees it (platform-admin brief §11, BE-PA-33). Roles are read from the
 * person's **business memberships** (`BusinessUser`), not their global
 * platform role: `business_owners` = owns any business, `staff` = a
 * manager, staff or accountant of any business. `specific_plan` matches the
 * live plan of any business they belong to; the console doesn't offer it at
 * launch (Q39), but the server evaluates it correctly.
 */
export const ANNOUNCEMENT_TARGETS = [
  'all',
  'business_owners',
  'staff',
  'specific_plan',
] as const;

export class AnnouncementTargetMetaDto {
  /** Plan slugs (`specific_plan` only). */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Matches(/^[a-z0-9-]{1,64}$/, { each: true })
  planSlugs?: string[];
}

export class CreateAnnouncementDto {
  @IsString()
  @MaxLength(200)
  title: string;

  @IsString()
  @MaxLength(5000)
  content: string;

  @IsOptional()
  @IsIn(ANNOUNCEMENT_TYPES)
  type?: (typeof ANNOUNCEMENT_TYPES)[number];

  @IsOptional()
  @IsIn(ANNOUNCEMENT_TARGETS)
  target?: (typeof ANNOUNCEMENT_TARGETS)[number];

  @IsOptional()
  @ValidateNested()
  @Type(() => AnnouncementTargetMetaDto)
  targetMeta?: AnnouncementTargetMetaDto | null;

  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;

  /** ISO date-time; empty/omitted = now. */
  @IsOptional()
  @IsDateString()
  publishAt?: string | null;

  /** ISO date-time, after `publishAt`; omitted = never. */
  @IsOptional()
  @IsDateString()
  expiresAt?: string | null;
}
