import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  ADMIN_LIST_MAX_LIMIT,
  ADMIN_LIST_MAX_PAGE,
  ADMIN_SEARCH_MAX,
  IST_DAY_KEY,
  SORT_ORDERS,
  type SortOrder,
} from './admin-list';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/**
 * The query every admin list shares: date range in IST days, sort direction,
 * search and (for offset lists) page, limit and the `asOf` snapshot. Each
 * list's DTO extends it with its own `sortBy` allowlist and facets.
 */
export class AdminListBaseQueryDto {
  /** First IST day, inclusive (`YYYY-MM-DD`). */
  @IsOptional()
  @Matches(IST_DAY_KEY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  /** Last IST day, inclusive (`YYYY-MM-DD`). */
  @IsOptional()
  @Matches(IST_DAY_KEY, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  /** Default `desc` (newest first). */
  @IsOptional()
  @IsIn(SORT_ORDERS)
  sortOrder?: SortOrder;

  @IsOptional()
  @IsString()
  @MaxLength(ADMIN_SEARCH_MAX)
  @Transform(trim)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_LIST_MAX_LIMIT)
  limit?: number;
}

export class AdminOffsetListQueryDto extends AdminListBaseQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_LIST_MAX_PAGE)
  page?: number;

  /**
   * Snapshot from the first page's response. Rows created after it are left
   * out, so page 2 never repeats a row that new arrivals pushed down.
   */
  @IsOptional()
  @IsISO8601({ strict: true })
  asOf?: string;
}

export class AdminCursorListQueryDto extends AdminListBaseQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^[A-Za-z0-9_-]+$/)
  cursor?: string;
}
