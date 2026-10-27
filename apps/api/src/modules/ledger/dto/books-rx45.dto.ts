import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { LedgerAccountDto } from './ledger.dto';

/**
 * RX-45 wire shapes: the balance sheet (outlet), the opening balances
 * wizard and the month close. Money is a number (2 dp) as in the RX-30
 * books DTOs; ids and amounts only (customer and supplier names come from
 * their own tables, never from the journal).
 */

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;
const CURRENCY = /^[A-Z]{3}$/;
/** Largest amount a DECIMAL(14,2) holds. */
const MAX_AMOUNT = 999_999_999_999.99;

// ── Balance sheet ───────────────────────────────────────────────────────

export class BalanceSheetQueryDto {
  /** The day the balances are as at (end of day), default today. */
  @IsOptional()
  @Matches(DATE_KEY)
  asOf?: string;

  /** A second date for a comparison column. */
  @IsOptional()
  @Matches(DATE_KEY)
  compareAsOf?: string;

  @IsOptional()
  @Matches(CURRENCY)
  currency?: string;
}

export const BALANCE_SHEET_SECTIONS = [
  'assets',
  'liabilities',
  'equity',
] as const;
export type BalanceSheetSection = (typeof BALANCE_SHEET_SECTIONS)[number];

export class BalanceSheetLineDto {
  /** The ledger head; null for a computed line (profit lines). */
  @ApiProperty({ type: LedgerAccountDto, nullable: true })
  account: LedgerAccountDto | null;
  /**
   * `account`, or a computed line: `current_year_profit` (this financial
   * year's P&L to the date) or `profit_brought_forward` (every earlier
   * year's, never closed into an account).
   */
  @ApiProperty({
    enum: ['account', 'current_year_profit', 'profit_brought_forward'],
  })
  kind: 'account' | 'current_year_profit' | 'profit_brought_forward';
  /** Signed, on the section's own side (an asset as a debit, the others as a credit). */
  @ApiProperty() amount: number;
  @ApiProperty({ type: Number, nullable: true }) comparison: number | null;
}

export class BalanceSheetGroupDto {
  /** The chart group (`cash`, `sundry_debtors`, `capital`, …). */
  @ApiProperty() group: string;
  @ApiProperty({ type: [BalanceSheetLineDto] }) lines: BalanceSheetLineDto[];
  @ApiProperty() total: number;
  @ApiProperty({ type: Number, nullable: true }) comparison: number | null;
}

export class BalanceSheetSectionDto {
  @ApiProperty({ enum: BALANCE_SHEET_SECTIONS }) section: BalanceSheetSection;
  @ApiProperty({ type: [BalanceSheetGroupDto] }) groups: BalanceSheetGroupDto[];
  @ApiProperty() total: number;
  @ApiProperty({ type: Number, nullable: true }) comparison: number | null;
}

export class BalanceSheetCheckDto {
  /** stock = the stock ledger at WAC; debtors = receivables; creditors = payables. */
  @ApiProperty({ enum: ['stock', 'debtors', 'creditors'] })
  key: 'stock' | 'debtors' | 'creditors';
  /** The control account's balance in the books. */
  @ApiProperty() books: number;
  /** The same figure from its own screen (stock valuation, receivables, payables). */
  @ApiProperty() source: number;
  @ApiProperty() matches: boolean;
}

export class BalanceSheetTotalsDto {
  @ApiProperty() assets: number;
  @ApiProperty() liabilities: number;
  @ApiProperty() equity: number;
  /** liabilities + equity: equals assets whenever the books balance. */
  @ApiProperty() liabilitiesAndEquity: number;
  @ApiProperty() balanced: boolean;
}

