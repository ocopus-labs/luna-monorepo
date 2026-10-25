import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;

// ── Requests ──────────────────────────────────────────────────────────

/** A range of books dates (business calendar, both inclusive) in one currency. */
export class LedgerRangeQueryDto {
  /** First day, `YYYY-MM-DD`. */
  @Matches(DATE_KEY)
  from: string;

  /** Last day, `YYYY-MM-DD`. */
  @Matches(DATE_KEY)
  to: string;

  /** ISO 4217; default the business currency. */
  @IsOptional()
  @Matches(CURRENCY)
  currency?: string;
}

export class LedgerDayBookQueryDto extends LedgerRangeQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /** The `nextCursor` of the previous page. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

export class LedgerStatementQueryDto extends LedgerRangeQueryDto {
  /** Only this party's lines (a customer's statement on Debtors). */
  @IsOptional()
  @IsIn(['customer', 'supplier'])
  partyType?: 'customer' | 'supplier';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  partyId?: string;
}

export class LedgerAsOfQueryDto {
  /** The last day included, `YYYY-MM-DD`; default today (business calendar). */
  @IsOptional()
  @Matches(DATE_KEY)
  asOf?: string;

  @IsOptional()
  @Matches(CURRENCY)
  currency?: string;
}

export class SetPeriodLockDto {
  /** The last closed day, `YYYY-MM-DD` (usually a month end); not in the future. */
  @Matches(DATE_KEY)
  lockedThrough: string;
}

// ── Responses ─────────────────────────────────────────────────────────

export class LedgerAccountDto {
  @ApiProperty() id: string;
  /** Stable key (`cash`, `sales.gst.5`, `tax.output.cgst.2.5`). */
  @ApiProperty() code: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ['asset', 'liability', 'equity', 'income', 'expense'] })
  type: string;
  @ApiProperty() group: string;
}

export class LedgerAccountListResponseDto {
  @ApiProperty({ type: [LedgerAccountDto] }) accounts: LedgerAccountDto[];
}

export class JournalLineDto {
  @ApiProperty() accountId: string;
  @ApiProperty() accountCode: string;
  @ApiProperty() accountName: string;
  @ApiProperty() debit: number;
  @ApiProperty() credit: number;
  @ApiPropertyOptional({ nullable: true, enum: ['customer', 'supplier'] })
  partyType: string | null;
  @ApiPropertyOptional({ nullable: true }) partyId: string | null;
}

export class JournalEntryDto {
  @ApiProperty() id: string;
  /** Books date, `YYYY-MM-DD`. */
  @ApiProperty() entryDate: string;
  /** The document's own date (differs only when its month was closed). */
  @ApiProperty() documentDate: string;
  @ApiProperty({ enum: ['posting', 'reversal'] }) kind: string;
  @ApiProperty() sourceType: string;
  @ApiProperty() sourceId: string;
  @ApiProperty() currency: string;
  @ApiProperty() narration: string;
  @ApiPropertyOptional({ nullable: true }) reversesEntryId: string | null;
  @ApiProperty({ type: [JournalLineDto] }) lines: JournalLineDto[];
}

export class LedgerDayBookResponseDto {
  @ApiProperty() currency: string;
  @ApiProperty({ type: [JournalEntryDto] }) entries: JournalEntryDto[];
  @ApiPropertyOptional({ nullable: true }) nextCursor: string | null;
}

export class LedgerStatementLineDto {
  @ApiProperty() entryId: string;
  @ApiProperty() entryDate: string;
  @ApiProperty() narration: string;
  @ApiProperty() sourceType: string;
  @ApiProperty() sourceId: string;
  @ApiProperty() debit: number;
  @ApiProperty() credit: number;
  @ApiPropertyOptional({ nullable: true }) partyType: string | null;
  @ApiPropertyOptional({ nullable: true }) partyId: string | null;
  /** Running balance after this line, debit positive. */
  @ApiProperty() balance: number;
}

export class LedgerStatementResponseDto {
  @ApiProperty({ type: LedgerAccountDto }) account: LedgerAccountDto;
  @ApiProperty() currency: string;
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  /** Balance before `from`, debit positive. */
  @ApiProperty() opening: number;
  @ApiProperty() closing: number;
  @ApiProperty({ type: [LedgerStatementLineDto] })
  lines: LedgerStatementLineDto[];
  /** True when more than the line cap fell in the range (narrow it). */
  @ApiProperty() truncated: boolean;
}

export class TrialBalanceRowDto {
  @ApiProperty({ type: LedgerAccountDto }) account: LedgerAccountDto;
  @ApiProperty() debit: number;
  @ApiProperty() credit: number;
  /** Net balance on its side. */
  @ApiProperty() closingDebit: number;
  @ApiProperty() closingCredit: number;
}

export class TrialBalanceResponseDto {
  @ApiProperty() currency: string;
  @ApiProperty() asOf: string;
  @ApiProperty({ type: [TrialBalanceRowDto] }) rows: TrialBalanceRowDto[];
  @ApiProperty() totalDebit: number;
  @ApiProperty() totalCredit: number;
  /** Σ closing debits = Σ closing credits (always, by construction). */
  @ApiProperty() balanced: boolean;
}

export class ProfitAndLossRowDto {
  @ApiProperty({ type: LedgerAccountDto }) account: LedgerAccountDto;
  /** Income net of returns (credit − debit), or expense (debit − credit). */
  @ApiProperty() amount: number;
}

export class ProfitAndLossResponseDto {
  @ApiProperty() currency: string;
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ type: [ProfitAndLossRowDto] }) income: ProfitAndLossRowDto[];
  @ApiProperty({ type: [ProfitAndLossRowDto] }) expenses: ProfitAndLossRowDto[];
  @ApiProperty() totalIncome: number;
  @ApiProperty() totalExpenses: number;
  @ApiProperty() netProfit: number;
}

export class PeriodLockResponseDto {
  @ApiPropertyOptional({ nullable: true }) lockedThrough: string | null;
  @ApiPropertyOptional({ nullable: true }) updatedAt: string | null;
}
