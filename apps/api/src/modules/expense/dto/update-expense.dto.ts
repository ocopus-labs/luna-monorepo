import {
  IsString,
  IsOptional,
  IsNotEmpty,
  IsBoolean,
  IsISO8601,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
} from '@nestjs/swagger';
import { IsDateKey } from 'src/lib/common/decorators/is-date-key.decorator';
import { EXPENSE_REJECT_REASON_MAX_LENGTH } from '@ocopus/domain';
import { CreateExpenseDto } from './create-expense.dto';

/**
 * Edit a pending expense (MANAGER+). Only these fields are written; anything
 * else in the body is ignored (BE-FIN-13). Approved templates change their
 * repeat through `PATCH …/:id/recurring` instead.
 */
export class UpdateExpenseDto extends PartialType(
  // Paying is its own step (mark-paid); an edit never pays (CQ-30).
  OmitType(CreateExpenseDto, ['paid'] as const),
) {
  /**
   * The `updatedAt` the editor read. When sent and the row changed since,
   * the edit is refused with 409 `EXPENSE_STATUS_CHANGED`.
   */
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  expectedUpdatedAt?: string;
}

/**
 * Stop or shorten a repeating expense (BE-FIN-13, FIN-FR-35). Allowed on any
 * repeating template that isn't rejected, approved ones included: past copies
 * stay, no new ones are added.
 */
export class UpdateExpenseRecurrenceDto {
  /** `false` stops repeating. */
  @IsOptional()
  @IsBoolean()
  isRecurring?: boolean;

  /** New last day (`YYYY-MM-DD`, on or after the expense date), or null for none. */
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'recurringEndDate must be a YYYY-MM-DD date',
  })
  @IsDateKey()
  recurringEndDate?: string | null;
}

/** Guard against acting on a row someone changed since it was read. */
export class ExpenseDecisionDto {
  /** The `updatedAt` the reviewer saw; a later edit is 409 `EXPENSE_STATUS_CHANGED`. */
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601()
  expectedUpdatedAt?: string;
}

export class ApproveExpenseDto extends ExpenseDecisionDto {
  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}

export class RejectExpenseDto extends ExpenseDecisionDto {
  @ApiProperty({ minLength: 1, maxLength: EXPENSE_REJECT_REASON_MAX_LENGTH })
  @IsString()
  @IsNotEmpty()
  @MaxLength(EXPENSE_REJECT_REASON_MAX_LENGTH)
  reason: string;
}

export class MarkAsPaidDto extends ExpenseDecisionDto {
  @IsString()
  @IsOptional()
  @MaxLength(500)
  notes?: string;
}
