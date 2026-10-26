import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import {
  ACCOUNTING_EXPORT_STATUSES,
  ACCOUNTING_PROVIDER_IDS,
  type AccountingExportStatus,
  type AccountingProviderId,
} from '@ocopus/domain';

/**
 * Accounting-software exports (finance-brief §5.5, BE-FIN-05/-18/-19/-22).
 * The range is two calendar dates (`YYYY-MM-DD`) in the business timezone,
 * both inclusive; one day is fine. More than 366 days, or `from > to`, is 400
 * `FINANCE_RANGE_INVALID`.
 */
export class CreateExportDto {
  @IsIn(ACCOUNTING_PROVIDER_IDS)
  provider: AccountingProviderId;

  /** First day, inclusive (`YYYY-MM-DD`). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate must be a YYYY-MM-DD date',
  })
  startDate: string;

  /** Last day, inclusive (`YYYY-MM-DD`). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate must be a YYYY-MM-DD date',
  })
  endDate: string;
}

export class AccountingExportListQueryDto {
  @IsOptional()
  @IsString()
  limit?: string;

  @IsOptional()
  @IsString()
  offset?: string;
}

export class AccountingExportDto {
  id: string;
  @ApiProperty({ enum: ACCOUNTING_PROVIDER_IDS })
  provider: string;
  /** `xml`, `csv` or `iif`. */
  format: string;
  /** First day, inclusive (`YYYY-MM-DD`, business timezone). */
  from: string;
  /** Last day, inclusive. */
  to: string;
  /** Legacy: the stored first day. */
  startDate: Date;
  /** Legacy: the stored last day. */
  endDate: Date;
  @ApiProperty({ enum: ACCOUNTING_EXPORT_STATUSES })
  status: AccountingExportStatus;
  recordCount: number | null;
  /** Why it failed (`failed` only). */
  error: string | null;
  createdBy: string;
  /** The creator's name, when they are still in this business. */
  createdByName: string | null;
  createdAt: Date;
  /** Last download; the file can be downloaded again (BE-FIN-19). */
  downloadedAt: Date | null;
  downloadCount: number;
}

export class AccountingExportListResponseDto {
  exports: AccountingExportDto[];
  total: number;
}

export class CreateAccountingExportResponseDto {
  message: string;
  export: AccountingExportDto;
}

/**
 * RX-32: Books › Export to Tally. A period of books dates (business
 * calendar), both inclusive, at most 366 days.
 */
export class CreateTallyExportDto {
  /** First day, inclusive (`YYYY-MM-DD`). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from: string;

  /** Last day, inclusive (`YYYY-MM-DD`). */
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to: string;
}
