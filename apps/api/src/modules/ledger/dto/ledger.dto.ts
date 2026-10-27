import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ACCOUNTING_DOC_TYPES, type AccountingDocType } from '@ocopus/domain';
import {
  PNL_COMPARE_MODES,
  PNL_SECTIONS,
  type PnlCompareMode,
  type PnlSection,
} from '../profit-and-loss';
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

/** RX-44: the P&L range, optionally against a comparison period. */
export class ProfitAndLossQueryDto extends LedgerRangeQueryDto {
  /**
   * Compare with the previous period (whole months → the months before; a
   * month to date → the previous month to the same day; else the same
   * number of days before) or the same dates last year.
   */
  @IsOptional()
  @IsIn(PNL_COMPARE_MODES)
  @ApiPropertyOptional({ enum: PNL_COMPARE_MODES })
  compare?: PnlCompareMode;
}

/** The day book's filters (also its CSV export). */
export class LedgerDayBookFilterDto extends LedgerRangeQueryDto {
  /** Only entries from this document type (RX-30). */
  @IsOptional()
  @IsIn(ACCOUNTING_DOC_TYPES)
  @ApiPropertyOptional({ enum: ACCOUNTING_DOC_TYPES })
  sourceType?: AccountingDocType;
}

export class LedgerDayBookQueryDto extends LedgerDayBookFilterDto {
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
  @ApiProperty({ nullable: true, enum: ['customer', 'supplier'] })
  partyType: string | null;
  @ApiProperty({ type: String, nullable: true }) partyId: string | null;
}

/**
 * The document an entry belongs to (its projection unit): `order` for a
 * sale with its invoice, payments, refunds and credit notes; `expense`; the
 * purchase and stock kinds once RX-29 posts them. The screens link to it.
 */
export class LedgerDocumentRefDto {
  @ApiProperty() kind: string;
  @ApiProperty() id: string;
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
  @ApiProperty({ type: String, nullable: true }) reversesEntryId: string | null;
  @ApiProperty({ type: LedgerDocumentRefDto, nullable: true })
  document: LedgerDocumentRefDto | null;
  @ApiProperty({ type: [JournalLineDto] }) lines: JournalLineDto[];
}

export class LedgerDayBookResponseDto {
  @ApiProperty() currency: string;
  @ApiProperty({ type: [JournalEntryDto] }) entries: JournalEntryDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

export class LedgerStatementLineDto {
  @ApiProperty() entryId: string;
  @ApiProperty() entryDate: string;
  @ApiProperty() narration: string;
  @ApiProperty() sourceType: string;
  @ApiProperty() sourceId: string;
  @ApiProperty({ type: LedgerDocumentRefDto, nullable: true })
  document: LedgerDocumentRefDto | null;
  @ApiProperty() debit: number;
  @ApiProperty() credit: number;
  @ApiProperty({ type: String, nullable: true }) partyType: string | null;
  @ApiProperty({ type: String, nullable: true }) partyId: string | null;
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
  /**
   * RX-44: revenue (sales, direct incomes), cost of sales (direct expenses,
   * purchases), other income or expenses.
   */
  @ApiProperty({ enum: PNL_SECTIONS }) section: PnlSection;
  /** Income net of returns (credit − debit), or expense (debit − credit). */
  @ApiProperty() amount: number;
  /** The same head in the comparison period (0 when it had none); null without one. */
  @ApiProperty({ type: Number, nullable: true }) comparison: number | null;
}

/** RX-44: the P&L's section totals for one period. */
export class ProfitAndLossTotalsDto {
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty() revenue: number;
  @ApiProperty() costOfSales: number;
  @ApiProperty() grossProfit: number;
  /** Gross profit ÷ revenue × 100 (one decimal); null when revenue ≤ 0. */
  @ApiProperty({ type: Number, nullable: true }) grossMarginPct: number | null;
  @ApiProperty() otherIncome: number;
  /** Expenses other than cost of sales. */
  @ApiProperty() expenses: number;
  @ApiProperty() totalIncome: number;
  @ApiProperty() totalExpenses: number;
  @ApiProperty() netProfit: number;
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
  /** RX-44: revenue, cost of sales, gross profit and margin for the period. */
  @ApiProperty({ type: ProfitAndLossTotalsDto }) totals: ProfitAndLossTotalsDto;
  @ApiProperty({ enum: PNL_COMPARE_MODES, nullable: true })
  compare: PnlCompareMode | null;
  /** The comparison period's totals; null without `compare`. */
  @ApiProperty({ type: ProfitAndLossTotalsDto, nullable: true })
  comparison: ProfitAndLossTotalsDto | null;
  /**
   * The books are closed through this day (soft lock): days up to it are
   * final, a late document posts on the first open day.
   */
  @ApiProperty({ type: String, nullable: true }) lockedThrough: string | null;
}

export class PeriodLockResponseDto {
  @ApiProperty({ type: String, nullable: true }) lockedThrough: string | null;
  @ApiProperty({ type: String, nullable: true }) updatedAt: string | null;
}

/** What the books hold in one currency (RX-30: the currency switch, empty states). */
export class LedgerCurrencySpanDto {
  @ApiProperty() currency: string;
  @ApiProperty() entries: number;
  /** First and last books dates with an entry, `YYYY-MM-DD`. */
  @ApiProperty() firstEntryDate: string;
  @ApiProperty() lastEntryDate: string;
}

export class LedgerOverviewResponseDto {
  /** The business currency (the default for every report). */
  @ApiProperty() currency: string;
  /** Today on the business calendar, `YYYY-MM-DD`. */
  @ApiProperty() today: string;
  /** One row per currency with entries, the business currency first; never summed together. */
  @ApiProperty({ type: [LedgerCurrencySpanDto] })
  currencies: LedgerCurrencySpanDto[];
  @ApiProperty({ type: String, nullable: true }) lockedThrough: string | null;
}

export class PeriodLockChangeDto {
  @ApiProperty() id: string;
  /** When it changed (ISO instant). */
  @ApiProperty() at: string;
  @ApiProperty({ type: String, nullable: true }) lockedThrough: string | null;
  @ApiProperty({ type: String, nullable: true }) previous: string | null;
  /** Who changed it (a team member's name); null once erased. */
  @ApiProperty({ type: String, nullable: true }) byName: string | null;
}

export class PeriodLockHistoryResponseDto {
  @ApiProperty({ type: [PeriodLockChangeDto] }) changes: PeriodLockChangeDto[];
}
