import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import type { PlanSyncAction } from '../rzp-plan-sync';

/** Razorpay plan ids, read and synced by a platform admin (BE-RZP-04). */
export const SYNC_ACTIONS: PlanSyncAction[] = [
  'verified',
  'adopted',
  'created',
  'would_adopt',
  'would_create',
  'mismatch',
  'ambiguous',
  'refused',
];

export class RzpPlanIdInputDto {
  @IsString()
  @MaxLength(64)
  slug: string;

  @ApiProperty({ enum: ['month', 'year'] })
  @IsIn(['month', 'year'])
  interval: 'month' | 'year';

  /** An existing Razorpay plan to adopt (`plan_` + 14 characters). */
  @IsString()
  @Matches(/^plan_[A-Za-z0-9]{14}$/)
  planId: string;
}

export class RzpPlanSyncRequestDto {
  /** Report only; nothing is created or stored. Default true. */
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  /** Yearly plans too (default: only while yearly billing is open). */
  @IsOptional()
  @IsBoolean()
  includeYearly?: boolean;

  /** Existing Razorpay plans to adopt instead of matching or creating. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RzpPlanIdInputDto)
  explicit?: RzpPlanIdInputDto[];
}

export class RzpPlanSyncItemDto {
  slug: string;
  version: number;
  @ApiProperty({ enum: ['month', 'year'] })
  interval: 'month' | 'year';
  /** What Razorpay debits per cycle, incl. GST (paise). */
  amountPaise: number;
  @ApiProperty({ enum: SYNC_ACTIONS })
  action: PlanSyncAction;
  planId: string | null;
  @ApiProperty({ enum: ['created', 'adopted'], nullable: true })
  origin: 'created' | 'adopted' | null;
  reason?: string;
}

export class RzpPlanSyncResultDto {
  dryRun: boolean;
  @ApiProperty({ enum: ['test', 'live'] })
  mode: 'test' | 'live';
  items: RzpPlanSyncItemDto[];
}

export class RzpPlanRowDto {
  slug: string;
  version: number;
  displayName: string;
  rzpPlanIdMonthly: string | null;
  @ApiProperty({ enum: ['created', 'adopted'], nullable: true })
  rzpPlanOriginMonthly: 'created' | 'adopted' | null;
  rzpPlanIdYearly: string | null;
  @ApiProperty({ enum: ['created', 'adopted'], nullable: true })
  rzpPlanOriginYearly: 'created' | 'adopted' | null;
}

export class RzpPlanListDto {
  /** Razorpay billing is configured (keys, or the fake). */
  enabled: boolean;
  @ApiProperty({ enum: ['test', 'live'], nullable: true })
  mode: 'test' | 'live' | null;
  plans: RzpPlanRowDto[];
}
