import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import {
  AGGREGATOR_CHANNELS,
  AGGREGATOR_COMMISSION_MAX,
  type AggregatorChannel,
} from '@ocopus/domain';

/** One app row of Settings › Online apps (AG-04). */
export class AggregatorChannelSettingDto {
  @IsIn(AGGREGATOR_CHANNELS)
  channel: AggregatorChannel;

  /** Offered on the POS "Online app" sheet. */
  @IsBoolean()
  enabled: boolean;

  /**
   * The operator's GSTIN for this state (15 characters, upper case), as on
   * its invoices to you. GSTR-1 Table 14(b) is reported against it. Null or
   * empty clears it.
   */
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @IsString()
  @Matches(/^[0-9]{2}[A-Za-z]{5}[0-9]{4}[A-Za-z][1-9A-Za-z][Zz][0-9A-Za-z]$/, {
    message: 'operatorGstin must be a 15-character GSTIN',
  })
  operatorGstin?: string | null;

  /** For estimated commission in reports only (0–60). Null clears it. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(AGGREGATOR_COMMISSION_MAX)
  commissionPct?: number | null;
}

export class UpdateAggregatorSettingsDto {
  /** Every app to change; apps left out keep their settings. */
  @IsArray()
  @ArrayMaxSize(AGGREGATOR_CHANNELS.length)
  @ValidateNested({ each: true })
  @Type(() => AggregatorChannelSettingDto)
  channels: AggregatorChannelSettingDto[];

  /** The section version the form loaded (409 `SETTINGS_CONFLICT` if it moved). */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}

export class AggregatorChannelSettingsViewDto {
  @ApiProperty({ enum: AGGREGATOR_CHANNELS })
  channel: AggregatorChannel;
  label: string;
  enabled: boolean;
  operatorGstin: string | null;
  /** Null for roles that don't read revenue figures, and when not set. */
  commissionPct: number | null;
  /** The operator pays GST on these orders under s.9(5) (CA to confirm). */
  operatorPaysGst: boolean;
}

export class AggregatorSettingsResponseDto {
  channels: AggregatorChannelSettingsViewDto[];
  /** `settings.versions.aggregators`. */
  version: number;
  /** The caller may change these settings (MANAGER and above). */
  canEdit: boolean;
}
