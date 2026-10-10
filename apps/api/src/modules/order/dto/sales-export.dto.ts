import { IsOptional, Matches } from 'class-validator';

/**
 * `GET …/orders/export` (BE-ANA-16): inclusive `YYYY-MM-DD` keys in the
 * business timezone, ≤ 366 days; send both or neither (neither is a 400
 * from `parseFinanceRange`: a sales file is always for a period).
 * `startDate`/`endDate` are the old spellings, accepted for one release.
 */
export class SalesExportQueryDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to?: string;

  /** Deprecated: use `from`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}/, {
    message: 'startDate must be a YYYY-MM-DD date',
  })
  startDate?: string;

  /** Deprecated: use `to`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}/, {
    message: 'endDate must be a YYYY-MM-DD date',
  })
  endDate?: string;
}
