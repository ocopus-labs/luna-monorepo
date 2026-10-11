import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  ASSISTANT_MAX_DAILY_LIMIT,
  ASSISTANT_OPTIONAL_ROLES,
} from '@ocopus/domain';

/**
 * `PUT /agent/settings` (BE-AI-06, BE-AI-10). Every field optional: a save
 * changes what it names and keeps the rest.
 */
export class UpdateAgentSettingsDto {
  /** Messages per person per business-local day; `null` = no extra limit. */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(ASSISTANT_MAX_DAILY_LIMIT)
  dailyLimitPerPerson?: number | null;

  /** Which of manager and staff may use the assistant (owners always can). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ASSISTANT_OPTIONAL_ROLES.length)
  @IsIn(ASSISTANT_OPTIONAL_ROLES, { each: true })
  roles?: string[];

  /** Provider slugs this business opts out of (D19). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  disabledProviders?: string[];

  /** `version` from the last read; a stale one is 409 SETTINGS_CONFLICT. */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}