export class BalanceSheetResponseDto {
  @ApiProperty() currency: string;
  @ApiProperty() asOf: string;
  @ApiProperty({ type: String, nullable: true }) compareAsOf: string | null;
  /** First day of the financial year `asOf` is in (the current-year profit's start). */
  @ApiProperty() yearStart: string;
  @ApiProperty({ type: [BalanceSheetSectionDto] })
  sections: BalanceSheetSectionDto[];
  @ApiProperty({ type: BalanceSheetTotalsDto }) totals: BalanceSheetTotalsDto;
  @ApiProperty({ type: BalanceSheetTotalsDto, nullable: true })
  comparisonTotals: BalanceSheetTotalsDto | null;
  /**
   * Control accounts against their own screens: stock at any date; debtors
   * and creditors only as at today (those screens have no history).
   */
  @ApiProperty({ type: [BalanceSheetCheckDto] }) checks: BalanceSheetCheckDto[];
  /** Documents still waiting to post (figures may move once they do). */
  @ApiProperty() pending: number;
  @ApiProperty({ type: String, nullable: true }) lockedThrough: string | null;
}

// ── Opening balances ────────────────────────────────────────────────────

export class OpeningDebtorInputDto {
  @IsString()
  @MaxLength(64)
  customerId: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(MAX_AMOUNT)
  amount: number;
}

export class SaveLedgerOpeningDto {
  /** The first day on Luna; the balances are as on it. */
  @Matches(DATE_KEY)
  goLiveDate: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_AMOUNT)
  cash: number;

  /** Negative for an overdraft. */
  @ApiProperty({
    type: Number,
    description: 'Negative for an overdraft.',
    minimum: -MAX_AMOUNT,
    maximum: MAX_AMOUNT,
  })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-MAX_AMOUNT)
  @Max(MAX_AMOUNT)
  bank: number;

  /** The old system's stock value: checked against on-hand at average cost. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_AMOUNT)
  stockDeclared?: number | null;

  /** Ignored when the balancing figure goes to capital. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(MAX_AMOUNT)
  capital: number;

  @IsIn(['capital', 'retained_earnings'])
  @ApiProperty({ enum: ['capital', 'retained_earnings'] })
  balancingTo: 'capital' | 'retained_earnings';

  @IsArray()
  @ArrayMaxSize(5000)
  @ValidateNested({ each: true })
  @Type(() => OpeningDebtorInputDto)
  @ApiProperty({ type: [OpeningDebtorInputDto] })
  debtors: OpeningDebtorInputDto[];
}

export class PostLedgerOpeningDto extends SaveLedgerOpeningDto {
  /** Post even though the stock value differs from on-hand at average cost. */
  @IsOptional()
  @IsBoolean()
  acceptStockDifference?: boolean;
}

export class LedgerOpeningDebtorDto {
  @ApiProperty() customerId: string;
  /** The customer's name (business data; never their phone). */
  @ApiProperty() name: string;
  @ApiProperty() amount: number;
  /** What receipts already paid against the posted opening. */
  @ApiProperty() paid: number;
}

export class LedgerOpeningCreditorDto {
  @ApiProperty() supplierId: string;
  @ApiProperty() name: string;
  /** RX-07: the supplier's opening payable. */
  @ApiProperty() amount: number;
  @ApiProperty({ type: String, nullable: true }) openingOn: string | null;
}

export class LedgerOpeningResponseDto {
  @ApiProperty({ enum: ['none', 'draft', 'posted'] })
  status: 'none' | 'draft' | 'posted';
  @ApiProperty() currency: string;
  @ApiProperty() today: string;
  @ApiProperty({ type: String, nullable: true }) lockedThrough: string | null;
  @ApiProperty({ type: String, nullable: true }) goLiveDate: string | null;
  @ApiProperty() cash: number;
  @ApiProperty() bank: number;
  @ApiProperty({ type: Number, nullable: true }) stockDeclared: number | null;
  @ApiProperty() capital: number;
  @ApiProperty({ enum: ['capital', 'retained_earnings'] })
  balancingTo: 'capital' | 'retained_earnings';
  @ApiProperty({ type: [LedgerOpeningDebtorDto] })
  debtors: LedgerOpeningDebtorDto[];
  /** RX-07 supplier openings (edited on each supplier; posted on their own). */
  @ApiProperty({ type: [LedgerOpeningCreditorDto] })
  creditors: LedgerOpeningCreditorDto[];
  @ApiProperty() creditorsTotal: number;
  /** Stock on hand at average cost at the end of the go-live day (the stock ledger). */
  @ApiProperty({ type: Number, nullable: true }) stockOnHand: number | null;
  /** Opening stock already in the books, held in suspense; the entry clears it. */
  @ApiProperty() stockSuspense: number;
  /** Supplier openings in Opening balance adjustment; the entry clears it. */
  @ApiProperty() openingAdjustment: number;
  /** The balancing figure (credit > 0) on capital or retained earnings. */
  @ApiProperty() balancingAmount: number;
  @ApiProperty() totalDebit: number;
  @ApiProperty() totalCredit: number;
  /** False once a closed month covers the go-live date. */
  @ApiProperty() editable: boolean;
  /** Journal entries before the go-live date other than stock and supplier openings. */
  @ApiProperty() entriesBeforeGoLive: number;
  @ApiProperty({ type: String, nullable: true }) postedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) postedByName: string | null;
  /** Documents waiting to post: posting waits for them (figures would move). */
  @ApiProperty() pending: number;
}

