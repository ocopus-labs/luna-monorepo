import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import {
  PNL_COMPARE_MODES,
  PNL_SECTIONS,
  type PnlCompareMode,
  type PnlSection,
} from 'src/modules/ledger';
import {
  FranchiseCoverageSummaryDto,
  FranchiseUncoveredOutletDto,
  HqCountingFromDto,
} from './franchise-response.dto';
import { HqOversightOutletDto } from './hq-oversight.dto';

/**
 * RX-44 (retail-erp-plan §6 M2, lane E): HQ's profit and loss from the
 * outlets' own journals. Each outlet column is exactly that outlet's Books
 * P&L for the days HQ may read; the brand total is per currency (never
 * summed across currencies) with transfers between the outlets of the
 * report eliminated. Money as 2 dp strings, null without revenue
 * visibility (then `currencies` is empty and outlets carry names only).
 */

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export class HqPnlQueryDto {
  /** First books day, `YYYY-MM-DD` (with `to`; default this month). */
  @IsOptional()
  @Matches(DATE_KEY)
  from?: string;

  /** Last books day, `YYYY-MM-DD` (with `from`; at most 366 days). */
  @IsOptional()
  @Matches(DATE_KEY)
  to?: string;

  /** Previous period or the same dates last year. */
  @IsOptional()
  @IsIn(PNL_COMPARE_MODES)
  @ApiPropertyOptional({ enum: PNL_COMPARE_MODES })
  compare?: PnlCompareMode;

  /** One outlet in the caller's scope; any other id reads nothing. */
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

/** One period's P&L section totals (strings, 2 dp). */
export class HqPnlTotalsDto {
  revenue: string;
  costOfSales: string;
  grossProfit: string;
  /** Gross profit ÷ revenue × 100, one decimal; null when revenue ≤ 0. */
  @ApiProperty({ type: Number, nullable: true })
  grossMarginPct: number | null;
  otherIncome: string;
  /** Expenses other than cost of sales. */
  expenses: string;
  totalIncome: string;
  totalExpenses: string;
  netProfit: string;
}

export class HqPnlOutletDto extends HqOversightOutletDto {
  /**
   * The first day read for this outlet: `from`, or the first whole books day
   * after it joined the brand (books are kept by day, so a join part-way
   * through a day starts the next one). Null when the period ends before
   * that day.
   */
  @ApiProperty({ type: String, nullable: true })
  from: string | null;
  /** The same for the comparison period. */
  @ApiProperty({ type: String, nullable: true })
  comparisonFrom: string | null;
  /** The outlet's books are closed through this day (soft lock). */
  @ApiProperty({ type: String, nullable: true })
  lockedThrough: string | null;
  /** The whole period is on or before the lock: its figures are final. */
  locked: boolean;
  /**
   * RX-45: the outlet has its Books feature on. Off: `link` is null (its
   * Books screens would say "Books are turned off"); HQ still reads its
   * journal, which is kept regardless.
   */
  booksOn: boolean;
  @ApiProperty({ type: HqPnlTotalsDto, nullable: true })
  totals: HqPnlTotalsDto | null;
  @ApiProperty({ type: HqPnlTotalsDto, nullable: true })
  comparison: HqPnlTotalsDto | null;
}

/** One P&L head across the outlets of a currency. */
export class HqPnlRowDto {
  /** Stable row id (the head's code; expense categories merge by name). */
  key: string;
  /** The chart code (the first outlet's, for a merged category). */
  code: string;
  name: string;
  @ApiProperty({ enum: ['income', 'expense'] })
  type: string;
  group: string;
  @ApiProperty({ enum: PNL_SECTIONS })
  section: PnlSection;
  /** Each outlet's amount, in `outletIds` order (that outlet's own P&L figure). */
  amounts: string[];
  /** Σ outlets. */
  outletTotal: string;
  /** Inter-branch transfers between these outlets, taken out (P&L sign). */
  eliminated: string;
  /** `outletTotal − eliminated`. */
  consolidated: string;
  /** The consolidated amount in the comparison period; null without one. */
  @ApiProperty({ type: String, nullable: true })
  comparison: string | null;
}

export class HqPnlCurrencyDto {
  currency: string;
  /** The columns: outlets in this currency, in report order. */
  outletIds: string[];
  rows: HqPnlRowDto[];
  /** Σ of the outlet columns, before eliminations. */
  outletTotal: HqPnlTotalsDto;
  eliminations: HqPnlTotalsDto;
  /** The brand total: outlets less eliminations. */
  consolidated: HqPnlTotalsDto;
  @ApiProperty({ type: HqPnlTotalsDto, nullable: true })
  comparison: HqPnlTotalsDto | null;
}

export class HqPnlDto {
  from: string;
  to: string;
  /** Today on the brand's reference clock (its first outlet's). */
  today: string;
  @ApiProperty({ enum: PNL_COMPARE_MODES, nullable: true })
  compare: PnlCompareMode | null;
  @ApiProperty({ type: String, nullable: true })
  comparisonFrom: string | null;
  @ApiProperty({ type: String, nullable: true })
  comparisonTo: string | null;
  money: boolean;
  @ApiProperty({ type: [HqPnlOutletDto] })
  outlets: HqPnlOutletDto[];
  /** One block per currency; empty without revenue visibility. */
  @ApiProperty({ type: [HqPnlCurrencyDto] })
  currencies: HqPnlCurrencyDto[];
  /**
   * Franchisee outlets sharing only the HQ console (sales, menu, activity):
   * their books stay theirs. Named only.
   */
  consoleOnly: FranchiseUncoveredOutletDto[];
  /** CQ-25: outlets counted only from their first whole books day in the brand. */
  @ApiProperty({ type: [HqCountingFromDto] })
  countingFrom: HqCountingFromDto[];
  coverage: FranchiseCoverageSummaryDto;
  notCovered: FranchiseUncoveredOutletDto[];
}

export class HqPnlResponseDto {
  profitAndLoss: HqPnlDto;
}
