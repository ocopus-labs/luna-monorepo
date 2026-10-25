import {
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  Min,
  ValidateIf,
} from 'class-validator';

export class CommissionPeriodDto {
  /** Inclusive ISO instant. */
  @IsDateString()
  from: string;

  /** Exclusive ISO instant — half-open, so a row sits in exactly one period. */
  @IsDateString()
  to: string;
}

export class SetStaffCommissionDto {
  /**
   * `null` removes the rate. Distinct from a value of 0, which means "on
   * commission, earning nothing" — the two behave differently once a
   * per-service rate enters the picture.
   */
  @IsOptional()
  @IsIn(['percentage', 'flat', null])
  commissionType?: 'percentage' | 'flat' | null;

  /**
   * Required whenever a type is given. The percentage-specific ceiling is
   * enforced in the service rather than here: a *flat* rate of 500 is ordinary
   * and a *percentage* of 500 is a typo, and one `@Max` cannot say both.
   */
  @ValidateIf((dto: SetStaffCommissionDto) => dto.commissionType != null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  commissionValue?: number | null;
}

/**
 * RX-20: a category's commission rate in this outlet (retail rules). A
 * salesperson's line in the category earns it instead of their own rate; a
 * catalog item's own rate still wins. `commissionType: null` removes it.
 */
export class SetCategoryCommissionDto {
  @IsOptional()
  @IsIn(['percentage', 'flat', null])
  commissionType?: 'percentage' | 'flat' | null;

  @ValidateIf((dto: SetCategoryCommissionDto) => dto.commissionType != null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  commissionValue?: number | null;
}
