import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsUUID, Matches } from 'class-validator';
import {
  FranchiseCoverageSummaryDto,
  FranchiseUncoveredOutletDto,
  HqCountingFromDto,
} from './franchise-response.dto';
import { HqOversightOutletDto } from './hq-oversight.dto';

/**
 * RX-45: HQ's consolidated balance sheet from the outlets' journals, as at a
 * date. Each outlet column is exactly that outlet's Books › Balance sheet;
 * the brand total is per currency (never summed across currencies) with the
 * branch accounts between the outlets of a block merged into one row (they
 * cancel; what is left is goods in transit or a credit note not yet
 * issued). Money as 2 dp strings; nothing without revenue visibility.
 */

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export class HqBalanceSheetQueryDto {
  /** End of this books day, `YYYY-MM-DD`; default today. */
  @IsOptional()
  @Matches(DATE_KEY)
  asOf?: string;

  /** One outlet in the caller's scope; any other id reads nothing. */
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

export class HqBalanceSheetTotalsDto {
  assets: string;
  liabilities: string;
  equity: string;
  liabilitiesAndEquity: string;
  balanced: boolean;
}

export class HqBalanceSheetOutletDto extends HqOversightOutletDto {
  /**
   * In the report: it had joined the brand by the date (its first whole
   * books day in the brand is on or before it). A balance is a position, so
   * an outlet in the report shows its whole books to the date.
   */
  included: boolean;
  /** The outlet has its Books feature on (`link` is null when off). */
  booksOn: boolean;
  @ApiProperty({ type: String, nullable: true })
  lockedThrough: string | null;
  @ApiProperty({ type: HqBalanceSheetTotalsDto, nullable: true })
  totals: HqBalanceSheetTotalsDto | null;
}

export class HqBalanceSheetRowDto {
  /** Stable row id (the head's code; `inter_branch` = the merged branch row). */
  key: string;
  /** The chart code ('' for a computed or merged row). */
  code: string;
  name: string;
  @ApiProperty({ enum: ['assets', 'liabilities', 'equity'] })
  section: 'assets' | 'liabilities' | 'equity';
  group: string;
  @ApiProperty({
    enum: [
      'account',
      'inter_branch',
      'current_year_profit',
      'profit_brought_forward',
    ],
  })
  kind: string;
  /** Each outlet's amount, in `outletIds` order (its own balance sheet's figure). */
  amounts: string[];
  /** Σ outlets (the consolidated amount: a balance sheet row is never changed). */
  outletTotal: string;
  /** Branch row only: what cancels between the outlets (Σ matched balances). */
  eliminated: string;
}

export class HqBalanceSheetCurrencyDto {
  currency: string;
  outletIds: string[];
  rows: HqBalanceSheetRowDto[];
  consolidated: HqBalanceSheetTotalsDto;
  /** Branch balances between these outlets that cancel. */
  eliminated: string;
  /**
   * What the branch accounts between these outlets don't cancel: goods sent
   * and not yet received (or a credit note not yet issued). Zero once every
   * transfer between them is closed.
   */
  interBranchDifference: string;
}

export class HqBalanceSheetDto {
  asOf: string;
  today: string;
  money: boolean;
  @ApiProperty({ type: [HqBalanceSheetOutletDto] })
  outlets: HqBalanceSheetOutletDto[];
  @ApiProperty({ type: [HqBalanceSheetCurrencyDto] })
  currencies: HqBalanceSheetCurrencyDto[];
  consoleOnly: FranchiseUncoveredOutletDto[];
  /** CQ-25: outlets counted only from their first whole books day in the brand. */
  @ApiProperty({ type: [HqCountingFromDto] })
  countingFrom: HqCountingFromDto[];
  coverage: FranchiseCoverageSummaryDto;
  notCovered: FranchiseUncoveredOutletDto[];
}

export class HqBalanceSheetResponseDto {
  balanceSheet: HqBalanceSheetDto;
}
