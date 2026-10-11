import { IsIn, IsOptional } from 'class-validator';
import { AdminOffsetListQueryDto } from 'src/lib/admin-list';
import {
  ANNOUNCEMENT_TARGETS,
  ANNOUNCEMENT_TYPES,
} from './create-announcement.dto';

/** Where an announcement is in its life, as the console filters it. */
export const ANNOUNCEMENT_STATES = [
  'live',
  'scheduled',
  'expired',
  'off',
] as const;
export type AnnouncementState = (typeof ANNOUNCEMENT_STATES)[number];

export const ANNOUNCEMENT_SORT_KEYS = [
  'createdAt',
  'publishAt',
  'expiresAt',
] as const;

/** pa16 list: newest first by default; `from`/`to` are IST days created. */
export class AdminAnnouncementListQueryDto extends AdminOffsetListQueryDto {
  @IsOptional()
  @IsIn(ANNOUNCEMENT_SORT_KEYS)
  sortBy?: (typeof ANNOUNCEMENT_SORT_KEYS)[number];

  @IsOptional()
  @IsIn(ANNOUNCEMENT_TYPES)
  type?: (typeof ANNOUNCEMENT_TYPES)[number];

  @IsOptional()
  @IsIn(ANNOUNCEMENT_TARGETS)
  target?: (typeof ANNOUNCEMENT_TARGETS)[number];

  @IsOptional()
  @IsIn(ANNOUNCEMENT_STATES)
  state?: AnnouncementState;
}
