import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsNumber,
  IsBoolean,
  IsIn,
  IsArray,
  Min,
  Max,
  MaxLength,
  IsUrl,
  Matches,
  ArrayMaxSize,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateKey } from 'src/lib/common/decorators/is-date-key.decorator';
import {
  PAYMENT_METHODS,
  RECURRING_FREQUENCIES,
  PaymentMethod,
  RecurringFrequency,
} from '../interfaces';

/** `expenses.amount` is `Decimal(10, 2)`. */
export const EXPENSE_AMOUNT_MAX = 99_999_999.99;

/**
 * A new expense (PRD 13 §5.3). The amount is in major units of the business
 * currency, at most 2 decimals; the currency itself is always the business's
 * (BE-FIN-32), so it is not a field. `expenseDate` is a calendar date
 * (`YYYY-MM-DD`, the day on the receipt, D9).
 */
export class CreateExpenseDto {
  @ApiProperty({ minLength: 1 })
  @IsString()
  @IsNotEmpty()
  categoryId: string;

  @ApiProperty({ minLength: 1, maxLength: 100 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(EXPENSE_AMOUNT_MAX)
  @Type(() => Number)
  @ApiProperty({ minimum: 0.01, maximum: EXPENSE_AMOUNT_MAX })
  amount: number;

  /** The day on the receipt, `YYYY-MM-DD` (D9). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'expenseDate must be a YYYY-MM-DD date',
  })
  @IsDateKey()
  expenseDate: string;

  @IsIn(Object.values(PAYMENT_METHODS))
  paymentMethod: PaymentMethod;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  vendorName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  vendorContact?: string;

  /** A link to the receipt (there is no upload endpoint; finance-brief §2.3). */
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  @IsOptional()
  @MaxLength(2048)
  receiptUrl?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  receiptNumber?: string;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @IsOptional()
  @Min(0)
  @Max(EXPENSE_AMOUNT_MAX)
  @Type(() => Number)
  @ApiPropertyOptional({ minimum: 0, maximum: EXPENSE_AMOUNT_MAX })
  taxAmount?: number;

  @IsNumber({ maxDecimalPlaces: 2, allowNaN: false, allowInfinity: false })
  @IsOptional()
  @Min(0)
  @Max(100)
  @Type(() => Number)
  taxPercentage?: number;

  /** Repeat this expense: a new pending copy is added on each due date. */
  @IsBoolean()
  @IsOptional()
  isRecurring?: boolean;

  /** Required when `isRecurring`. */
  @IsIn(Object.values(RECURRING_FREQUENCIES))
  @IsOptional()
  recurringFrequency?: RecurringFrequency;

  /** Last day a copy may be added (`YYYY-MM-DD`, on or after `expenseDate`). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'recurringEndDate must be a YYYY-MM-DD date',
  })
  @IsDateKey()
  @IsOptional()
  recurringEndDate?: string;

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  @IsOptional()
  tags?: string[];

  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;

  /**
   * CQ-30: the money has already gone out (by `paymentMethod`), so save it
   * paid. Owners only, as mark-paid; anyone else gets 403
   * `EXPENSE_PAID_NOT_ALLOWED`. Absent or false: approved or pending as before.
   */
  @IsBoolean()
  @IsOptional()
  paid?: boolean;
}
