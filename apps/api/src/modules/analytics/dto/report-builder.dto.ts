import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import {
  ORDER_PAYMENT_METHODS,
  ORDER_SOURCES,
  ORDER_STATUSES,
} from '@ocopus/domain';

/**
 * The report builder (analytics-brief §6.4 an17/an18, BE-ANA-08, -21).
 * Every key is validated against a whitelist here and again in the service
 * (saved configs are re-validated when run); every value reaches SQL as a
 * bound parameter, never as text.
 */

export const REPORT_DIMENSIONS = [
  'date',
  'hour',
  'dayOfWeek',
  'staff',
  'orderSource',
  'paymentMethod',
  'menuItem',
  'category',
] as const;
export type ReportDimensionKey = (typeof REPORT_DIMENSIONS)[number];

export const REPORT_METRICS = [
  'netSales',
  'grossSales',
  'refunds',
  'bills',
  'averageBill',
  'discounts',
  'tax',
  'serviceCharge',
  'itemQuantity',
  'itemSales',
] as const;
export type ReportMetricKey = (typeof REPORT_METRICS)[number];

/** Rows a builder result holds; totals always cover every row (§11). */
export const REPORT_BUILDER_MAX_ROWS = 1000;

const SORT_KEYS = [...REPORT_DIMENSIONS, ...REPORT_METRICS];
const SORT_PATTERN = new RegExp(`^-?(${SORT_KEYS.join('|')})$`);

export class ReportFilterDto {
  /** Inclusive `YYYY-MM-DD` in the business timezone (≤ 366 days with `to`). */
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be a YYYY-MM-DD date' })
  from?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be a YYYY-MM-DD date' })
  to?: string;

  /** The order taker (`Order.staffId`). */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,64}$/, { message: 'staffId is not a staff id' })
  staffId?: string;

  /** A menu category id (the id stamped on order lines). */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_.:-]{1,100}$/, {
    message: 'category is not a category id',
  })
  category?: string;

  @IsOptional()
  @IsIn([...ORDER_PAYMENT_METHODS])
  paymentMethod?: string;

  @IsOptional()
  @IsIn([...ORDER_SOURCES])
  orderSource?: string;

  @IsOptional()
  @IsIn([...ORDER_STATUSES])
  orderStatus?: string;
}

export class ReportQueryDto {
  /** At most two (an17). */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(2)
  @ArrayUnique()
  @IsIn([...REPORT_DIMENSIONS], { each: true })
  dimensions: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(REPORT_METRICS.length)
  @ArrayUnique()
  @IsIn([...REPORT_METRICS], { each: true })
  metrics: string[];

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ReportFilterDto)
  filters?: ReportFilterDto;

  /** Dimension or metric keys of this query, `-` prefix for descending. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @Matches(SORT_PATTERN, { each: true, message: 'sortBy names an unknown key' })
  sortBy?: string[];
}

export class SaveReportDto {
  @IsString()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @Length(1, 100, { message: 'Name the report in 1 to 100 characters.' })
  name: string;

  @IsObject()
  @ValidateNested()
  @Type(() => ReportQueryDto)
  config: ReportQueryDto;

  @IsOptional()
  @IsBoolean()
  isShared?: boolean;
}

// ── Responses ─────────────────────────────────────────────────────────────

export class ReportDimensionDto {
  key: string;
  label: string;
  description: string;
  /** `item` dimensions take item metrics only. */
  family: 'order' | 'item' | 'time';
}

export class ReportMetricDto {
  key: string;
  label: string;
  description: string;
  format: 'currency' | 'number';
  /** Summing the rows gives the total (the TOTAL row shows only these). */
  additive: boolean;
  family: 'order' | 'item';
}

export class ReportDimensionsResponseDto {
  dimensions: ReportDimensionDto[];
  metrics: ReportMetricDto[];
  maxRows: number;
}

export class ReportMetricsResponseDto {
  metrics: ReportMetricDto[];
}

export class ReportColumnDto {
  key: string;
  label: string;
  kind: 'dimension' | 'metric';
  format: 'currency' | 'number' | 'text';
  /** For metrics: whether the TOTAL row may show it for this query. */
  additive: boolean;
}

export class ReportRowDto {
  /** Dimension keys, in `columns` order (stable ids: a staff id, a day). */
  keys: string[];
  /** Dimension labels, in `columns` order ("Mon", "09:00", a name). */
  labels: string[];
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number', nullable: true },
  })
  metrics: Record<string, number | null>;
}

export class ReportExcludedDto {
  count: number;
  currencies: string[];
}

export class ReportResultMetaDto {
  dimensions: string[];
  metrics: string[];
  from: string;
  to: string;
  timeZone: string;
  currency: string;
  /** Rows in this response (≤ `limit`). */
  rowCount: number;
  /** Rows the query produced; `truncated` when larger than `rowCount`. */
  totalRows: number;
  truncated: boolean;
  limit: number;
  executedAt: string;
  /** Invoices and credit notes in another currency, left out (BE-ANA-04). */
  excluded: ReportExcludedDto;
}

export class ReportResultDto {
  columns: ReportColumnDto[];
  rows: ReportRowDto[];
  /** Over every row, not only the shown ones; null where not defined. */
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number', nullable: true },
  })
  totals: Record<string, number | null>;
  meta: ReportResultMetaDto;
}

export class ReportQueryResponseDto {
  result: ReportResultDto;
}

export class SavedReportDto {
  id: string;
  name: string;
  isShared: boolean;
  createdBy: string;
  /** The creator's current name; "Removed staff" once they've left. */
  creatorName: string;
  /** The caller created it (only they may delete it, ANL-FR-48). */
  mine: boolean;
  createdAt: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  config: Record<string, unknown>;
}

export class SavedReportsResponseDto {
  reports: SavedReportDto[];
}

export class SavedReportResponseDto {
  report: SavedReportDto;
}

export class SavedReportRunResponseDto {
  report: SavedReportDto;
  result: ReportResultDto;
}

export class DeleteSavedReportResponseDto {
  message: string;
}
