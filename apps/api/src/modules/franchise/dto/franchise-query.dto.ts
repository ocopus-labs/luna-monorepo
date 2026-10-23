import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';

/**
 * A franchise analytics range (B4): two inclusive `YYYY-MM-DD` keys, read in
 * **each outlet's own timezone** (`resolveAnalyticsRange`: ≤ 366 days,
 * `from ≤ to`, both or neither; 400 `FINANCE_RANGE_INVALID` otherwise).
 * Neither means today. `period` (`today | yesterday | week | month | quarter
 * | year`) and `startDate`/`endDate` are the older spellings.
 */
export class FranchiseAnalyticsQueryDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to?: string;

  /** Deprecated: use `from`. */
  @IsOptional()
  @IsString()
  startDate?: string;

  /** Deprecated: use `to`. */
  @IsOptional()
  @IsString()
  endDate?: string;

  /** `today | yesterday | week | month | quarter | year`. */
  @IsOptional()
  @IsString()
  period?: string;
}

export class FranchiseCompareQueryDto extends FranchiseAnalyticsQueryDto {
  /**
   * `prev`: the range of the same length just before; `week`: the same days
   * a week earlier (ranges of up to 7 days). Default: today vs the same
   * weekday last week, any other range vs the previous period.
   */
  @IsOptional()
  @IsIn(['prev', 'week'], { message: 'compare must be prev or week' })
  compare?: 'prev' | 'week';
}

/** Paging and filters for the HQ activity view (B5). */
export class FranchiseAuditQueryDto {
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

  /** One outlet of the franchise; another business id returns nothing. */
  @IsOptional()
  @IsUUID()
  businessId?: string;

  /** Exact resource (`order`, `menu`, `business`, …). */
  @IsOptional()
  @Matches(/^[a-z][a-z0-9_.:-]{0,63}$/, { message: 'resource is not valid' })
  resource?: string;

  /** Exact action (`order.cancelled`, …). */
  @IsOptional()
  @Matches(/^[a-z][a-z0-9_.:-]{0,63}$/, { message: 'action is not valid' })
  action?: string;
}