// ── Month close ─────────────────────────────────────────────────────────

export class PeriodCloseQueryDto {
  /** `YYYY-MM`; default the month after the last closed one (or last month). */
  @IsOptional()
  @Matches(MONTH_KEY)
  month?: string;
}

export class ClosePeriodDto {
  @Matches(MONTH_KEY)
  month: string;

  /** Close although a GST return of the period wasn't generated in Luna. */
  @IsOptional()
  @IsBoolean()
  confirmGstMissing?: boolean;
}

export class ReopenPeriodDto {
  @Matches(MONTH_KEY)
  month: string;

  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;
}

export class PeriodCloseCheckDto {
  @ApiProperty({ enum: ['outbox', 'rebuild', 'gst_returns'] })
  key: 'outbox' | 'rebuild' | 'gst_returns';
  /** ok | blocked (must be fixed) | warning (may be confirmed) | not_applicable. */
  @ApiProperty({ enum: ['ok', 'blocked', 'warning', 'not_applicable'] })
  status: 'ok' | 'blocked' | 'warning' | 'not_applicable';
  /** outbox: documents waiting / failing; rebuild: entries to post or reverse. */
  @ApiProperty() count: number;
  /** rebuild: currencies whose trial balance doesn't balance. */
  @ApiPropertyOptional({ type: [String] }) unbalanced?: string[];
  /** rebuild: Stock in hand − the stock ledger (business currency). */
  @ApiPropertyOptional() stockDifference?: number;
  /** gst_returns: `YYYY-MM:gstr1` / `YYYY-MM:gstr3b` not generated. */
  @ApiPropertyOptional({ type: [String] }) missing?: string[];
}

export class PeriodCloseChecklistDto {
  @ApiProperty() month: string;
  /** The first and last day the close covers (from the day after the lock). */
  @ApiProperty() from: string;
  @ApiProperty() through: string;
  @ApiProperty({ type: String, nullable: true }) lockedThrough: string | null;
  @ApiProperty({ type: [PeriodCloseCheckDto] }) checks: PeriodCloseCheckDto[];
  /** Nothing blocks (a GST warning still needs `confirmGstMissing`). */
  @ApiProperty() canClose: boolean;
  /** Whether the month can be picked at all (ended, not yet closed). */
  @ApiProperty() closable: boolean;
}

export class PeriodCloseDto {
  @ApiProperty() id: string;
  @ApiProperty() month: string;
  @ApiProperty() closedThrough: string;
  @ApiProperty({ enum: ['closed', 'reopened'] }) status: 'closed' | 'reopened';
  @ApiProperty() closedAt: string;
  @ApiProperty({ type: String, nullable: true }) closedByName: string | null;
  @ApiProperty({ type: String, nullable: true }) reopenedAt: string | null;
  @ApiProperty({ type: String, nullable: true }) reopenedByName: string | null;
  @ApiProperty({ type: String, nullable: true }) reopenReason: string | null;
  /** Did the close confirm a missing GST return? */
  @ApiProperty() gstConfirmed: boolean;
}

export class PeriodCloseListResponseDto {
  @ApiProperty({ type: String, nullable: true }) lockedThrough: string | null;
  @ApiProperty({ type: [PeriodCloseDto] }) closes: PeriodCloseDto[];
}
