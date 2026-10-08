import { IsString, MaxLength } from 'class-validator';

/** `POST /business/:businessId/features/swap` (BE-25, BE-SET-07). */
export class SwapFeaturesDto {
  /** The extra feature to turn off (its dependents go with it). */
  @IsString()
  @MaxLength(64)
  disable: string;

  /** The extra feature to turn on (its dependencies come with it). */
  @IsString()
  @MaxLength(64)
  enable: string;
}
