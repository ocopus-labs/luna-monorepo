import {
  IsBoolean,
  IsInt,
  IsOptional,
  Min,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class UpdateUpiSettingsDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @Matches(/^[\w.-]+@[\w]+$/, {
    message: 'Invalid UPI VPA format (e.g., merchant@upi)',
  })
  vpa?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  merchantName?: string;

  /**
   * The section version the form loaded (BE-SET-02); a stale one is 409
   * SETTINGS_CONFLICT. Omit to save unconditionally.
   */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedVersion?: number;
}
