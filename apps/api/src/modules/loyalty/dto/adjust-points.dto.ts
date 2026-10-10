import {
  IsUUID,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Manual adjustment (M+, BE-CUS-47): never moves the tier (D7). */
export class AdjustPointsDto {
  @IsInt()
  @Min(-1000000)
  @Max(1000000)
  points: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  reason: string;

  /** Client attempt key: a retry with the same key adjusts once. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(/^[A-Za-z0-9_:-]+$/)
  idempotencyKey?: string;
}

/** `POST …/referrals` and `…/referrals/:code/complete`. */
export class ReferralCustomerDto {
  @IsUUID()
  customerId: string;
}
