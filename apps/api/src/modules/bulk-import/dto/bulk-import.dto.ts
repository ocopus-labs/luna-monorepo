import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import {
  IMPORT_ENTITIES,
  IMPORT_PRESETS,
  IMPORT_ROW_ACTIONS,
  IMPORT_RUN_STATUSES,
  type ImportEntity,
  type ImportPreset,
  type ImportRowAction,
  type ImportRunStatus,
} from '@ocopus/domain';

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

// ── Requests ───────────────────────────────────────────────────────────

/** `GET …/imports/templates` and the template download. */
export class ImportEntityQueryDto {
  @ApiProperty({ enum: IMPORT_ENTITIES })
  @IsIn(IMPORT_ENTITIES)
  entity: ImportEntity;
}

/** `POST …/imports/inspect` (multipart: `file` + these fields). */
export class ImportInspectFormDto {
  @ApiProperty({ type: 'string', format: 'binary' })
  file: unknown;

  @ApiProperty({ enum: IMPORT_ENTITIES })
  @IsIn(IMPORT_ENTITIES)
  entity: ImportEntity;

  @ApiProperty({ enum: IMPORT_PRESETS, required: false })
  @IsOptional()
  @IsIn(IMPORT_PRESETS)
  preset?: ImportPreset;
}

/** `POST …/imports/dry-run` and `…/apply` (multipart: `file` + these fields). */
export class ImportRunFormDto extends ImportInspectFormDto {
  /** JSON object: field key → column index (0-based). */
  @ApiProperty({ example: '{"name":1,"price":6}' })
  @IsString()
  @MaxLength(4000)
  mapping: string;

  /** Opening balances (payables, receivables) are as on this day. Default today. */
  @ApiProperty({ required: false, example: '2026-11-01' })
  @IsOptional()
  @Matches(DATE_KEY)
  asOf?: string;
}

export class ImportApplyFormDto extends ImportRunFormDto {
  /** The run to continue; absent on the first batch. */
  @ApiProperty({ required: false })
  @IsOptional()
  @IsUUID()
  runId?: string;

  /** The first row (0-based data row) of this batch: the run's `nextRow`. */
  @ApiProperty({ required: false, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  from?: number;
}

export class SaveImportTemplateDto {
  @ApiProperty({ enum: IMPORT_ENTITIES })
  @IsIn(IMPORT_ENTITIES)
  entity: ImportEntity;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name: string;

  /** Field key → header text, as the file names the column. */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  @IsObject()
  mapping: Record<string, string>;
}

// ── Responses ──────────────────────────────────────────────────────────

export class ImportRowIssueDto {
  /** What is wrong, as a code the screen words (`price_above_mrp`). */
  code: string;
  /** The field it is about (`price`). */
  field?: string;
  /** Non-personal details (a row number, a limit, a product name). */
  @ApiProperty({
    required: false,
    type: Object,
    additionalProperties: { oneOf: [{ type: 'string' }, { type: 'number' }] },
  })
  params?: Record<string, string | number>;
}

export class ImportRowDto {
  /** The row's number in the file. */
  line: number;
  @ApiProperty({ enum: IMPORT_ROW_ACTIONS })
  action: ImportRowAction;
  /** What the row names (a product, a SKU, a customer's name). */
  label: string;
  changes?: string[];
  @ApiProperty({ type: [ImportRowIssueDto] })
  issues: ImportRowIssueDto[];
  /** Problems that don't stop the row (an image URL that can't be used). */
  @ApiProperty({ type: [ImportRowIssueDto], required: false })
  warnings?: ImportRowIssueDto[];
}

/** An error row with its cells, for the "rows to fix" CSV (built on the device). */
export class ImportErrorRowDto {
  line: number;
  cells: string[];
  @ApiProperty({ type: [ImportRowIssueDto] })
  issues: ImportRowIssueDto[];
}

export class ImportCountsDto {
  create: number;
  update: number;
  skip: number;
  error: number;
}

export class ImportTotalsDto {
  /** Opening stock value (2 dp), in the business currency. */
  stockValue?: string;
  /** Opening payables or receivables written (2 dp). */
  balance?: string;
  categoriesCreated?: number;
  /** Item photos to fetch from the image URL column. */
  images?: number;
}

export class ImportNoticeDto {
  @ApiProperty({
    enum: [
      'balances_to_draft',
      'plain_items_no_stock',
      'stock_dated',
      'stock_after_opening',
    ],
  })
  code: string;
  goLiveDate?: string;
}

export class ImportTemplateDto {
  id: string;
  name: string;
  @ApiProperty({ enum: IMPORT_ENTITIES })
  entity: ImportEntity;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'string' } })
  mapping: Record<string, string>;
  createdAt: string;
}

