import {
  IsArray,
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/**
 * Partial update of the wizard's saved progress.
 *
 * The global pipe runs with `whitelist: true`, so anything not declared here
 * is stripped silently -- the exact failure mode that made the wizard report
 * "saved" while discarding the user's tax and UPI details. Keep this in sync
 * with `OnboardingState`.
 */
export class UpdateOnboardingStateDto {
  @IsString()
  @IsOptional()
  @MaxLength(50)
  currentStepId?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  furthestStepId?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  skippedStepIds?: string[];

  @IsObject()
  @IsOptional()
  completed?: Record<string, boolean>;

  @IsObject()
  @IsOptional()
  summaries?: Record<string, string>;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  selectedFeatures?: string[];

  /**
   * Marks setup finished in the same call that saves the final state, so the
   * wizard's launch action is one round trip and cannot half-succeed.
   */
  @IsBoolean()
  @IsOptional()
  complete?: boolean;
}
