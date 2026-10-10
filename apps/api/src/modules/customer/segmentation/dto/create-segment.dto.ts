import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { SEGMENT_RULE_LIMITS, SEGMENT_STATUSES } from '@ocopus/domain';

/**
 * Typed, AND-only segment rules (CRM-FR-21, BE-CUS-40). The service runs the
 * same checks again (`normalizeSegmentRules`) because MCP bypasses the DTO.
 */
export class SegmentRulesDto {
  /** At least this many completed orders. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(SEGMENT_RULE_LIMITS.minOrdersMax)
  minOrders?: number;

  /** At least this much spend, net of refunds, in the business currency. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(SEGMENT_RULE_LIMITS.minSpendMax)
  minSpend?: number;

  /** Last completed order within this many business-time days. */
  @IsOptional()
  @IsInt()
  @Min(SEGMENT_RULE_LIMITS.lastVisitDaysMin)
  @Max(SEGMENT_RULE_LIMITS.lastVisitDaysMax)
  lastVisitDays?: number;

  /** Carries any of these tags. */
  @IsOptional()
  @IsString({ each: true })
  @MaxLength(SEGMENT_RULE_LIMITS.tagMaxLength, { each: true })
  @ArrayMaxSize(SEGMENT_RULE_LIMITS.tagsMax)
  tags?: string[];

  /** Defaults to active. Erased and merged customers are never members. */
  @IsOptional()
  @IsIn([...SEGMENT_STATUSES])
  status?: (typeof SEGMENT_STATUSES)[number];

  /** In this loyalty tier (only when loyalty is on). */
  @IsOptional()
  @IsUUID()
  tierId?: string;
}

export class CreateSegmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @ValidateNested()
  @Type(() => SegmentRulesDto)
  rules: SegmentRulesDto;

  @IsOptional()
  @IsBoolean()
  autoRefresh?: boolean;
}

export class PreviewSegmentDto {
  @ValidateNested()
  @Type(() => SegmentRulesDto)
  rules: SegmentRulesDto;
}