export class ImportTemplatesResponseDto {
  @ApiProperty({ type: [ImportTemplateDto] })
  templates: ImportTemplateDto[];
}

export class ImportResumeDto {
  runId: string;
  nextRow: number;
  totalRows: number;
  /** The mapping the run was started with (field key → column index). */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  mapping: Record<string, number>;
}

export class ImportInspectResponseDto {
  @ApiProperty({ enum: IMPORT_ENTITIES })
  entity: ImportEntity;
  headers: string[];
  /** The header row's number in the file. */
  headerLine: number;
  totalRows: number;
  /** The first rows' cells, for the mapping step. */
  sample: string[][];
  /** The guessed mapping: field key → column index. */
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  mapping: Record<string, number>;
  /** Required fields the guess left unmapped. */
  missing: string[];
  @ApiProperty({ type: [ImportTemplateDto] })
  templates: ImportTemplateDto[];
  /** An unfinished run of this same file, to continue. */
  @ApiProperty({ type: ImportResumeDto, required: false, nullable: true })
  resume: ImportResumeDto | null;
  currency: string;
}

export class ImportDryRunResponseDto {
  @ApiProperty({ enum: IMPORT_ENTITIES })
  entity: ImportEntity;
  totalRows: number;
  @ApiProperty({ type: ImportCountsDto })
  counts: ImportCountsDto;
  /** The rows to review: errors first, then changes, then skips (capped). */
  @ApiProperty({ type: [ImportRowDto] })
  rows: ImportRowDto[];
  /** Error rows with their cells (capped at IMPORT_LIMITS.maxErrorRows). */
  @ApiProperty({ type: [ImportErrorRowDto] })
  errors: ImportErrorRowDto[];
  @ApiProperty({ type: ImportTotalsDto })
  totals: ImportTotalsDto;
  @ApiProperty({ type: [ImportNoticeDto] })
  notices: ImportNoticeDto[];
  currency: string;
  /** Milliseconds the server took (parse + plan). */
  tookMs: number;
}

export class ImportBatchResponseDto {
  runId: string;
  @ApiProperty({ enum: IMPORT_RUN_STATUSES })
  status: ImportRunStatus;
  nextRow: number;
  totalRows: number;
  /** This batch's counts. */
  @ApiProperty({ type: ImportCountsDto })
  counts: ImportCountsDto;
  /** The run's counts so far. */
  @ApiProperty({ type: ImportCountsDto })
  runCounts: ImportCountsDto;
  /** This batch's error rows with their cells. */
  @ApiProperty({ type: [ImportErrorRowDto] })
  errors: ImportErrorRowDto[];
  @ApiProperty({ type: ImportTotalsDto })
  totals: ImportTotalsDto;
  /** The run's totals so far. */
  @ApiProperty({ type: ImportTotalsDto })
  runTotals: ImportTotalsDto;
  @ApiProperty({ type: [ImportNoticeDto] })
  notices: ImportNoticeDto[];
  tookMs: number;
}

export class ImportImageFailureDto {
  /** The sheet row that named the URLs. */
  line: number;
  /** The item's name. */
  label: string;
  urls: string[];
  /** Why: blocked_address, wrong_type, too_large, timeout, http_error, ... */
  code: string;
}

export class ImportImagesStatusDto {
  pending: number;
  done: number;
  failed: number;
  @ApiProperty({ type: [ImportImageFailureDto] })
  failedRows: ImportImageFailureDto[];
}
