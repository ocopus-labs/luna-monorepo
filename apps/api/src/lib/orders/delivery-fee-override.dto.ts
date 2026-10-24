import {
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * A manager's delivery fee on a till order (BE-DLV-07, brief D7): replaces
 * the zone/band fee and lets an out-of-area, unpinned or below-minimum
 * delivery through. MANAGER+ only (403 `DELIVERY_FEE_OVERRIDE_FORBIDDEN`);
 * audited with the reason, the matched fee and the actor.
 */
export class DeliveryFeeOverrideDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100000)
  amount: number;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  reason: string;
}
