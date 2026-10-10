import {
  IsString,
  IsOptional,
  IsInt,
  Min,
  Max,
  MaxLength,
  MinLength,
} from 'class-validator';

/** At most a year (BE-PA-38); omit `expiresIn` for a permanent ban. */
export const MAX_BAN_SECONDS = 365 * 24 * 60 * 60;

export class BanUserDto {
  /** Why: on the audit (3 to 500 characters). */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  /** Seconds, 1 hour to 365 days; omitted = permanent. */
  @IsInt()
  @IsOptional()
  @Min(3600)
  @Max(MAX_BAN_SECONDS)
  expiresIn?: number;
}
